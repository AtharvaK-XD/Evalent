"""Runs an interview turn by turn.

Rule that keeps retries safe: the candidate's message is saved before the model is
called, but the interview only advances when the interviewer's reply is saved.
A transcript ending in a candidate message therefore means "a reply is still owed".
"""

import asyncio
import statistics
from collections import Counter, defaultdict
from collections.abc import AsyncIterator
from dataclasses import dataclass, replace

from app.domain import (
    Interview,
    InterviewState,
    InterviewType,
    Level,
    Message,
    Report,
    Sender,
    Status,
    utcnow,
)
from app.engine import interview as engine
from app.llm.base import LLM, Completed, LLMError, ReplyRequest, Reset, TextDelta
from app.llm.prompts import interviewer as prompts
from app.llm.prompts import report as report_prompts
from app.llm.prompts.assess import assess_request
from app.personas import DEFAULT_INTERVIEWER
from app.questions import GENERAL, PERSONAL, role_key, select_questions
from app.repos.base import Repository

SKIP_TEXT = "(skipped this question)"
SKIPPED_LABEL = "skipped"
# Questions asked in this many recent interviews are not asked again if avoidable.
RECENT_INTERVIEWS = 3

Event = tuple[str, dict]


class NotFoundError(Exception):
    pass


class ConflictError(Exception):
    pass


@dataclass(frozen=True)
class Start:
    pass


@dataclass(frozen=True)
class Answer:
    content: str
    client_message_id: str
    label: str | None = None
    # How it was spoken, measured in the browser (and the code, in a coding round).
    delivery: dict | None = None


@dataclass(frozen=True)
class Retry:
    pass


Action = Start | Answer | Retry


def reply_is_pending(messages: list[Message]) -> bool:
    return not messages or messages[-1].sender is Sender.CANDIDATE


def progress(interview: Interview) -> dict:
    return {
        "status": interview.status.value,
        "question_number": interview.state.question_index + 1,
        "total_questions": interview.state.total_questions,
        "remaining_seconds": 0
        if interview.status is Status.COMPLETED
        else engine.remaining_seconds(interview.state, interview.duration, utcnow()),
    }


class InterviewService:
    def __init__(self, repo: Repository, llm: LLM) -> None:
        self.repo = repo
        self.llm = llm
        # One turn at a time per interview. Enough for a single server process.
        self._locks: defaultdict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self._report_locks: defaultdict[str, asyncio.Lock] = defaultdict(asyncio.Lock)

    async def create(
        self,
        user_id: str,
        role: str,
        level: Level,
        interview_type: InterviewType,
        duration: int,
        job_description: str | None,
        interviewer: str = DEFAULT_INTERVIEWER,
        resume: str | None = None,
        panel: list[str] | None = None,
    ) -> Interview:
        past = await self.repo.list_interviews(user_id)
        asked: set[str] = set()
        for earlier in past[:RECENT_INTERVIEWS]:
            asked.update(q.id for q in await self.repo.get_interview_questions(earlier.id))
        bank = await self.repo.list_questions(sorted({role_key(role), GENERAL}))
        questions = select_questions(bank, role, interview_type, duration, exclude=asked)
        if not questions:
            raise RuntimeError("The question bank is empty")
        interview = Interview(
            user_id=user_id,
            role=role,
            level=level,
            type=interview_type,
            duration=duration,
            job_description=job_description,
            interviewer=interviewer,
            memory=await self._memory(past, interviewer),
            resume=resume,
            panel=[p for p in dict.fromkeys(panel or []) if p != interviewer][:2],
            state=InterviewState(total_questions=len(questions)),
        )
        await self.repo.create_interview(interview, [q.id for q in questions])
        return interview

    async def retry_weak(self, interview_id: str, user_id: str) -> Interview:
        """A short new interview made of the questions this one went worst on."""
        interview = await self.get(interview_id, user_id)
        report = await self.repo.get_report(interview_id)
        if report is None:
            raise ConflictError("Read the feedback for this interview first")
        questions = await self.repo.get_interview_questions(interview_id)
        ranked = sorted(report.questions, key=lambda q: q["score"])
        weak = [q for q in ranked if q["score"] < 6] or ranked[:2]
        ids = [questions[q["number"] - 1].id for q in weak if 0 < q["number"] <= len(questions)][:7]
        if not ids:
            raise ConflictError("There are no questions to practise again")
        past = await self.repo.list_interviews(user_id)
        again = Interview(
            user_id=user_id,
            role=interview.role,
            level=interview.level,
            type=interview.type,
            duration=15,
            job_description=interview.job_description,
            interviewer=interview.interviewer,
            memory=await self._memory(past, interview.interviewer),
            resume=interview.resume,
            state=InterviewState(total_questions=len(ids)),
        )
        await self.repo.create_interview(again, ids)
        return again

    async def delivery(self, interview_id: str, user_id: str) -> dict | None:
        """How the answers were spoken: pace, filler words, pauses and length, with advice."""
        await self.get(interview_id, user_id)
        messages = await self.repo.list_messages(interview_id)
        spoken = [
            m.delivery
            for m in messages
            if m.sender is Sender.CANDIDATE and m.delivery and m.delivery.get("seconds", 0) > 0
        ]
        if not spoken:
            return None
        seconds = sum(d["seconds"] for d in spoken)
        words = sum(d.get("words", 0) for d in spoken)
        fillers = sum(d.get("fillers", 0) for d in spoken)
        counts: Counter[str] = Counter()
        for d in spoken:
            counts.update(d.get("filler_words") or {})
        minutes = max(seconds / 60, 1 / 60)
        pace = round(words / minutes) if seconds >= 10 else None
        per_minute = round(fillers / minutes, 1)
        long_answers = sum(1 for d in spoken if d["seconds"] > 150)
        short_answers = sum(1 for d in spoken if d["seconds"] < 15 and d.get("words", 0) < 30)
        longest_pause = max((d.get("longest_pause", 0) for d in spoken), default=0)
        tips = []
        if pace and pace > 175:
            tips.append(
                f"You spoke at about {pace} words a minute. Slow down a little; 130 to 160 is easy to follow."
            )
        elif pace and pace < 105:
            tips.append(
                f"Your pace was about {pace} words a minute. A little more energy will keep it moving."
            )
        if per_minute >= 4:
            top = ", ".join(f'"{w}"' for w, _ in counts.most_common(2))
            tips.append(
                f"About {per_minute} filler words a minute, mostly {top}. A short silent pause works better."
            )
        if long_answers:
            plural = "s" if long_answers > 1 else ""
            tips.append(
                f"{long_answers} answer{plural} ran past two and a half minutes. "
                "Lead with the point, then the detail."
            )
        if short_answers:
            plural = "s were" if short_answers > 1 else " was"
            tips.append(f"{short_answers} answer{plural} very short. Add one concrete example.")
        if longest_pause >= 6:
            tips.append(
                f"Your longest pause was {round(longest_pause)} seconds. "
                "Saying 'let me think about that' buys time naturally."
            )
        return {
            "answers": len(spoken),
            "speaking_seconds": round(seconds),
            "words_per_minute": pace,
            "fillers_per_minute": per_minute,
            "top_fillers": [[w, n] for w, n in counts.most_common(4)],
            "long_answers": long_answers,
            "short_answers": short_answers,
            "longest_pause": round(longest_pause, 1),
            "tips": tips,
        }

    async def metrics(self) -> dict:
        """Cost, speed and reliability of the model calls, for the admin page."""
        calls = await self.repo.list_llm_calls(500)

        def summary(group: list) -> dict:
            latency = [c.latency_ms for c in group]
            ttft = sorted(c.ttft_ms for c in group if c.ttft_ms is not None)
            return {
                "calls": len(group),
                "ok": sum(1 for c in group if c.status in ("ok", "end_turn")),
                "latency_ms": round(statistics.mean(latency)) if latency else None,
                "ttft_p50_ms": ttft[len(ttft) // 2] if ttft else None,
                "ttft_p95_ms": ttft[min(len(ttft) - 1, int(len(ttft) * 0.95))] if ttft else None,
                "input_tokens": sum(c.input_tokens for c in group),
                "output_tokens": sum(c.output_tokens for c in group),
                "cached_tokens": sum(c.cache_read_input_tokens for c in group),
                "cost_usd": round(sum(c.cost_usd or 0 for c in group), 4),
            }

        purposes = sorted({c.purpose for c in calls})
        interviews = {c.interview_id for c in calls if c.interview_id and c.purpose == "interviewer"}
        total = summary(calls)
        return {
            "total": total,
            "by_purpose": {p: summary([c for c in calls if c.purpose == p]) for p in purposes},
            "cost_per_interview_usd": round(total["cost_usd"] / len(interviews), 4) if interviews else None,
            "recent": [
                {
                    "purpose": c.purpose,
                    "model": c.model,
                    "status": c.status,
                    "latency_ms": c.latency_ms,
                    "ttft_ms": c.ttft_ms,
                    "cost_usd": c.cost_usd,
                    "at": c.created_at.isoformat(),
                }
                for c in calls[:15]
            ],
        }

    async def set_interviewer(self, interview_id: str, user_id: str, interviewer: str) -> Interview:
        """Change who runs the interview, until it starts."""
        async with self._locks[interview_id]:
            interview = await self.get(interview_id, user_id)
            if interview.status is not Status.CREATED:
                raise ConflictError("The interviewer can only change before the interview starts")
            if interview.interviewer != interviewer:
                past = [i for i in await self.repo.list_interviews(user_id) if i.id != interview_id]
                interview.interviewer = interviewer
                interview.memory = await self._memory(past, interviewer)
                await self.repo.update_interview(interview)
        return interview

    async def _memory(self, past: list[Interview], interviewer: str) -> str | None:
        """What this interviewer remembers from their last finished interview with the candidate."""
        earlier = next(
            (
                i
                for i in past
                if i.interviewer == interviewer
                and i.status is Status.COMPLETED
                and i.state.question_index >= 0
            ),
            None,
        )
        if earlier is None:
            return None
        when = (earlier.started_at or earlier.created_at).strftime("%d %B %Y").lstrip("0")
        asked = (await self.repo.get_interview_questions(earlier.id))[: earlier.state.question_index + 1]
        lines = [f"On {when} you interviewed them for a {earlier.level.value} {earlier.role} role and asked:"]
        lines += [f"- {question.text}" for question in asked[:8]]
        report = await self.repo.get_report(earlier.id)
        if report is not None:
            lines.append(f"Their overall score was {report.overall_score} out of 100.")
            if report.strengths:
                lines.append("They did well on: " + " ".join(report.strengths[:2]))
            if report.improvements:
                lines.append("They needed to work on: " + " ".join(report.improvements[:2]))
        return "\n".join(lines)

    async def report(self, interview_id: str, user_id: str) -> Report:
        """The feedback for a finished interview, written on first request and then kept.

        Raises LLMError if the model cannot write it; asking again tries again.
        """
        interview = await self.get(interview_id, user_id)
        if interview.status is not Status.COMPLETED:
            raise ConflictError("The interview is still running")
        async with self._report_locks[interview_id]:
            existing = await self.repo.get_report(interview_id)
            if existing is not None:
                return existing
            questions = await self.repo.get_interview_questions(interview_id)
            messages = await self.repo.list_messages(interview_id)
            request = report_prompts.report_request(interview, questions, messages)
            draft = await self.llm.write_report(request)
            by_number = {item.number: item for item in draft.questions}
            scored = []
            for item in request.answered:
                feedback = by_number.get(item.number)
                score = 0 if item.skipped or feedback is None else max(0, min(10, feedback.score))
                scored.append(
                    {
                        "number": item.number,
                        "question": item.question,
                        "score": score,
                        "skipped": item.skipped,
                        "covered": feedback.covered if feedback else [],
                        "missed": feedback.missed if feedback else item.rubric_points,
                        "comment": feedback.comment if feedback else "",
                        "better_answer": feedback.better_answer if feedback else "",
                    }
                )
            overall = round(sum(q["score"] for q in scored) * 10 / len(scored)) if scored else 0
            report = Report(
                interview_id=interview_id,
                overall_score=overall,
                verdict="ready" if overall >= 75 else "close" if overall >= 55 else "not_yet",
                summary=draft.summary,
                questions=scored,
                strengths=draft.strengths[:3],
                improvements=draft.improvements[:3],
                study_topics=draft.study_topics[:5],
            )
            await self.repo.save_report(report)
            return report

    async def scores(self, interviews: list[Interview]) -> dict[str, int]:
        return await self.repo.report_scores([i.id for i in interviews])

    async def get(self, interview_id: str, user_id: str) -> Interview:
        interview = await self.repo.get_interview(interview_id, user_id)
        if interview is None:
            raise NotFoundError
        return interview

    async def detail(self, interview_id: str, user_id: str) -> tuple[Interview, list[Message]]:
        interview = await self.get(interview_id, user_id)
        return interview, await self.repo.list_messages(interview_id)

    async def history(self, user_id: str) -> list[Interview]:
        return await self.repo.list_interviews(user_id)

    async def end(self, interview_id: str, user_id: str) -> Interview:
        await self.get(interview_id, user_id)
        async with self._locks[interview_id]:
            interview = await self.get(interview_id, user_id)
            if interview.status is not Status.COMPLETED:
                interview.status = Status.COMPLETED
                interview.ended_at = utcnow()
                await self.repo.update_interview(interview)
        return interview

    async def turn(self, interview_id: str, user_id: str, action: Action) -> AsyncIterator[Event]:
        """Stream one interviewer turn.

        Raises NotFoundError or ConflictError before the first event, never after it.
        """
        await self.get(interview_id, user_id)  # reject strangers before touching the lock
        lock = self._locks[interview_id]
        if lock.locked():
            raise ConflictError("A reply is already being generated")
        async with lock:
            interview, history = await self.detail(interview_id, user_id)
            replay = await self._accept(interview, history, action)
            yield "meta", progress(interview)
            if replay is not None:
                yield "speaker", {"id": replay.speaker or interview.interviewer}
                yield "token", {"text": replay.content}
                yield "done", {"message_id": replay.id, "content": replay.content}
                return
            history = await self.repo.list_messages(interview_id)
            async for event in self._reply(interview, history):
                yield event

    async def _accept(self, interview: Interview, history: list[Message], action: Action) -> Message | None:
        """Apply the user's action. Returns an earlier reply to replay, or None to generate one."""
        replies = [m for m in history if m.sender is Sender.INTERVIEWER]

        if isinstance(action, Answer):
            for index, message in enumerate(history):
                if message.client_message_id == action.client_message_id:
                    # A resend of something already saved: never save it twice.
                    later = [m for m in history[index + 1 :] if m.sender is Sender.INTERVIEWER]
                    if later:
                        return later[0]
                    self._require_open(interview)
                    return None
            self._require_open(interview)
            if interview.status is Status.CREATED:
                raise ConflictError("The interview has not started")
            if reply_is_pending(history):
                raise ConflictError("The previous reply has not arrived yet. Retry it first")
            await self.repo.add_message(
                Message(
                    interview_id=interview.id,
                    sender=Sender.CANDIDATE,
                    content=action.content,
                    question_index=interview.state.question_index,
                    answer_label=action.label,
                    client_message_id=action.client_message_id,
                    delivery=action.delivery,
                )
            )
            return None

        if replies and (interview.status is Status.COMPLETED or not reply_is_pending(history)):
            return replies[-1]
        self._require_open(interview)

        if interview.status is Status.CREATED:
            if isinstance(action, Retry):
                raise ConflictError("The interview has not started")
            _, interview.state = engine.start(interview.state, interview.duration, utcnow())
            interview.status = Status.IN_PROGRESS
            interview.started_at = utcnow()
            await self.repo.update_interview(interview)
        return None

    @staticmethod
    def _require_open(interview: Interview) -> None:
        if interview.status is Status.COMPLETED:
            raise ConflictError("This interview has ended")

    async def _follow_up(self, interview: Interview, questions: list, history: list[Message]) -> str | None:
        """What a vague or partial answer left out, if a follow-up question is worth asking."""
        state = interview.state
        last = history[-1] if history else None
        if (
            last is None
            or last.sender is not Sender.CANDIDATE
            or last.answer_label == SKIPPED_LABEL
            or not 0 <= state.question_index < len(questions)
            or state.follow_ups >= engine.MAX_FOLLOW_UPS
            or questions[state.question_index].qtype == PERSONAL
        ):
            return None
        try:
            assessment = await self.llm.assess_answer(
                assess_request(interview, questions[state.question_index], last.content)
            )
        except LLMError:
            return None  # the interview carries on without a follow-up
        if assessment.quality in ("vague", "partial") and assessment.follow_up.strip():
            return assessment.follow_up.strip()
        return None

    @staticmethod
    def _speaker(interview: Interview, move: engine.Move) -> str:
        """Who asks this turn: the lead opens and closes; a panel takes questions in turn."""
        lineup = [interview.interviewer, *interview.panel]
        if move.kind in (engine.MoveKind.WARMUP, engine.MoveKind.CLOSE) or len(lineup) == 1:
            return interview.interviewer
        return lineup[max(0, move.question_index) % len(lineup)]

    async def _reply(self, interview: Interview, history: list[Message]) -> AsyncIterator[Event]:
        questions = await self.repo.get_interview_questions(interview.id)
        if any(m.sender is Sender.INTERVIEWER for m in history):
            follow_up = await self._follow_up(interview, questions, history)
            move, state = engine.advance(interview.state, utcnow(), follow_up)
        else:
            move, state = engine.start(interview.state, interview.duration, utcnow())

        speaker = self._speaker(interview, move)
        yield "speaker", {"id": speaker}
        instruction = prompts.directive(move, questions, interview.role, speaker if interview.panel else None)
        request = ReplyRequest(
            system=prompts.system_prompt(interview, questions),
            messages=prompts.build_messages(history, instruction),
            purpose="interviewer",
            interview_id=interview.id,
            user_id=interview.user_id,
            fallback_text=prompts.scripted_reply(move, questions, interview, speaker),
        )
        try:
            async for event in self.llm.stream_reply(request):
                if isinstance(event, TextDelta):
                    yield "token", {"text": event.text}
                elif isinstance(event, Reset):
                    yield "reset", {}
                elif isinstance(event, Completed):
                    updated = replace(interview, state=state)
                    if move.kind is engine.MoveKind.CLOSE:
                        updated.status = Status.COMPLETED
                        updated.ended_at = utcnow()
                    message = Message(
                        interview_id=interview.id,
                        sender=Sender.INTERVIEWER,
                        content=event.text,
                        question_index=move.question_index,
                        directive=instruction,
                        speaker=speaker,
                    )
                    await self.repo.commit_turn(updated, message)
                    yield "meta", progress(updated)
                    yield "done", {"message_id": message.id, "content": message.content}
        except LLMError as error:
            yield (
                "error",
                {
                    "message": "The interviewer could not reply. Your answer is saved.",
                    "retryable": error.retryable,
                },
            )
