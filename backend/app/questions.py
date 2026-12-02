"""The question bank (data/questions/*.json) and how an interview's questions are chosen.

When the candidate gives a resume or job description, app/retrieval.py ranks the bank by how
close each question is to them, and select_questions takes that order instead of a shuffle.
"""

import json
import random
from collections.abc import Callable
from itertools import zip_longest
from pathlib import Path

from app.config import BACKEND_ROOT
from app.domain import InterviewType, Question, new_id

QUESTIONS_DIR = BACKEND_ROOT / "data" / "questions"
GENERAL = "general"
PERSONAL = "personal"
CURVEBALL = "curveball"
INTRO = "intro"
QUESTION_COUNTS = {15: 5, 30: 7, 45: 10}
# Questions about preferences and the person, not the job, asked in every interview.
PERSONAL_COUNTS = {15: 2, 30: 2, 45: 3}
# The intro drill: three tries at the same story, each a little tighter.
INTRO_COUNTS = {15: 3, 30: 3, 45: 3}
# Rounds that run through fixed steps in order: the slug prefix of their steps, and how many.
DRILLS: dict[InterviewType, tuple[str, dict[int, int]]] = {
    InterviewType.INTRO: ("intro-drill", INTRO_COUNTS),
    # The candidate asks; each step is the interviewer inviting the next question.
    InterviewType.REVERSE: ("reverse-", {15: 3, 30: 4, 45: 5}),
    # Rounds with a recruiter: the offer, push-back, other terms, a deadline.
    InterviewType.NEGOTIATION: ("negotiation-", {15: 3, 30: 4, 45: 4}),
}
# A group discussion takes a few topics, each argued for several minutes.
GROUP_COUNTS = {15: 2, 30: 3, 45: 4}
# A hiring loop: the stages in order, and how many questions each gets. The greeting already asks
# the candidate to introduce themselves, so screening goes on with personal questions.
LOOP_PLAN: dict[int, list[tuple[str, int]]] = {
    15: [(PERSONAL, 1), ("technical", 2), ("system_design", 1), ("hr", 1)],
    30: [(PERSONAL, 1), ("technical", 3), ("system_design", 1), ("hr", 2)],
    45: [(PERSONAL, 2), ("technical", 4), ("system_design", 2), ("hr", 2)],
}
# What a loop calls each stage, for the interviewer to announce.
STAGE_NAMES = {
    INTRO: "screening",
    PERSONAL: "screening",
    "technical": "technical",
    "system_design": "system design",
    "hr": "HR",
    "behavioural": "behavioural",
}
# Interviews that get one curveball question (30 minutes or longer).
CURVEBALL_TYPES = {
    InterviewType.TECHNICAL,
    InterviewType.BEHAVIOURAL,
    InterviewType.MIXED,
    InterviewType.SYSTEM_DESIGN,
    InterviewType.LOOP,
}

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
    "designer": "designer",
    "product designer": "designer",
    "ux designer": "designer",
    "ui designer": "designer",
    "ui/ux designer": "designer",
    "campus placement": "graduate",
    "campus": "graduate",
    "fresher": "graduate",
    "graduate": "graduate",
    "graduate engineer": "graduate",
    "software engineer intern": "graduate",
}

Ranker = Callable[[list[Question]], list[Question]]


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
    ranker: Ranker | None = None,
) -> list[Question]:
    """Pick questions of the right type, role-specific ones first, then general ones.

    Every interview also includes a few personal questions (preferences, how the candidate
    thinks), the first of them asked straight after the introductions. Questions in exclude
    (asked in recent interviews) are used only if there are not enough others. ranker, when
    given, orders each pool best first in place of a shuffle.
    """
    rng = rng or random.Random()
    if exclude:
        fresh = [q for q in bank if q.id not in exclude]
        enough = select_questions(fresh, role, interview_type, duration, random.Random(0))
        if len(enough) == _expected_count(interview_type, duration):
            bank = fresh
    if interview_type in DRILLS:
        prefix, counts = DRILLS[interview_type]
        steps = sorted((q for q in bank if q.slug.startswith(prefix)), key=lambda q: q.slug)
        return steps[: counts[duration]]
    pools = _Pools(bank, role, rng, ranker)
    if interview_type is InterviewType.GROUP:
        return pools.take("group", GROUP_COUNTS[duration], ranked=False)
    if interview_type is InterviewType.LOOP:
        chosen = [q for qtype, count in LOOP_PLAN[duration] for q in pools.take(qtype, count)]
    else:
        personal = pools.take(PERSONAL, PERSONAL_COUNTS[duration], ranked=False)
        main = _select_main(pools, interview_type, QUESTION_COUNTS[duration] - len(personal))
        # One personal question first, the rest spread evenly through the interview.
        chosen = main[:]
        if personal:
            chosen.insert(0, personal[0])
            for i, question in enumerate(personal[1:], start=1):
                chosen.insert(round(i * len(chosen) / len(personal)) + 1, question)
    if interview_type in CURVEBALL_TYPES and duration >= 30:
        _add_curveball(chosen, pools)
    return chosen


def _expected_count(interview_type: InterviewType, duration: int) -> int:
    if interview_type in DRILLS:
        return DRILLS[interview_type][1][duration]
    if interview_type is InterviewType.GROUP:
        return GROUP_COUNTS[duration]
    return QUESTION_COUNTS[duration]


class _Pools:
    """Questions by type, role-specific first, each handed out at most once."""

    def __init__(self, bank: list[Question], role: str, rng: random.Random, ranker: Ranker | None) -> None:
        self.bank, self.key, self.rng, self.ranker = bank, role_key(role), rng, ranker
        self.used: set[str] = set()

    def take(self, qtype: str, count: int, ranked: bool = True) -> list[Question]:
        def order(questions: list[Question]) -> list[Question]:
            if ranked and self.ranker is not None:
                return self.ranker(questions)
            self.rng.shuffle(questions)
            return questions

        if qtype == INTRO:
            # The loop opens with the plain "tell me about yourself", never a drill variant.
            candidates = [q for q in self.bank if q.qtype == INTRO and not q.slug.startswith("intro-drill")]
            self.rng.shuffle(candidates)
        else:
            specific = [
                q for q in self.bank if q.qtype == qtype and q.role == self.key and self.key != GENERAL
            ]
            general = [q for q in self.bank if q.qtype == qtype and q.role == GENERAL]
            candidates = order(specific) + order(general)
        picked = [q for q in candidates if q.slug not in self.used][:count]
        self.used.update(q.slug for q in picked)
        return picked


def _select_main(pools: _Pools, interview_type: InterviewType, count: int) -> list[Question]:
    if interview_type is InterviewType.MIXED:
        behavioural_count = count // 3
        technical = pools.take("technical", count - behavioural_count)
        behavioural = pools.take("behavioural", behavioural_count)
        # Alternate so behavioural questions are spread through the interview.
        paired = zip_longest(technical, behavioural)
        return [q for pair in paired for q in pair if q is not None]
    return pools.take(interview_type.value, count)


def _add_curveball(chosen: list[Question], pools: _Pools) -> None:
    """Swap one job question past the middle for a curveball, keeping the count the same.

    Only a kind of question the interview has more of is swapped, so no round loses its only one.
    """
    curveball = pools.take(CURVEBALL, 1, ranked=False)
    if not curveball or len(chosen) < 4:
        return
    kinds = [q.qtype for q in chosen]
    middle = round(len(chosen) * 0.6)
    order = list(range(middle, len(chosen) - 1)) + list(range(middle - 1, 0, -1))
    spot = next(
        (i for i in order if chosen[i].qtype not in (PERSONAL, INTRO) and kinds.count(chosen[i].qtype) >= 2),
        None,
    )
    if spot is not None:
        chosen[spot] = curveball[0]


def new_stage(questions: list[Question], index: int) -> str | None:
    """In a hiring loop: the round that question index starts, if it starts one.

    The first question carries on from the greeting, and a curveball is not a round of its own.
    """
    if index <= 0 or index >= len(questions) or questions[index].qtype == CURVEBALL:
        return None
    before = next((q for q in reversed(questions[:index]) if q.qtype != CURVEBALL), None)
    if before is None or stage_of(before) == stage_of(questions[index]):
        return None
    return stage_of(questions[index])


def stage_of(question: Question) -> str:
    """The loop stage a question belongs to, in words."""
    return STAGE_NAMES.get(question.qtype, question.qtype.replace("_", " "))
