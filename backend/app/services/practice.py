"""Practice between interviews: the question library, a question a day, readiness for a role,
a practice plan from weak topics, comparing attempts at one question, resume gaps, questions to
review again (spaced repetition), a weekly summary and interview diary, a bank of prepared
stories, and a copy of everything to keep."""

import hashlib
import re
from collections import Counter, defaultdict
from datetime import date, timedelta

from app.domain import Interview, Question, Report, Sender, Status, Story, utcnow
from app.questions import CURVEBALL, GENERAL, INTRO, PERSONAL, role_key
from app.repos.base import Repository
from app.retrieval import Embedder, QuestionIndex, cosine
from app.retrieval import gaps as find_gaps

# Kinds of question a candidate can practise on their own from the library.
LIBRARY_QTYPES = {"technical", "behavioural", "system_design", "coding", "debugging", "sql", "hr", "case"}
# Most recent reports that count toward readiness, newest weighted most.
READINESS_WINDOW = 5
# A question answered below GOOD_SCORE comes back after these many days, then the next, then the
# last, until it is answered well.
REVIEW_STEPS = (1, 3, 7)
GOOD_SCORE = 7
# Themes a prepared story can show, found by the words it uses.
STORY_THEMES: dict[str, tuple[str, ...]] = {
    "conflict": ("conflict", "disagree", "argument", "clash", "tension", "pushed back"),
    "failure": ("fail", "mistake", "went wrong", "broke", "outage", "missed", "lost"),
    "leadership": (
        "i led",
        "leading",
        "leader",
        "mentor",
        "managed",
        "organised",
        "organized",
        "coordinated",
    ),
    "teamwork": ("team", "together", "collaborat", "helped", "paired"),
    "deadline": ("deadline", "pressure", "urgent", "late", "rush", "overnight"),
    "ownership": ("owned", "took charge", "responsib", "initiative", "volunteer"),
    "learning": ("learn", "taught myself", "new to me", "picked up", "course"),
    "customer": ("customer", "client", "user"),
    "ambiguity": ("unclear", "ambigu", "uncertain", "no spec", "kept changing"),
    "influence": ("convinc", "persuad", "influence", "buy-in", "stakeholder"),
}
# Questions a story can answer, and the question topics each theme suits.
STORY_QTYPES = {"behavioural"}
THEME_TOPICS: dict[str, set[str]] = {
    "conflict": {"conflict", "teamwork", "stakeholders"},
    "failure": {"failure", "ownership", "feedback"},
    "leadership": {"initiative", "collaboration", "teamwork"},
    "teamwork": {"teamwork", "collaboration", "conflict"},
    "deadline": {"delivery", "prioritisation"},
    "ownership": {"ownership", "initiative", "failure"},
    "learning": {"learning", "growth", "feedback"},
    "customer": {"communication", "stakeholders"},
    "ambiguity": {"judgement", "adaptability"},
    "influence": {"stakeholders", "communication"},
}
# Kinds of question whose topics are not skills to practise (a discussion theme, a negotiation step).
NOT_TOPICS = {PERSONAL, INTRO, CURVEBALL, "reverse", "negotiation", "group"}


def _day(interview: Interview, offset_minutes: int = 0) -> date:
    """The day it happened, in UTC or, with offset_minutes, in the person's own time zone."""
    return ((interview.started_at or interview.created_at) + timedelta(minutes=offset_minutes)).date()


def streak(interviews: list[Interview], today: date) -> int:
    """Days in a row, ending today or yesterday, with at least one finished interview."""
    days = {_day(i) for i in interviews if i.status is Status.COMPLETED}
    day = today if today in days else today - timedelta(days=1)
    count = 0
    while day in days:
        count += 1
        day -= timedelta(days=1)
    return count


def readiness(scores: list[int]) -> int | None:
    """Weighted average of the newest scores (newest first in the list)."""
    recent = scores[:READINESS_WINDOW]
    if not recent:
        return None
    weights = range(len(recent), 0, -1)
    return round(sum(s * w for s, w in zip(recent, weights, strict=False)) / sum(weights))


def label(score: int | None) -> str:
    if score is None:
        return "No interviews yet"
    return "Ready" if score >= 75 else "Close" if score >= 55 else "Not yet"


def review_schedule(history: dict[str, list[tuple[date, int]]], today: date) -> list[dict]:
    """Questions to answer again, soonest first.

    history maps a question slug to its (day, score) answers, oldest first. A question whose latest
    answer was weak comes back REVIEW_STEPS[n] days after it, where n counts the weak answers in a
    row; once it is answered well it drops out.
    """
    out = []
    for slug, answers in history.items():
        last_day, last_score = answers[-1]
        if last_score >= GOOD_SCORE:
            continue
        weak_run = 0
        for _, score in reversed(answers):
            if score >= GOOD_SCORE:
                break
            weak_run += 1
        step = min(weak_run, len(REVIEW_STEPS))
        due = last_day + timedelta(days=REVIEW_STEPS[step - 1])
        out.append(
            {
                "slug": slug,
                "last_score": last_score,
                "last_day": last_day.isoformat(),
                "due": due.isoformat(),
                "due_now": due <= today,
                "step": step,
            }
        )
    return sorted(out, key=lambda r: (r["due"], r["last_score"]))


def story_tags(text: str) -> list[str]:
    lowered = " ".join(text.lower().split())
    return [theme for theme, words in STORY_THEMES.items() if any(w in lowered for w in words)]


def _first_sentence(text: str) -> str:
    sentence = re.split(r"(?<=[.!?])\s", text.strip(), maxsplit=1)[0]
    return sentence[:160]


def _spoken(messages) -> tuple[float, int, int]:
    """Seconds spoken, words and filler words across the spoken answers of one interview."""
    seconds = words = fillers = 0
    for m in messages:
        d = m.delivery or {}
        if m.sender is Sender.CANDIDATE and d.get("seconds", 0) > 0:
            seconds += d["seconds"]
            words += d.get("words", 0)
            fillers += d.get("fillers", 0)
    return seconds, words, fillers


class PracticeService:
    def __init__(self, repo: Repository, embedder: Embedder) -> None:
        self.repo = repo
        self.embedder = embedder
        self.index = QuestionIndex(embedder)
        self._story_vectors: dict[str, tuple[str, list[float]]] = {}

    async def _scored(self, user_id: str) -> list[tuple[Interview, Report]]:
        """Finished interviews with a report, newest first."""
        out = []
        for interview in await self.repo.list_interviews(user_id):
            if interview.status is not Status.COMPLETED:
                continue
            report = await self.repo.get_report(interview.id)
            if report is not None:
                out.append((interview, report))
        return out

    async def review(self, user_id: str) -> dict:
        """Questions answered badly, due again on a 1, 3 and 7 day ladder until answered well."""
        history: dict[str, list[tuple[date, int]]] = defaultdict(list)
        for interview, report in reversed(await self._scored(user_id)):
            for q in report.questions:
                if q.get("slug") and q.get("qtype") in LIBRARY_QTYPES:
                    history[q["slug"]].append((_day(interview), int(q["score"])))
        schedule = review_schedule(history, utcnow().date())
        found = {q.slug: q for q in await self.repo.questions_by_slugs([r["slug"] for r in schedule])}
        items = [{**r, "question": _public(found[r["slug"]])} for r in schedule if r["slug"] in found]
        return {
            "due": [r for r in items if r["due_now"]][:10],
            "upcoming": [r for r in items if not r["due_now"]][:10],
        }

    async def weekly(self, user_id: str, offset_minutes: int = 0) -> dict:
        """This week against last week, filler words day by day, one thing to work on, and a diary
        of the last ten interviews. Days are counted in the person's time zone (offset_minutes)."""
        today = (utcnow() + timedelta(minutes=offset_minutes)).date()
        scored = await self._scored(user_id)

        def day(interview: Interview) -> date:
            return _day(interview, offset_minutes)

        week = [(i, r) for i, r in scored if (today - day(i)).days < 7]
        before = [(i, r) for i, r in scored if 7 <= (today - day(i)).days < 14]

        def average(group: list[tuple[Interview, Report]]) -> int | None:
            return round(sum(r.overall_score for _, r in group) / len(group)) if group else None

        days = []
        fillers: Counter[str] = Counter()
        for back in range(6, -1, -1):
            when = today - timedelta(days=back)
            seconds = words = count = 0.0
            for interview, _ in week:
                if day(interview) != when:
                    continue
                messages = await self.repo.list_messages(interview.id)
                s, w, c = _spoken(messages)
                seconds, words, count = seconds + s, words + w, count + c
                for m in messages:
                    fillers.update((m.delivery or {}).get("filler_words") or {})
            minutes = seconds / 60
            days.append(
                {
                    "day": when.isoformat(),
                    "fillers_per_minute": round(count / minutes, 1) if minutes >= 0.5 else None,
                    "words_per_minute": round(words / minutes) if minutes >= 0.5 else None,
                }
            )
        topics: dict[str, list[int]] = defaultdict(list)
        for _, report in week:
            for q in report.questions:
                if q.get("topic") and q.get("qtype") not in NOT_TOPICS:
                    topics[q["topic"]].append(q["score"])
        weakest = min(topics.items(), key=lambda t: sum(t[1]) / len(t[1]), default=None)
        measured = [d["fillers_per_minute"] for d in days if d["fillers_per_minute"] is not None]
        if weakest and sum(weakest[1]) / len(weakest[1]) < GOOD_SCORE:
            mean = sum(weakest[1]) / len(weakest[1])
            focus = f"Work on {weakest[0].replace('_', ' ')}: it averaged {mean:.1f}/10."
        elif measured and measured[-1] >= 4:
            top = ", ".join(f'"{w}"' for w, _ in fillers.most_common(2))
            focus = f"Cut filler words ({top}): replace them with a short silent pause."
        elif week:
            focus = "Keep going: try a harder interview type or the pressure style next."
        else:
            focus = "Do one interview this week to get a summary."

        diary = []
        for n, (interview, report) in enumerate(scored[:10]):
            previous = next(
                (r for i, r in scored[n + 1 :] if role_key(i.role) == role_key(interview.role)), None
            )
            if previous is None:
                change = "Your first scored interview for this role."
            else:
                delta = report.overall_score - previous.overall_score
                change = (
                    f"Up {delta} on your last {interview.role} interview."
                    if delta > 0
                    else f"Down {-delta} on your last {interview.role} interview."
                    if delta < 0
                    else f"The same score as your last {interview.role} interview."
                )
            note = report.improvements[0] if report.improvements else report.summary
            diary.append(
                {
                    "interview_id": interview.id,
                    "date": (interview.started_at or interview.created_at).isoformat(),
                    "role": interview.role,
                    "type": interview.type.value,
                    "interviewer": interview.interviewer,
                    "score": report.overall_score,
                    "change": change,
                    "note": _first_sentence(note),
                }
            )
        return {
            "this_week": {"interviews": len(week), "average": average(week)},
            "last_week": {"interviews": len(before), "average": average(before)},
            "days": days,
            "top_fillers": [[w, n] for w, n in fillers.most_common(3)],
            "focus": focus,
            "diary": diary,
        }

    async def stories(self, user_id: str, role: str = GENERAL) -> list[dict]:
        """The candidate's stories, each with its themes and the questions it would answer best."""
        stories = await self.repo.list_stories(user_id)
        if not stories:
            return []
        bank = [
            q
            for q in await self.repo.list_questions(sorted({role_key(role), GENERAL}))
            if q.qtype in STORY_QTYPES
        ]
        vectors = await self.index.vectors(bank)
        stale = [s for s in stories if self._story_vectors.get(s.id, ("",))[0] != s.text]
        if stale:
            made = await self.embedder.embed([f"{s.title}. {s.text}" for s in stale], "query")
            self._story_vectors.update({s.id: (s.text, v) for s, v in zip(stale, made, strict=True)})
        out = []
        for story in stories:
            vector = self._story_vectors[story.id][1]
            suits = set().union(*(THEME_TOPICS.get(tag, set()) for tag in story.tags))

            def fit(q: Question, vector=vector, suits=suits) -> float:
                # Meaning first; a question on a theme the story shows gets a lift.
                return cosine(vector, vectors[q.slug]) + (0.3 if q.topic in suits else 0)

            ranked = sorted(bank, key=fit, reverse=True)
            out.append(
                {
                    "id": story.id,
                    "title": story.title,
                    "text": story.text,
                    "tags": story.tags,
                    "created_at": story.created_at.isoformat(),
                    "fits": [_public(q) for q in ranked[:3]],
                }
            )
        return out

    async def add_story(self, user_id: str, title: str, text: str) -> Story:
        story = Story(
            user_id=user_id,
            title=" ".join(title.split()),
            text=text.strip(),
            tags=story_tags(f"{title} {text}"),
        )
        await self.repo.save_story(story)
        return story

    async def delete_story(self, user_id: str, story_id: str) -> bool:
        self._story_vectors.pop(story_id, None)
        return await self.repo.delete_story(user_id, story_id)

    async def export(self, user_id: str) -> dict:
        """Everything kept about this person, to save as a file they control."""
        interviews = []
        for interview in await self.repo.list_interviews(user_id):
            questions = await self.repo.get_interview_questions(interview.id)
            report = await self.repo.get_report(interview.id)
            interviews.append(
                {
                    "id": interview.id,
                    "role": interview.role,
                    "level": interview.level.value,
                    "type": interview.type.value,
                    "duration": interview.duration,
                    "interviewer": interview.interviewer,
                    "panel": interview.panel,
                    "status": interview.status.value,
                    "created_at": interview.created_at.isoformat(),
                    "questions": [q.text for q in questions],
                    "transcript": [
                        {
                            "from": "you" if m.sender is Sender.CANDIDATE else (m.speaker or "interviewer"),
                            "text": m.content,
                            "question": m.question_index + 1,
                            "at": m.created_at.isoformat(),
                        }
                        for m in await self.repo.list_messages(interview.id)
                    ],
                    "report": None
                    if report is None
                    else {
                        "overall_score": report.overall_score,
                        "verdict": report.verdict,
                        "summary": report.summary,
                        "questions": report.questions,
                        "strengths": report.strengths,
                        "improvements": report.improvements,
                        "study_topics": report.study_topics,
                    },
                }
            )
        stories = [
            {"title": s.title, "text": s.text, "tags": s.tags, "created_at": s.created_at.isoformat()}
            for s in await self.repo.list_stories(user_id)
        ]
        return {"exported_at": utcnow().isoformat(), "interviews": interviews, "stories": stories}

    async def library(self, role: str) -> list[Question]:
        bank = await self.repo.list_questions(sorted({role_key(role), GENERAL}))
        return [q for q in bank if q.qtype in LIBRARY_QTYPES]

    async def daily(self, user_id: str, role: str) -> dict:
        """Today's question (the same all day for this person and role) and their streak."""
        today = utcnow().date()
        pool = [q for q in await self.library(role) if q.qtype not in ("hr", "project")]
        seed = hashlib.sha256(f"{today.isoformat()}|{user_id}|{role_key(role)}".encode()).digest()
        question = pool[int.from_bytes(seed[:4], "big") % len(pool)] if pool else None
        interviews = await self.repo.list_interviews(user_id)
        done = False
        if question is not None:
            for interview in interviews:
                if interview.status is Status.COMPLETED and _day(interview) == today:
                    slugs = [q.slug for q in await self.repo.get_interview_questions(interview.id)]
                    if question.slug in slugs:
                        done = True
                        break
        return {
            "question": _public(question) if question else None,
            "done_today": done,
            "streak": streak(interviews, today),
        }

    async def overview(self, user_id: str, role: str) -> dict:
        """How ready they are for this role, the trend, and what to practise next."""
        key = role_key(role)
        interviews = [
            i
            for i in await self.repo.list_interviews(user_id)
            if i.status is Status.COMPLETED and (role_key(i.role) == key or key == GENERAL)
        ]
        reports = []
        for interview in interviews[:12]:
            report = await self.repo.get_report(interview.id)
            if report is not None:
                reports.append((interview, report))
        scores = [r.overall_score for _, r in reports]
        by_topic: dict[str, list[int]] = defaultdict(list)
        recent_slugs: set[str] = set()
        for _, report in reports[:READINESS_WINDOW]:
            for q in report.questions:
                if q.get("slug"):
                    recent_slugs.add(q["slug"])
                if q.get("topic") and q.get("qtype") not in NOT_TOPICS:
                    by_topic[q["topic"]].append(q["score"])
        weak = sorted(
            ((topic, sum(s) / len(s)) for topic, s in by_topic.items() if sum(s) / len(s) < 7),
            key=lambda t: t[1],
        )[:3]
        library = await self.library(role)
        plan = []
        for topic, average in weak:
            drills = [q for q in library if q.topic == topic and q.slug not in recent_slugs][:3]
            drills = drills or [q for q in library if q.topic == topic][:2]
            plan.append(
                {"topic": topic, "average": round(average, 1), "questions": [_public(q) for q in drills]}
            )
        score = readiness(scores)
        return {
            "role": role,
            "readiness": score,
            "label": label(score),
            "interviews_counted": min(len(scores), READINESS_WINDOW),
            "trend": list(reversed(scores[:10])),
            "plan": plan,
            "study_topics": reports[0][1].study_topics if reports else [],
            "streak": streak(await self.repo.list_interviews(user_id), utcnow().date()),
        }

    async def attempts(self, user_id: str, slug: str) -> dict:
        """Every answer this person has given to one question, newest first, with its score."""
        out = []
        question_text = None
        for interview in await self.repo.list_interviews(user_id):
            questions = await self.repo.get_interview_questions(interview.id)
            index = next((i for i, q in enumerate(questions) if q.slug == slug), None)
            if index is None or index > interview.state.question_index:
                continue
            question_text = questions[index].text
            messages = await self.repo.list_messages(interview.id)
            said = [m.content for m in messages if m.sender is Sender.CANDIDATE and m.question_index == index]
            if not said:
                continue
            report = await self.repo.get_report(interview.id)
            entry = next((q for q in (report.questions if report else []) if q["number"] == index + 1), None)
            out.append(
                {
                    "interview_id": interview.id,
                    "date": (interview.started_at or interview.created_at).isoformat(),
                    "interviewer": interview.interviewer,
                    "answer": "\n\n".join(said),
                    "score": entry["score"] if entry else None,
                    "comment": entry["comment"] if entry else "",
                }
            )
        if question_text is None:
            found = await self.repo.questions_by_slugs([slug])
            question_text = found[0].text if found and not found[0].owner_id else None
        return {"slug": slug, "question": question_text, "attempts": out}

    async def gaps(self, resume: str, job_description: str) -> list[dict]:
        return await find_gaps(self.embedder, resume, job_description)

    async def delete_everything(self, user_id: str) -> int:
        """Remove every interview, answer, report and written question of this person."""
        return await self.repo.delete_user_data(user_id)


def _public(question: Question) -> dict:
    """What the browser may see about a question: never the rubric."""
    return {
        "slug": question.slug,
        "text": question.text,
        "qtype": question.qtype,
        "topic": question.topic,
        "difficulty": question.difficulty,
        "role": question.role,
    }
