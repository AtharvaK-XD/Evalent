from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints

from app.domain import CompanyStyle, Interview, InterviewType, Level, Message, Report, Style
from app.personas import DEFAULT_INTERVIEWER, InterviewerId
from app.services.interviews import progress, reply_is_pending

MAX_ANSWER_CHARS = 4000
MAX_JOB_DESCRIPTION_CHARS = 8000
MAX_RESUME_CHARS = 12000
MAX_CODE_CHARS = 8000
MAX_PROJECT_CHARS = 20000

QuestionText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=8, max_length=300)]
Slug = Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{2,80}$")]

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
    style: Style = Style.STANDARD
    # The kind of company the candidate is preparing for, which shapes what the interviewer stresses.
    company: CompanyStyle = CompanyStyle.ANY
    # Notes, README or code of a project (a project deep dive), or a take-home submission.
    project: str | None = Field(default=None, max_length=MAX_PROJECT_CHARS)
    # The candidate's own questions, asked instead of the bank's.
    custom_questions: list[QuestionText] = Field(default_factory=list, max_length=10)
    # Questions picked from the library, asked instead of the usual selection.
    question_slugs: list[Slug] = Field(default_factory=list, max_length=10)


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
    # Seconds of "thinking time" the candidate asked for before answering.
    thinking: float = Field(default=0, ge=0, le=600)
    # True when the interviewer cut in because the answer ran long.
    cut_in: bool = False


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
    style: str = "standard"
    company: str = "any"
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
            style=interview.options.get("style", "standard"),
            company=interview.options.get("company", "any"),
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
    # The question being asked now: its kind, and code for the editor.
    current_question: dict | None = None

    @classmethod
    def with_messages(
        cls, interview: Interview, messages: list[Message], current_question: dict | None = None
    ) -> "InterviewDetailOut":
        return cls(
            **InterviewOut.of(interview).model_dump(),
            current_question=current_question,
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
    slug: str | None = None
    topic: str | None = None
    qtype: str | None = None
    hints: int = 0
    thinking_seconds: int = 0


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
    type: str | None = None
    # For a hiring loop: "hire" or "no_hire".
    decision: str | None = None
    # What the job description asks for that the resume does or does not show.
    gaps: list[dict] | None = None
    # What the model calls for this interview cost (None in the demo, which calls no model).
    cost_usd: float | None = None
    model_calls: int = 0
    # Questions the candidate marked as unfairly scored.
    flagged: list[int] = []

    @classmethod
    def of(
        cls,
        report: Report,
        delivery: dict | None = None,
        interview: Interview | None = None,
        gaps: list[dict] | None = None,
        cost: dict | None = None,
        flagged: list[int] | None = None,
    ) -> "ReportOut":
        loop = interview is not None and interview.type is InterviewType.LOOP
        return cls(
            cost_usd=(cost or {}).get("cost_usd"),
            model_calls=(cost or {}).get("model_calls", 0),
            flagged=flagged or [],
            type=interview.type.value if interview else None,
            decision=("hire" if report.overall_score >= 65 else "no_hire") if loop else None,
            gaps=gaps,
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


class HintOut(BaseModel):
    hint: str
    hints_left: int


class SqlIn(BaseModel):
    query: str = Field(max_length=4000)


class GapsIn(BaseModel):
    resume: str = Field(min_length=1, max_length=MAX_RESUME_CHARS)
    job_description: str = Field(min_length=1, max_length=MAX_JOB_DESCRIPTION_CHARS)


class ProjectFetchIn(BaseModel):
    url: str = Field(max_length=300)


class StoryIn(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    text: str = Field(min_length=1, max_length=4000)


class FlagIn(BaseModel):
    question_number: int = Field(ge=1, le=50)
    note: str = Field(default="", max_length=500)
