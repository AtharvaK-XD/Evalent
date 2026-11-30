"""Practice between interviews: the question library, a question a day, readiness for a role,
a practice plan from weak topics, comparing attempts at one question, and resume gaps."""

import hashlib
from collections import defaultdict
from datetime import date, timedelta

from app.domain import Interview, Question, Sender, Status, utcnow
from app.questions import CURVEBALL, GENERAL, INTRO, PERSONAL, role_key
from app.repos.base import Repository
from app.retrieval import Embedder
from app.retrieval import gaps as find_gaps

# Kinds of question a candidate can practise on their own from the library.
LIBRARY_QTYPES = {"technical", "behavioural", "system_design", "coding", "debugging", "sql", "hr"}
# Most recent reports that count toward readiness, newest weighted most.
READINESS_WINDOW = 5


def _day(interview: Interview) -> date:
    return (interview.started_at or interview.created_at).date()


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


class PracticeService:
    def __init__(self, repo: Repository, embedder: Embedder) -> None:
        self.repo = repo
        self.embedder = embedder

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
                if q.get("topic") and q.get("qtype") not in (PERSONAL, INTRO, CURVEBALL):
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
