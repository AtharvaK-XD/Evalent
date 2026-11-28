"""Phase 1 question bank: a fixed seed file and a simple selection rule.

Phase 2 replaces select_questions with retrieval over embeddings.
"""

import json
import random
from itertools import zip_longest
from pathlib import Path

from app.config import BACKEND_ROOT
from app.domain import InterviewType, Question, new_id

QUESTIONS_DIR = BACKEND_ROOT / "data" / "questions"
GENERAL = "general"
PERSONAL = "personal"
QUESTION_COUNTS = {15: 5, 30: 7, 45: 10}
# Questions about preferences and the person, not the job, asked in every interview.
PERSONAL_COUNTS = {15: 2, 30: 2, 45: 3}

_ROLE_KEYS = {
    "ai engineer": "ai_engineer",
    "frontend": "frontend",
    "frontend developer": "frontend",
    "frontend engineer": "frontend",
    "data analyst": "data_analyst",
    "backend developer": "backend",
    "backend engineer": "backend",
    "ml engineer": "ml_engineer",
    "machine learning engineer": "ml_engineer",
    "product manager": "product_manager",
}


def role_key(role: str) -> str:
    """Map a free-text role to a question bank role. Unknown roles use general questions."""
    return _ROLE_KEYS.get(" ".join(role.lower().split()), GENERAL)


def load_seed_questions(folder: Path = QUESTIONS_DIR) -> list[Question]:
    """Every question file in the folder (seed.json, more.json, ...), merged by slug."""
    items: dict[str, dict] = {}
    for path in sorted(folder.glob("*.json")):
        for item in json.loads(path.read_text(encoding="utf-8")):
            items[item["slug"]] = item
    return [Question(id=new_id(), level="any", **item) for item in items.values()]


def select_questions(
    bank: list[Question],
    role: str,
    interview_type: InterviewType,
    duration: int,
    rng: random.Random | None = None,
    exclude: set[str] | None = None,
) -> list[Question]:
    """Pick questions of the right type, role-specific ones first, then general ones.

    Every interview also includes a few personal questions (preferences, how the candidate
    thinks), the first of them asked straight after the introductions. Questions in exclude
    (asked in recent interviews) are used only if there are not enough others.
    """
    rng = rng or random.Random()
    if exclude:
        fresh = [q for q in bank if q.id not in exclude]
        enough = select_questions(fresh, role, interview_type, duration, random.Random(0))
        if len(enough) == QUESTION_COUNTS[duration]:
            bank = fresh
    personal = [q for q in bank if q.qtype == PERSONAL]
    rng.shuffle(personal)
    personal = personal[: PERSONAL_COUNTS[duration]]
    main = _select_main(bank, role, interview_type, QUESTION_COUNTS[duration] - len(personal), rng)
    # One personal question first, the rest spread evenly through the interview.
    chosen = main[:]
    if personal:
        chosen.insert(0, personal[0])
        for i, question in enumerate(personal[1:], start=1):
            chosen.insert(round(i * len(chosen) / len(personal)) + 1, question)
    return chosen


def _select_main(
    bank: list[Question], role: str, interview_type: InterviewType, count: int, rng: random.Random
) -> list[Question]:
    key = role_key(role)

    def pool(qtype: str) -> list[Question]:
        specific = [q for q in bank if q.qtype == qtype and q.role == key and key != GENERAL]
        general = [q for q in bank if q.qtype == qtype and q.role == GENERAL]
        rng.shuffle(specific)
        rng.shuffle(general)
        return specific + general

    if interview_type is InterviewType.MIXED:
        behavioural_count = count // 3
        technical = pool("technical")[: count - behavioural_count]
        behavioural = pool("behavioural")[:behavioural_count]
        # Alternate so behavioural questions are spread through the interview.
        paired = zip_longest(technical, behavioural)
        return [q for pair in paired for q in pair if q is not None]

    return pool(interview_type.value)[:count]
