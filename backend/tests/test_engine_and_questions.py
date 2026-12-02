import random
from datetime import timedelta

import pytest

from app.domain import InterviewState, InterviewType, utcnow
from app.engine import interview as engine
from app.questions import (
    CURVEBALL,
    CURVEBALL_TYPES,
    PERSONAL,
    PERSONAL_COUNTS,
    QUESTION_COUNTS,
    load_seed_questions,
    new_stage,
    select_questions,
)


def test_start_sets_the_deadline_and_warmup():
    now = utcnow()
    move, state = engine.start(InterviewState(total_questions=3), 15, now)
    assert move.kind is engine.MoveKind.WARMUP
    assert state.question_index == -1
    assert state.deadline == now + timedelta(minutes=15)


def test_advance_walks_through_questions_then_closes():
    now = utcnow()
    _, state = engine.start(InterviewState(total_questions=2), 15, now)
    for expected in (0, 1):
        move, state = engine.advance(state, now)
        assert (move.kind, move.question_index) == (engine.MoveKind.ASK, expected)
    move, _ = engine.advance(state, now)
    assert (move.kind, move.reason) == (engine.MoveKind.CLOSE, "questions_done")


def test_advance_closes_when_time_is_up():
    now = utcnow()
    _, state = engine.start(InterviewState(total_questions=5), 15, now)
    move, _ = engine.advance(state, now + timedelta(minutes=15))
    assert (move.kind, move.reason) == (engine.MoveKind.CLOSE, "time_up")
    assert engine.remaining_seconds(state, 15, now + timedelta(hours=1)) == 0


def test_state_survives_serialisation():
    _, state = engine.start(InterviewState(total_questions=5), 30, utcnow())
    assert InterviewState.from_dict(state.to_dict()) == state


SPECIAL = {
    InterviewType.INTRO,
    InterviewType.LOOP,
    InterviewType.REVERSE,
    InterviewType.NEGOTIATION,
    InterviewType.GROUP,
}


@pytest.mark.parametrize(
    "role", ["AI Engineer", "Frontend", "Data Analyst", "Product Manager", "Designer", "Fresher"]
)
@pytest.mark.parametrize("interview_type", [t for t in InterviewType if t not in SPECIAL])
@pytest.mark.parametrize("duration", [15, 30, 45])
def test_every_setup_gets_a_full_unique_question_set(role, interview_type, duration):
    chosen = select_questions(load_seed_questions(), role, interview_type, duration, random.Random(1))
    assert len(chosen) == QUESTION_COUNTS[duration]
    assert len({q.slug for q in chosen}) == len(chosen)
    # Personal questions: the first one straight after introductions, never two in a row.
    personal = [i for i, q in enumerate(chosen) if q.qtype == PERSONAL]
    assert len(personal) == PERSONAL_COUNTS[duration] and personal[0] == 0
    assert all(b - a > 1 for a, b in zip(personal, personal[1:], strict=False))
    job = {q.qtype for q in chosen} - {PERSONAL, CURVEBALL}
    if interview_type is InterviewType.MIXED:
        assert job == {"technical", "behavioural"}
    else:
        assert job == {interview_type.value}
    # One curveball in longer general interviews, never first or last.
    curveballs = [i for i, q in enumerate(chosen) if q.qtype == CURVEBALL]
    if duration >= 30 and interview_type in CURVEBALL_TYPES:
        assert len(curveballs) == 1 and 0 < curveballs[0] < len(chosen) - 1
    else:
        assert curveballs == []


@pytest.mark.parametrize("duration", [15, 30, 45])
def test_a_hiring_loop_runs_its_stages_in_order(duration):
    chosen = select_questions(
        load_seed_questions(), "Backend engineer", InterviewType.LOOP, duration, random.Random(3)
    )
    assert len(chosen) == QUESTION_COUNTS[duration] and len({q.slug for q in chosen}) == len(chosen)
    assert chosen[0].qtype == PERSONAL
    order = [PERSONAL, "technical", "system_design", "hr"]
    kinds = [q.qtype for q in chosen if q.qtype != CURVEBALL]
    assert kinds == sorted(kinds, key=order.index)
    assert chosen[-1].qtype == "hr"
    # Every round keeps at least one question, curveball or not.
    assert {"technical", "system_design", "hr"} <= set(kinds)
    assert new_stage(chosen, 0) is None
    starts = [new_stage(chosen, i) for i in range(len(chosen))]
    assert [s for s in starts if s] == ["technical", "system design", "HR"]


def test_the_intro_drill_is_three_tries_in_order():
    chosen = select_questions(load_seed_questions(), "Frontend", InterviewType.INTRO, 15)
    assert [q.slug for q in chosen] == ["intro-drill-1", "intro-drill-2", "intro-drill-3"]


def test_a_ranker_puts_the_closest_questions_first():
    bank = load_seed_questions()
    picked = select_questions(
        bank,
        "AI Engineer",
        InterviewType.TECHNICAL,
        15,
        ranker=lambda pool: sorted(pool, key=lambda q: q.slug),
    )
    job = [q for q in picked if q.qtype == "technical"]
    expected = sorted(
        (q for q in bank if q.qtype == "technical" and q.role == "ai_engineer"), key=lambda q: q.slug
    )
    assert [q.slug for q in job] == [q.slug for q in expected[: len(job)]]


def test_push_back_happens_once_and_only_with_time():
    now = utcnow()
    _, state = engine.start(InterviewState(total_questions=4), 30, now)
    _, state = engine.advance(state, now)
    move, state = engine.advance(state, now, challenge="caching everything")
    assert move.kind is engine.MoveKind.CHALLENGE and state.challenges == 1
    _, state = engine.advance(state, now)
    move, _ = engine.advance(state, now, challenge="another claim")
    assert move.kind is engine.MoveKind.ASK
    # Too little time left: straight on to the next question.
    _, late = engine.start(InterviewState(total_questions=4), 15, now)
    _, late = engine.advance(late, now)
    move, _ = engine.advance(late, now + timedelta(minutes=14), challenge="x")
    assert move.kind is engine.MoveKind.ASK


def test_role_questions_come_first_and_other_roles_are_excluded():
    chosen = select_questions(
        load_seed_questions(), "  ai   ENGINEER ", InterviewType.TECHNICAL, 30, random.Random(2)
    )
    assert {q.role for q in chosen if q.qtype not in (PERSONAL, CURVEBALL)} == {"ai_engineer"}
    custom = select_questions(load_seed_questions(), "Chef", InterviewType.TECHNICAL, 45)
    assert {q.role for q in custom} == {"general"}


def test_seed_slugs_are_unique_and_have_rubrics():
    bank = load_seed_questions()
    assert len({q.slug for q in bank}) == len(bank)
    assert all(len(q.rubric_points) >= 3 for q in bank)
