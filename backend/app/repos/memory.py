"""In-memory repository for tests and the local demo. Nothing survives a restart."""

import copy
from dataclasses import replace

from app.domain import Interview, LLMCall, Message, Question, Report


class MemoryRepository:
    def __init__(self) -> None:
        self.questions: dict[str, Question] = {}  # by slug
        self.interviews: dict[str, Interview] = {}
        self.interview_questions: dict[str, list[str]] = {}
        self.messages: dict[str, list[Message]] = {}
        self.llm_calls: list[LLMCall] = []
        self.reports: dict[str, Report] = {}

    async def upsert_questions(self, questions: list[Question]) -> None:
        for question in questions:
            existing = self.questions.get(question.slug)
            self.questions[question.slug] = replace(question, id=existing.id) if existing else question

    async def list_questions(self, roles: list[str]) -> list[Question]:
        return sorted((q for q in self.questions.values() if q.role in roles), key=lambda q: q.slug)

    async def questions_by_slugs(self, slugs: list[str]) -> list[Question]:
        return [self.questions[s] for s in slugs if s in self.questions]

    async def delete_user_data(self, user_id: str) -> int:
        mine = [i for i, interview in self.interviews.items() if interview.user_id == user_id]
        for interview_id in mine:
            for table in (self.interviews, self.interview_questions, self.messages, self.reports):
                table.pop(interview_id, None)
        self.questions = {s: q for s, q in self.questions.items() if q.owner_id != user_id}
        return len(mine)

    async def create_interview(self, interview: Interview, question_ids: list[str]) -> None:
        self.interviews[interview.id] = copy.deepcopy(interview)
        self.interview_questions[interview.id] = list(question_ids)
        self.messages[interview.id] = []

    async def get_interview(self, interview_id: str, user_id: str) -> Interview | None:
        interview = self.interviews.get(interview_id)
        if interview is None or interview.user_id != user_id:
            return None
        return copy.deepcopy(interview)

    async def list_interviews(self, user_id: str) -> list[Interview]:
        mine = [copy.deepcopy(i) for i in self.interviews.values() if i.user_id == user_id]
        return sorted(mine, key=lambda i: i.created_at, reverse=True)

    async def get_interview_questions(self, interview_id: str) -> list[Question]:
        by_id = {q.id: q for q in self.questions.values()}
        return [by_id[question_id] for question_id in self.interview_questions.get(interview_id, [])]

    async def list_messages(self, interview_id: str) -> list[Message]:
        return copy.deepcopy(self.messages.get(interview_id, []))

    async def add_message(self, message: Message) -> None:
        saved = self.messages[message.interview_id]
        if message.client_message_id and any(m.client_message_id == message.client_message_id for m in saved):
            raise ValueError("duplicate client_message_id")
        saved.append(copy.deepcopy(message))

    async def update_interview(self, interview: Interview) -> None:
        self.interviews[interview.id] = copy.deepcopy(interview)

    async def commit_turn(self, interview: Interview, message: Message) -> None:
        await self.add_message(message)
        await self.update_interview(interview)

    async def log_llm_call(self, call: LLMCall) -> None:
        self.llm_calls.append(call)

    async def list_llm_calls(self, limit: int = 500) -> list[LLMCall]:
        return list(reversed(self.llm_calls[-limit:]))

    async def save_report(self, report: Report) -> None:
        self.reports[report.interview_id] = copy.deepcopy(report)

    async def get_report(self, interview_id: str) -> Report | None:
        report = self.reports.get(interview_id)
        return copy.deepcopy(report) if report else None

    async def report_scores(self, interview_ids: list[str]) -> dict[str, int]:
        return {i: self.reports[i].overall_score for i in interview_ids if i in self.reports}
