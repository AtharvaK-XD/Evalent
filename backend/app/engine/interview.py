"""Interview state machine. Code decides the next move; the model only phrases it.

Everything here is pure so it can be unit tested. A vague or partial answer can earn one
follow-up question (decided by an answer check before the move), if there is time for it.
"""

from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from enum import StrEnum

from app.domain import InterviewState


class MoveKind(StrEnum):
    WARMUP = "warmup"
    ASK = "ask"
    FOLLOW_UP = "follow_up"
    CLOSE = "close"


MAX_FOLLOW_UPS = 1
# A follow-up is only asked if this much time is left for each question still to come.
SECONDS_PER_QUESTION = 75


@dataclass(frozen=True)
class Move:
    kind: MoveKind
    question_index: int
    reason: str = ""


def start(state: InterviewState, duration_minutes: int, now: datetime) -> tuple[Move, InterviewState]:
    """First turn: the warm-up. Starts the clock."""
    deadline = state.deadline or now + timedelta(minutes=duration_minutes)
    return Move(MoveKind.WARMUP, -1), replace(state, deadline=deadline, question_index=-1)


def advance(
    state: InterviewState, now: datetime, follow_up: str | None = None
) -> tuple[Move, InterviewState]:
    """Decide what follows the candidate's latest answer or skip.

    follow_up names what a vague or partial answer left out; it becomes a follow-up question
    when none has been asked on this question yet and there is time.
    """
    if state.deadline is not None and now >= state.deadline:
        return Move(MoveKind.CLOSE, state.question_index, "time_up"), state
    if follow_up and state.question_index >= 0 and state.follow_ups < MAX_FOLLOW_UPS:
        still_to_ask = state.total_questions - state.question_index - 1
        left = None if state.deadline is None else (state.deadline - now).total_seconds()
        if left is None or left > SECONDS_PER_QUESTION * (still_to_ask + 1):
            return (
                Move(MoveKind.FOLLOW_UP, state.question_index, follow_up),
                replace(state, follow_ups=state.follow_ups + 1),
            )
    next_index = state.question_index + 1
    if next_index >= state.total_questions:
        return Move(MoveKind.CLOSE, state.question_index, "questions_done"), state
    return Move(MoveKind.ASK, next_index), replace(state, question_index=next_index, follow_ups=0)


def remaining_seconds(state: InterviewState, duration_minutes: int, now: datetime) -> int:
    if state.deadline is None:
        return duration_minutes * 60
    return max(0, int((state.deadline - now).total_seconds()))
