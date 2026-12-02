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
from uuid import uuid4

from app.domain import (
    EDITOR_QTYPES,
    Interview,
    InterviewState,
    InterviewType,
    Level,
    Message,
    Question,
    Report,
    Sender,
    Status,
    new_id,
    utcnow,
)
from app.engine import interview as engine
from app.llm.base import LLM, Completed, LLMError, ReplyRequest, Reset, TextDelta
from app.llm.prompts import interviewer as prompts
from app.llm.prompts import report as report_prompts
from app.llm.prompts.assess import assess_request
from app.personas import DEFAULT_INTERVIEWER, PERSONAS
from app.questions import CURVEBALL, GENERAL, INTRO, PERSONAL, role_key, select_questions
from app.repos.base import Repository
from app.retrieval import Embedder, LocalEmbedder, QuestionIndex

SKIP_TEXT = "(skipped this question)"
SKIPPED_LABEL = "skipped"
# Questions asked in this many recent interviews are not asked again if avoidable.
RECENT_INTERVIEWS = 3
MAX_HINTS_PER_QUESTION = 2
# Question kinds where pushing back on a strong answer makes sense.
CHALLENGE_QTYPES = {"technical", "system_design", "project", "case", "takehome"}
CUSTOM_ROLE = "custom"
CUSTOM_RUBRIC = [
    "Answers the question directly",
    "Gives a concrete example from real experience",
    "Explains the reasoning and trade-offs",
    "Clear structure and a definite ending",
]
_FIRST_HINTS = {
    "coding": "Start with the simplest input you can think of, and say what the function should return.",
    "debugging": "Run the code in your head with the smallest input that could go wrong, line by line.",
    "sql": "Write down which tables hold the answer and how they join before writing the query.",
    "system_design": "Begin with who uses it and how much traffic, then sketch the main parts.",
    "behavioural": "Pick one real situation and tell it as situation, task, what you did, and the result.",
    "technical": "Define the key idea in one sentence, then show how you would use it on a real system.",
    "project": "Anchor your answer in one concrete part of the project you know best.",
    "case": "Ask one clarifying question, then split the problem into two or three parts out loud.",
    "takehome": "Point at one specific file or function in your submission and start from there.",
    "reverse": "Ask what the first few months in the role would actually involve.",
    "negotiation": "Thank them, then give your researched range and the reason for it before reacting.",
    "group": "Start by naming one point someone made, then add your own reason.",
}
# Rounds where the interviewer never asks a follow-up of their own: the candidate leads.
NO_FOLLOW_UPS = {InterviewType.INTRO, InterviewType.REVERSE, InterviewType.NEGOTIATION}
# Pressure interviews push back more often.
PRESSURE_CHALLENGES = 2
_GENERIC_HINTS = (
    "Take a breath. Give one concrete example from your own experience, then say what it shows.",
    "Say your structure first, for example 'three things', then go through them.",
)

Event = tuple[str, dict]


class NotFoundError(Exception):
    pass


class ConflictError(Exception):
    pass


class LimitError(Exception):
    """The candidate has started as many interviews today as the server allows."""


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
    def __init__(
        self, repo: Repository, llm: LLM, embedder: Embedder | None = None, daily_limit: int = 20
    ) -> None:
        self.repo = repo
        self.llm = llm
        self.embedder: Embedder = embedder or LocalEmbedder()
        self.index = QuestionIndex(self.embedder)
        self.daily_limit = daily_limit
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
        options: dict | None = None,
        custom_questions: list[str] | None = None,
        question_slugs: list[str] | None = None,
    ) -> Interview:
        """A new interview. custom_questions (the candidate's own) or question_slugs (picked from the
        library) replace the usual selection when given."""
        past = await self.repo.list_interviews(user_id)
        today = utcnow().date()
        if sum(1 for i in past if i.created_at.date() == today) >= self.daily_limit:
            raise LimitError(f"You can start up to {self.daily_limit} interviews a day. Come back tomorrow.")
        if custom_questions:
            questions = [
                Question(
                    id=new_id(),
                    slug=f"custom-{uuid4().hex}",
                    role=CUSTOM_ROLE,
                    level="any",
                    topic="your question",
                    qtype="technical",
                    difficulty="medium",
                    text=" ".join(text.split()),
                    rubric_points=CUSTOM_RUBRIC,
                    owner_id=user_id,
                )
                for text in custom_questions
            ]
            await self.repo.upsert_questions(questions)
        elif question_slugs:
            found = {q.slug: q for q in await self.repo.questions_by_slugs(question_slugs)}
            questions = [
                found[s] for s in dict.fromkeys(question_slugs) if s in found and not found[s].owner_id
            ]
        else:
            asked: set[str] = set()
            for earlier in past[:RECENT_INTERVIEWS]:
                asked.update(q.id for q in await self.repo.get_interview_questions(earlier.id))
            bank = await self.repo.list_questions(sorted({role_key(role), GENERAL}))
            ranker = None
            profile = "\n".join(
                x for x in (role, job_description, resume, (options or {}).get("project")) if x
            )
            if resume or job_description:
                ranker, _ = await self.index.ranker(bank, profile)
            questions = select_questions(bank, role, interview_type, duration, exclude=asked, ranker=ranker)
        if not questions:
            raise ConflictError("No questions were found for that interview")
        panel = [p for p in dict.fromkeys(panel or []) if p != interviewer][:2]
        if interview_type is InterviewType.GROUP:
            # A group discussion needs other people at the table.
            panel += [p for p in PERSONAS if p != interviewer and p not in panel][: 2 - len(panel)]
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
            panel=panel,
            options={k: v for k, v in (options or {}).items() if v},
            state=InterviewState(total_questions=len(questions)),
        )
        await self.repo.create_interview(interview, [q.id for q in questions])
        return interview

    async def current_question(self, interview: Interview) -> dict | None:
        """What the browser needs about the question being asked now (editor code, kind)."""
        index = interview.state.question_index
        if index < 0:
            return None
        questions = await self.repo.get_interview_questions(interview.id)
        if index >= len(questions):
            return None
        return self._question_info(questions[index], index, interview.state)

    @staticmethod
    def _question_info(question: Question, index: int, state: InterviewState) -> dict:
        return {
            "index": index,
            "qtype": question.qtype,
            "topic": question.topic,
            "editor": question.qtype in EDITOR_QTYPES,
            "code": question.code if question.qtype in EDITOR_QTYPES else None,
            "hints_left": MAX_HINTS_PER_QUESTION - state.hints.count(index),
        }

    async def hint(self, interview_id: str, user_id: str) -> dict:
        """A nudge on the current question. Each one is noted in the report."""
        await self.get(interview_id, user_id)
        lock = self._locks[interview_id]
        if lock.locked():
            raise ConflictError("Wait for the interviewer to finish speaking")
        async with lock:
            interview = await self.get(interview_id, user_id)
            index = interview.state.question_index
            if interview.status is not Status.IN_PROGRESS or index < 0:
                raise ConflictError("Hints are for interview questions")
            given = interview.state.hints.count(index)
            if given >= MAX_HINTS_PER_QUESTION:
                raise ConflictError("You have used both hints for this question")
            question = (await self.repo.get_interview_questions(interview_id))[index]
            interview.state = replace(interview.state, hints=(*interview.state.hints, index))
            await self.repo.update_interview(interview)
        return {"hint": _hint_text(question, given), "hints_left": MAX_HINTS_PER_QUESTION - given - 1}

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
            options=dict(interview.options),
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
        per_answer = [
            {
                "question_number": m.question_index + 1,
                "seconds": round(m.delivery["seconds"]),
                "words_per_minute": round(m.delivery.get("words", 0) / (m.delivery["seconds"] / 60))
                if m.delivery["seconds"] >= 8
                else None,
                "fillers": m.delivery.get("fillers", 0),
            }
            for m in messages
            if m.sender is Sender.CANDIDATE and m.delivery and m.delivery.get("seconds", 0) > 0
        ]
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
            "moments": _moments(messages),
            "per_answer": per_answer,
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

    async def cost(self, interview_id: str, user_id: str) -> dict:
        """What this interview cost in model calls (nothing in the demo, which calls no model)."""
        await self.get(interview_id, user_id)
        calls = await self.repo.list_llm_calls_for(interview_id=interview_id)
        return {
            "model_calls": len(calls),
            "cost_usd": round(sum(c.cost_usd or 0 for c in calls), 4) if calls else None,
        }

    async def spending(self, user_id: str) -> dict:
        """This person's model spend: this month, and on average per finished interview."""
        calls = await self.repo.list_llm_calls_for(user_id=user_id)
        now = utcnow()
        month = [c for c in calls if (c.created_at.year, c.created_at.month) == (now.year, now.month)]
        interviews = {c.interview_id for c in calls if c.interview_id and c.purpose == "interviewer"}
        total = sum(c.cost_usd or 0 for c in calls)
        return {
            "this_month_usd": round(sum(c.cost_usd or 0 for c in month), 4),
            "per_interview_usd": round(total / len(interviews), 4) if interviews else None,
            "model_calls": len(calls),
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
            thinking: Counter[int] = Counter()
            for m in messages:
                if m.sender is Sender.CANDIDATE and m.delivery:
                    thinking[m.question_index] += round(float(m.delivery.get("thinking", 0) or 0))
            scored = []
            for item in request.answered:
                feedback = by_number.get(item.number)
                score = 0 if item.skipped or feedback is None else max(0, min(10, feedback.score))
                question = questions[item.number - 1] if 0 < item.number <= len(questions) else None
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
                        "slug": question.slug if question else None,
                        "topic": question.topic if question else None,
                        "qtype": question.qtype if question else None,
                        "hints": interview.state.hints.count(item.number - 1),
                        "thinking_seconds": thinking[item.number - 1],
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

    async def _follow_up(
        self, interview: Interview, questions: list, history: list[Message]
    ) -> tuple[str | None, str | None]:
        """(what a vague answer left out, a claim in a strong answer to push back on), when worth it."""
        state = interview.state
        last = history[-1] if history else None
        if (
            last is None
            or last.sender is not Sender.CANDIDATE
            or last.answer_label == SKIPPED_LABEL
            or (last.delivery or {}).get("cut_in")
            or not 0 <= state.question_index < len(questions)
            or state.follow_ups >= engine.MAX_FOLLOW_UPS
            or questions[state.question_index].qtype in (PERSONAL, INTRO, CURVEBALL)
            or interview.type in NO_FOLLOW_UPS
            or interview.options.get("style") == "rapid"
        ):
            return None, None
        if interview.type is InterviewType.GROUP:
            # Someone at the table always answers the candidate's point once per topic.
            return "the candidate's point", None
        question = questions[state.question_index]
        try:
            assessment = await self.llm.assess_answer(assess_request(interview, question, last.content))
        except LLMError:
            return None, None  # the interview carries on without a follow-up
        if assessment.quality in ("vague", "partial") and assessment.follow_up.strip():
            return assessment.follow_up.strip(), None
        if (
            assessment.quality == "strong"
            and assessment.challenge.strip()
            and question.qtype in CHALLENGE_QTYPES
            and interview.options.get("style") != "friendly"
        ):
            return None, assessment.challenge.strip()
        return None, None

    @staticmethod
    def _speaker(interview: Interview, move: engine.Move) -> str:
        """Who asks this turn: the lead opens and closes; a panel takes questions in turn."""
        lineup = [interview.interviewer, *interview.panel]
        if move.kind in (engine.MoveKind.WARMUP, engine.MoveKind.CLOSE) or len(lineup) == 1:
            return interview.interviewer
        if interview.type is InterviewType.GROUP and move.kind is engine.MoveKind.FOLLOW_UP:
            # In a discussion, someone other than whoever raised the topic answers you.
            return lineup[(max(0, move.question_index) + 1) % len(lineup)]
        return lineup[max(0, move.question_index) % len(lineup)]

    async def _reply(self, interview: Interview, history: list[Message]) -> AsyncIterator[Event]:
        questions = await self.repo.get_interview_questions(interview.id)
        if any(m.sender is Sender.INTERVIEWER for m in history):
            follow_up, challenge = await self._follow_up(interview, questions, history)
            pressure = interview.options.get("style") == "pressure"
            limit = PRESSURE_CHALLENGES if pressure else engine.MAX_CHALLENGES
            move, state = engine.advance(interview.state, utcnow(), follow_up, challenge, limit)
        else:
            move, state = engine.start(interview.state, interview.duration, utcnow())

        speaker = self._speaker(interview, move)
        yield "speaker", {"id": speaker}
        last = history[-1] if history else None
        cut_in = bool(last and last.sender is Sender.CANDIDATE and (last.delivery or {}).get("cut_in"))
        previous = next((m.speaker for m in reversed(history) if m.sender is Sender.INTERVIEWER), None)
        on_panel = speaker if interview.panel else None
        before = previous if interview.panel else None
        instruction = prompts.directive(
            move,
            questions,
            interview.role,
            on_panel,
            previous_speaker=before,
            cut_in=cut_in,
            interview_type=interview.type,
        )
        request = ReplyRequest(
            system=prompts.system_prompt(interview, questions),
            messages=prompts.build_messages(history, instruction),
            purpose="interviewer",
            interview_id=interview.id,
            user_id=interview.user_id,
            fallback_text=prompts.scripted_reply(
                move, questions, interview, speaker, previous_speaker=before, cut_in=cut_in
            ),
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
                    if move.kind is engine.MoveKind.ASK and 0 <= move.question_index < len(questions):
                        yield (
                            "question",
                            self._question_info(questions[move.question_index], move.question_index, state),
                        )
                    yield "done", {"message_id": message.id, "content": message.content}
        except LLMError as error:
            yield (
                "error",
                {
                    "message": "The interviewer could not reply. Your answer is saved.",
                    "retryable": error.retryable,
                },
            )


def _hint_text(question: Question, given: int) -> str:
    """The first hint is a way in; the second points at something a good answer covers."""
    if question.qtype in (PERSONAL, INTRO, CURVEBALL, "hr", "reverse") or not question.rubric_points:
        return _GENERIC_HINTS[given % len(_GENERIC_HINTS)]
    if given == 0:
        return _FIRST_HINTS.get(
            question.qtype, "Start with the main idea in one sentence, then give an example."
        )
    point = question.rubric_points[0].rstrip(".")
    return f"One thing a strong answer covers: {point[0].lower()}{point[1:]}."


def _moments(messages: list[Message]) -> list[dict]:
    """Answers worth hearing again: long pauses, many filler words, running long, cut off, hints."""
    moments = []
    answer = 0
    for message in messages:
        if message.sender is not Sender.CANDIDATE or message.answer_label == SKIPPED_LABEL:
            continue
        answer += 1
        d = message.delivery or {}
        seconds = float(d.get("seconds", 0) or 0)
        found = []
        if d.get("cut_in"):
            found.append("The interviewer cut in because this ran long")
        elif seconds > 150:
            found.append(f"Ran for {round(seconds / 60, 1)} minutes")
        if float(d.get("longest_pause", 0) or 0) >= 5:
            found.append(f"A {round(d['longest_pause'])}-second pause")
        if seconds >= 20 and d.get("fillers", 0) / (seconds / 60) >= 6:
            top = max((d.get("filler_words") or {"um": 0}).items(), key=lambda kv: kv[1])[0]
            found.append(f'{d["fillers"]} filler words, mostly "{top}"')
        if float(d.get("thinking", 0) or 0) >= 5:
            found.append(f"Took {round(d['thinking'])} seconds to think first")
        if found:
            moments.append(
                {
                    "answer": answer,
                    "question_number": message.question_index + 1,
                    "notes": found,
                    "excerpt": " ".join(message.content.split()[:24]),
                }
            )
    return moments[:8]
