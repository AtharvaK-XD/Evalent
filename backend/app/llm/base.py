from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Literal, Protocol

from pydantic import BaseModel, Field


@dataclass(frozen=True)
class ReplyRequest:
    system: str
    messages: list[dict]
    purpose: str
    interview_id: str
    user_id: str
    # A plain reply for this turn, used by the fake model in tests and the demo.
    fallback_text: str = ""


@dataclass(frozen=True)
class TextDelta:
    text: str


@dataclass(frozen=True)
class Reset:
    """Discard the text streamed so far; the request is being retried or was declined."""


@dataclass(frozen=True)
class Completed:
    text: str


ReplyEvent = TextDelta | Reset | Completed


class LLMError(Exception):
    def __init__(self, message: str, *, retryable: bool = True) -> None:
        super().__init__(message)
        self.retryable = retryable


@dataclass(frozen=True)
class AnsweredQuestion:
    number: int
    question: str
    rubric_points: list[str]
    answer: str
    skipped: bool


@dataclass(frozen=True)
class ReportRequest:
    system: str
    prompt: str
    interview_id: str
    user_id: str
    # The same material in plain form, for the fake model's scoring.
    answered: list[AnsweredQuestion]
    purpose: str = "report"


class QuestionFeedback(BaseModel):
    number: int = Field(description="The question number, as given in the transcript")
    score: int = Field(description="0 to 10 against the rubric points; 0 for a skipped question")
    covered: list[str] = Field(description="Rubric points the answer covered, in a few words each")
    missed: list[str] = Field(description="Rubric points the answer missed, in a few words each")
    comment: str = Field(
        description="Two or three sentences of specific feedback, addressed to the candidate"
    )
    better_answer: str = Field(description="A short outline of a strong answer, in the candidate's voice")


class ReportDraft(BaseModel):
    summary: str = Field(description="Three or four sentences on how the interview went, addressed as 'you'")
    questions: list[QuestionFeedback]
    strengths: list[str] = Field(description="Up to three specific strengths, with evidence from the answers")
    improvements: list[str] = Field(description="Up to three specific things to work on")
    study_topics: list[str] = Field(description="Up to five topics worth revising before a real interview")


@dataclass(frozen=True)
class AssessRequest:
    """One answer to judge, to decide whether a follow-up question is worth asking."""

    system: str
    prompt: str
    interview_id: str
    user_id: str
    question: str
    rubric_points: list[str]
    answer: str
    purpose: str = "assess"


class AnswerAssessment(BaseModel):
    quality: Literal["strong", "partial", "vague", "off_topic"] = Field(
        description="strong: covers most points concretely; partial: some points; vague: general, no "
        "substance; off_topic: does not answer the question"
    )
    missed: list[str] = Field(description="Rubric points the answer did not cover, a few words each")
    follow_up: str = Field(
        description="If one follow-up question would help the candidate show more, the single thing to "
        "probe, in a few words. Empty if the answer was strong or off topic."
    )
    challenge: str = Field(
        description="Only for a strong answer that takes a position: one claim or choice in it that a "
        "reasonable expert could disagree with, in a few words. Empty otherwise.",
    )


@dataclass(frozen=True)
class DocumentRequest:
    """A file to read as text (a resume PDF)."""

    data: bytes
    media_type: str
    user_id: str
    interview_id: str | None = None
    purpose: str = "resume"


class LLM(Protocol):
    def stream_reply(self, request: ReplyRequest) -> AsyncIterator[ReplyEvent]:
        """Yield TextDelta items and finish with Completed, or raise LLMError."""

    async def write_report(self, request: ReportRequest) -> ReportDraft:
        """Score a finished interview. Raises LLMError."""

    async def assess_answer(self, request: AssessRequest) -> AnswerAssessment:
        """Judge one answer against its rubric. Raises LLMError."""

    async def read_document(self, request: DocumentRequest) -> str:
        """The text of a document (PDF). Raises LLMError."""
