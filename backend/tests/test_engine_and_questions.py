import random
from datetime import timedelta

import pytest

from app.domain import InterviewState, InterviewType, utcnow
from app.engine import interview as engine
from app.questions import PERSONAL, PERSONAL_COUNTS, QUESTION_COUNTS, load_seed_questions, select_questions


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


@pytest.mark.parametrize("role", ["AI Engineer", "Frontend", "Data Analyst", "Product Manager"])
@pytest.mark.parametrize("interview_type", list(InterviewType))
@pytest.mark.parametrize("duration", [15, 30, 45])
def test_every_setup_gets_a_full_unique_question_set(role, interview_type, duration):
    chosen = select_questions(load_seed_questions(), role, interview_type, duration, random.Random(1))
    assert len(chosen) == QUESTION_COUNTS[duration]
    assert len({q.slug for q in chosen}) == len(chosen)
    # Personal questions: the first one straight after introductions, never two in a row.
    personal = [i for i, q in enumerate(chosen) if q.qtype == PERSONAL]
    assert len(personal) == PERSONAL_COUNTS[duration] and personal[0] == 0
    assert all(b - a > 1 for a, b in zip(personal, personal[1:], strict=False))
    job = {q.qtype for q in chosen} - {PERSONAL}
    if interview_type is InterviewType.MIXED:
        assert job == {"technical", "behavioural"}
    else:
        assert job == {interview_type.value}


def test_role_questions_come_first_and_other_roles_are_excluded():
    chosen = select_questions(
        load_seed_questions(), "  ai   ENGINEER ", InterviewType.TECHNICAL, 30, random.Random(2)
    )
    assert {q.role for q in chosen if q.qtype != PERSONAL} == {"ai_engineer"}
    custom = select_questions(load_seed_questions(), "Chef", InterviewType.TECHNICAL, 45)
    assert {q.role for q in custom} == {"general"}


def test_seed_slugs_are_unique_and_have_rubrics():
    bank = load_seed_questions()
    assert len({q.slug for q in bank}) == len(bank)
    assert all(len(q.rubric_points) >= 3 for q in bank)
