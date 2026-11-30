from typing import Protocol

from app.domain import Interview, LLMCall, Message, Question, Report


class Repository(Protocol):
    async def upsert_questions(self, questions: list[Question]) -> None:
        """Insert or update questions, matched by slug."""

    async def list_questions(self, roles: list[str]) -> list[Question]: ...

    async def questions_by_slugs(self, slugs: list[str]) -> list[Question]: ...

    async def delete_user_data(self, user_id: str) -> int:
        """Delete the user's interviews (with messages and reports) and their own questions.
        Returns how many interviews were deleted."""

    async def create_interview(self, interview: Interview, question_ids: list[str]) -> None: ...

    async def get_interview(self, interview_id: str, user_id: str) -> Interview | None:
        """Return the interview only if it belongs to user_id."""

    async def list_interviews(self, user_id: str) -> list[Interview]: ...

    async def get_interview_questions(self, interview_id: str) -> list[Question]:
        """Questions in the order they will be asked."""

    async def list_messages(self, interview_id: str) -> list[Message]:
        """Messages in the order they were saved."""

    async def add_message(self, message: Message) -> None: ...

    async def update_interview(self, interview: Interview) -> None:
        """Persist status, state, started_at, ended_at, interviewer and memory."""

    async def commit_turn(self, interview: Interview, message: Message) -> None:
        """Save the interviewer's message and the new interview state atomically."""

    async def log_llm_call(self, call: LLMCall) -> None: ...

    async def list_llm_calls(self, limit: int = 500) -> list[LLMCall]:
        """The most recent model calls, newest first."""

    async def save_report(self, report: Report) -> None: ...

    async def get_report(self, interview_id: str) -> Report | None: ...

    async def report_scores(self, interview_ids: list[str]) -> dict[str, int]:
        """Overall score by interview id, for the interviews that have a report."""
