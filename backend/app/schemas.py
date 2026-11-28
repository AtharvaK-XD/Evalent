from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints

from app.domain import Interview, InterviewType, Level, Message, Report
from app.personas import DEFAULT_INTERVIEWER, InterviewerId
from app.services.interviews import progress, reply_is_pending

MAX_ANSWER_CHARS = 4000
MAX_JOB_DESCRIPTION_CHARS = 8000
MAX_RESUME_CHARS = 12000
MAX_CODE_CHARS = 8000

Role = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80)]
AnswerText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_ANSWER_CHARS)
]
ClientMessageId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{8,64}$")]


class CreateInterviewIn(BaseModel):
    role: Role
    level: Level
    type: InterviewType
    duration: Literal[15, 30, 45]
    job_description: str | None = Field(default=None, max_length=MAX_JOB_DESCRIPTION_CHARS)
    interviewer: InterviewerId = DEFAULT_INTERVIEWER
    resume: str | None = Field(default=None, max_length=MAX_RESUME_CHARS)
    # Up to two more interviewers for a panel.
    panel: list[InterviewerId] = Field(default_factory=list, max_length=4)


class ResumeFileIn(BaseModel):
    filename: str = Field(max_length=200)
    # The file's bytes, base64-encoded (PDF, plain text or Markdown; up to about 5 MB).
    data: str = Field(max_length=7_000_000)


class ResumeTextOut(BaseModel):
    text: str


class InterviewerIn(BaseModel):
    interviewer: InterviewerId


class DeliveryIn(BaseModel):
    """How an answer was spoken, measured in the browser."""

    seconds: float = Field(ge=0, le=3600)
    words: int = Field(ge=0, le=20000)
    fillers: int = Field(ge=0, le=5000)
    filler_words: dict[str, int] = Field(default_factory=dict, max_length=20)
    longest_pause: float = Field(default=0, ge=0, le=3600)


class AnswerIn(BaseModel):
    content: AnswerText
    client_message_id: ClientMessageId
    delivery: DeliveryIn | None = None
    # Code typed into the editor during a coding question.
    code: str | None = Field(default=None, max_length=MAX_CODE_CHARS)


class SkipIn(BaseModel):
    client_message_id: ClientMessageId


class InterviewOut(BaseModel):
    id: str
    role: str
    level: Level
    type: InterviewType
    duration: int
    interviewer: str
    panel: list[str] = []
    has_resume: bool = False
    remembers_you: bool
    score: int | None = None
    status: str
    question_number: int
    total_questions: int
    remaining_seconds: int
    created_at: datetime
    started_at: datetime | None
    ended_at: datetime | None

    @classmethod
    def of(cls, interview: Interview, score: int | None = None) -> "InterviewOut":
        return cls(
            id=interview.id,
            interviewer=interview.interviewer,
            panel=interview.panel,
            has_resume=bool(interview.resume),
            remembers_you=interview.memory is not None,
            score=score,
            role=interview.role,
            level=interview.level,
            type=interview.type,
            duration=interview.duration,
            created_at=interview.created_at,
            started_at=interview.started_at,
            ended_at=interview.ended_at,
            **progress(interview),
        )


class MessageOut(BaseModel):
    id: str
    sender: str
    content: str
    question_index: int
    speaker: str | None = None
    created_at: datetime


class InterviewDetailOut(InterviewOut):
    messages: list[MessageOut]
    pending_reply: bool

    @classmethod
    def with_messages(cls, interview: Interview, messages: list[Message]) -> "InterviewDetailOut":
        return cls(
            **InterviewOut.of(interview).model_dump(),
            messages=[
                MessageOut(
                    id=m.id,
                    sender=m.sender.value,
                    content=m.content,
                    question_index=m.question_index,
                    speaker=m.speaker,
                    created_at=m.created_at,
                )
                for m in messages
            ],
            pending_reply=interview.status == "in_progress" and reply_is_pending(messages),
        )


class QuestionReportOut(BaseModel):
    number: int
    question: str
    score: int
    skipped: bool
    covered: list[str]
    missed: list[str]
    comment: str
    better_answer: str


class ReportOut(BaseModel):
    interview_id: str
    overall_score: int
    verdict: Literal["ready", "close", "not_yet"]
    summary: str
    questions: list[QuestionReportOut]
    strengths: list[str]
    improvements: list[str]
    study_topics: list[str]
    created_at: datetime
    # Pace, fillers and pauses, when the answers were spoken in this browser.
    delivery: dict | None = None

    @classmethod
    def of(cls, report: Report, delivery: dict | None = None) -> "ReportOut":
        return cls(
            interview_id=report.interview_id,
            overall_score=report.overall_score,
            verdict=report.verdict,
            summary=report.summary,
            questions=[QuestionReportOut(**q) for q in report.questions],
            strengths=report.strengths,
            improvements=report.improvements,
            study_topics=report.study_topics,
            created_at=report.created_at,
            delivery=delivery,
        )
