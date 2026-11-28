"""Plain data objects shared by the engine, repositories and API."""

from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum
from uuid import uuid4


def new_id() -> str:
    return str(uuid4())


def utcnow() -> datetime:
    return datetime.now(UTC)


class Level(StrEnum):
    INTERN = "intern"
    JUNIOR = "junior"
    MID = "mid"
    SENIOR = "senior"


class InterviewType(StrEnum):
    TECHNICAL = "technical"
    BEHAVIOURAL = "behavioural"
    MIXED = "mixed"
    SYSTEM_DESIGN = "system_design"
    CODING = "coding"


class Status(StrEnum):
    CREATED = "created"
    IN_PROGRESS = "in_progress"
    COMPLETED = "completed"


class Sender(StrEnum):
    INTERVIEWER = "interviewer"
    CANDIDATE = "candidate"


@dataclass(frozen=True)
class InterviewState:
    """What the engine needs to decide the next move.

    question_index -1 is the warm-up. deadline is set when the interview starts.
    """

    total_questions: int
    question_index: int = -1
    deadline: datetime | None = None
    # Follow-up questions already asked about the current question.
    follow_ups: int = 0

    def to_dict(self) -> dict:
        return {
            "total_questions": self.total_questions,
            "question_index": self.question_index,
            "deadline": self.deadline.isoformat() if self.deadline else None,
            "follow_ups": self.follow_ups,
        }

    @classmethod
    def from_dict(cls, data: dict) -> "InterviewState":
        deadline = data.get("deadline")
        return cls(
            total_questions=data["total_questions"],
            question_index=data["question_index"],
            deadline=datetime.fromisoformat(deadline) if deadline else None,
            follow_ups=data.get("follow_ups", 0),
        )


@dataclass(frozen=True)
class Question:
    id: str
    slug: str
    role: str
    level: str
    topic: str
    qtype: str
    difficulty: str
    text: str
    rubric_points: list[str]


@dataclass
class Interview:
    user_id: str
    role: str
    level: Level
    type: InterviewType
    duration: int
    state: InterviewState
    job_description: str | None = None
    # Which of the five interviewers (app/personas.py) runs it.
    interviewer: str = "daniel"
    # What the interviewer remembers from an earlier interview with this candidate, if any.
    memory: str | None = None
    # The candidate's resume as plain text, if they gave one.
    resume: str | None = None
    # Other interviewers joining as a panel (the lead is `interviewer`).
    panel: list[str] = field(default_factory=list)
    status: Status = Status.CREATED
    started_at: datetime | None = None
    ended_at: datetime | None = None
    created_at: datetime = field(default_factory=utcnow)
    id: str = field(default_factory=new_id)


@dataclass
class Message:
    interview_id: str
    sender: Sender
    content: str
    question_index: int
    answer_label: str | None = None
    # Instruction the interviewer was given for this turn. Replayed to the model so
    # the conversation prefix stays identical between requests (prompt caching).
    directive: str | None = None
    client_message_id: str | None = None
    # How the answer was spoken (measured in the browser): seconds, words, fillers, pauses.
    delivery: dict | None = None
    # Which interviewer said it (matters in panel interviews).
    speaker: str | None = None
    created_at: datetime = field(default_factory=utcnow)
    id: str = field(default_factory=new_id)


@dataclass
class LLMCall:
    purpose: str
    model: str
    status: str
    latency_ms: int
    interview_id: str | None = None
    user_id: str | None = None
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_input_tokens: int = 0
    cache_creation_input_tokens: int = 0
    ttft_ms: int | None = None
    cost_usd: float | None = None
    created_at: datetime = field(default_factory=utcnow)


@dataclass
class Report:
    """Feedback written once an interview is over.

    questions holds one entry per question that was reached: number, question, score (0-10),
    skipped, covered, missed, comment and better_answer.
    """

    interview_id: str
    overall_score: int
    verdict: str  # "ready", "close" or "not_yet"
    summary: str
    questions: list[dict]
    strengths: list[str]
    improvements: list[str]
    study_topics: list[str]
    created_at: datetime = field(default_factory=utcnow)
