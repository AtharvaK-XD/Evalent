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
    # Read broken code and say how to fix it.
    DEBUGGING = "debugging"
    # Write queries against a small sample database.
    SQL = "sql"
    # Questions about a project the candidate pastes in (README, notes or code).
    PROJECT = "project"
    # People, motivation and salary: the HR round.
    HR = "hr"
    # "Tell me about yourself", practised until it flows.
    INTRO = "intro"
    # A whole hiring loop: screening, technical, system design and HR, back to back.
    LOOP = "loop"
    # A business problem reasoned through out loud ("sales dropped 20%, what do you check?").
    CASE = "case"
    # Questions about a take-home assignment the candidate submitted.
    TAKEHOME = "takehome"
    # The candidate asks the questions; the interviewer answers as the hiring manager.
    REVERSE = "reverse"
    # Rounds of salary negotiation with a recruiter who pushes back.
    NEGOTIATION = "negotiation"
    # A group discussion: the interviewers argue a topic and the candidate joins in.
    GROUP = "group"


# The editor opens for these kinds of question.
EDITOR_QTYPES = frozenset({"coding", "debugging", "sql"})


class Style(StrEnum):
    STANDARD = "standard"
    FRIENDLY = "friendly"
    STRICT = "strict"
    RAPID = "rapid"
    # Sharper follow-ups, more push-back, sooner cut-ins, and panelists who disagree.
    PRESSURE = "pressure"


# How the company the candidate is preparing for tends to interview.
class CompanyStyle(StrEnum):
    ANY = "any"
    PRODUCT = "product"
    SERVICE = "service"
    STARTUP = "startup"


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
    # Times the interviewer has pushed back on a strong answer, in the whole interview.
    challenges: int = 0
    # One entry per hint given: the question index it was given on.
    hints: tuple[int, ...] = ()

    def to_dict(self) -> dict:
        return {
            "total_questions": self.total_questions,
            "question_index": self.question_index,
            "deadline": self.deadline.isoformat() if self.deadline else None,
            "follow_ups": self.follow_ups,
            "challenges": self.challenges,
            "hints": list(self.hints),
        }

    @classmethod
    def from_dict(cls, data: dict) -> "InterviewState":
        deadline = data.get("deadline")
        return cls(
            total_questions=data["total_questions"],
            question_index=data["question_index"],
            deadline=datetime.fromisoformat(deadline) if deadline else None,
            follow_ups=data.get("follow_ups", 0),
            challenges=data.get("challenges", 0),
            hints=tuple(data.get("hints") or ()),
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
    # Shown in the editor, never spoken: broken code to debug, or the tables for a SQL question.
    code: str | None = None
    # Set for questions a candidate wrote themselves; only they are ever asked them.
    owner_id: str | None = None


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
    # Smaller choices: "style" (Style), "company" (CompanyStyle), "project" (text of a project for a
    # deep dive, or of a take-home submission).
    options: dict = field(default_factory=dict)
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


@dataclass
class Story:
    """One of the candidate's prepared stories (a conflict, a failure, leading something)."""

    user_id: str
    title: str
    text: str
    # Themes found in it: conflict, failure, leadership, teamwork...
    tags: list[str] = field(default_factory=list)
    created_at: datetime = field(default_factory=utcnow)
    id: str = field(default_factory=new_id)


@dataclass
class ScoreFlag:
    """The candidate thinks the score for one question was unfair."""

    user_id: str
    interview_id: str
    question_number: int
    score: int
    note: str = ""
    created_at: datetime = field(default_factory=utcnow)
    id: str = field(default_factory=new_id)
