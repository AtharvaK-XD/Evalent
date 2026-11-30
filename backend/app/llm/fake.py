"""A scripted model for tests and the local demo. No network, no cost."""

import asyncio
import re
from collections.abc import AsyncIterator

from app.llm.base import (
    AnswerAssessment,
    AnsweredQuestion,
    AssessRequest,
    Completed,
    DocumentRequest,
    LLMError,
    QuestionFeedback,
    ReplyEvent,
    ReplyRequest,
    ReportDraft,
    ReportRequest,
    TextDelta,
)

_WORD = re.compile(r"[a-z][a-z'-]{3,}")
_COMMON = {"what", "when", "with", "that", "this", "your", "from", "they", "have", "about", "would", "into"}


def _words(text: str) -> set[str]:
    return {w for w in _WORD.findall(text.lower()) if w not in _COMMON}


def _score(item: AnsweredQuestion) -> QuestionFeedback:
    """A rough stand-in for real scoring: rubric words the answer uses, and how much it says."""
    if item.skipped or not item.answer.strip():
        return QuestionFeedback(
            number=item.number,
            score=0,
            covered=[],
            missed=item.rubric_points,
            comment="You skipped this one. In a real interview, think out loud for a moment instead.",
            better_answer="Start with what you know, say what you would check, then reason it through.",
        )
    said = _words(item.answer)
    covered = [p for p in item.rubric_points if len(_words(p) & said) >= max(1, len(_words(p)) // 4)]
    missed = [p for p in item.rubric_points if p not in covered]
    coverage = len(covered) / max(1, len(item.rubric_points))
    length = min(1.0, len(item.answer.split()) / 120)
    score = max(1, min(10, round(1 + 6 * coverage + 3 * length)))
    if score >= 7:
        comment = "A solid answer that touched most of what this question is looking for."
    elif score >= 4:
        comment = "A reasonable start, but parts of the answer stayed general. Give a concrete example."
    else:
        comment = (
            "This answer was short and missed most of what the question tests. Slow down and structure it."
        )
    if missed:
        comment += f" You didn't mention: {missed[0].rstrip('.').lower()}."
    return QuestionFeedback(
        number=item.number,
        score=score,
        covered=covered,
        missed=missed,
        comment=comment,
        better_answer="I would cover " + "; ".join(p.rstrip(".").lower() for p in item.rubric_points) + ".",
    )


class FakeLLM:
    def __init__(self, delay: float = 0.0, failures: int = 0, follow_ups: bool = False) -> None:
        self.delay = delay
        self.failures = failures
        # Off by default so scripted tests keep one turn per question; the demo turns it on.
        self.follow_ups = follow_ups
        self.requests: list[ReplyRequest] = []
        self.report_requests: list[ReportRequest] = []
        self.assess_requests: list[AssessRequest] = []

    async def assess_answer(self, request: AssessRequest) -> AnswerAssessment:
        """Rubric words and length again: short answers are vague, thin coverage is partial."""
        self.assess_requests.append(request)
        said = _words(request.answer)
        covered = [p for p in request.rubric_points if len(_words(p) & said) >= max(1, len(_words(p)) // 4)]
        missed = [p for p in request.rubric_points if p not in covered]
        words = len(request.answer.split())
        quality = (
            "vague"
            if words < 25
            else "partial"
            if len(covered) * 2 < len(request.rubric_points)
            else "strong"
        )
        follow_up = missed[0] if self.follow_ups and quality != "strong" and missed else ""
        challenge = covered[0] if self.follow_ups and quality == "strong" and covered else ""
        return AnswerAssessment(quality=quality, missed=missed, follow_up=follow_up, challenge=challenge)

    async def read_document(self, request: DocumentRequest) -> str:
        raise LLMError("Reading PDF files needs the Claude key. Paste the text instead.", retryable=False)

    async def stream_reply(self, request: ReplyRequest) -> AsyncIterator[ReplyEvent]:
        self.requests.append(request)
        if self.failures > 0:
            self.failures -= 1
            raise LLMError("fake failure")
        text = request.fallback_text or "Thank you."
        for index, word in enumerate(text.split(" ")):
            if self.delay:
                await asyncio.sleep(self.delay)
            yield TextDelta(word if index == 0 else f" {word}")
        yield Completed(text)

    async def write_report(self, request: ReportRequest) -> ReportDraft:
        self.report_requests.append(request)
        if self.failures > 0:
            self.failures -= 1
            raise LLMError("fake failure")
        scored = [_score(item) for item in request.answered]
        best = sorted((q for q in scored if q.score >= 6), key=lambda q: -q.score)
        worst = sorted((q for q in scored if q.score < 6), key=lambda q: q.score)
        by_number = {item.number: item for item in request.answered}
        strengths = [
            f"Question {q.number}: you covered {', '.join(q.covered[:2]).lower()}." for q in best if q.covered
        ]
        improvements = [f"Question {q.number}: {q.comment.split('. ')[0].rstrip('.')}." for q in worst]
        topics = [p.rstrip(".") for q in worst for p in q.missed[:1]]
        answered = [q for q in scored if not by_number[q.number].skipped]
        summary = (
            f"You answered {len(answered)} of {len(scored)} questions. "
            + (
                "Your stronger answers were specific and structured. "
                if best
                else "Most answers stayed short or general. "
            )
            + "This report was written by the demo scorer, which only checks rubric words and length; "
            "add a Claude key for real feedback."
        )
        return ReportDraft(
            summary=summary,
            questions=scored,
            strengths=strengths[:3] or ["You stayed with the interview to the end."],
            improvements=improvements[:3] or ["Keep answers concrete: one real example per question."],
            study_topics=topics[:5],
        )
