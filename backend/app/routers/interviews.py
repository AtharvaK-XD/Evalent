import json
import logging
from collections.abc import AsyncIterator
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from app.auth import CurrentUser, get_current_user
from app.domain import CompanyStyle, ScoreFlag
from app.schemas import (
    AnswerIn,
    CreateInterviewIn,
    FlagIn,
    HintOut,
    InterviewDetailOut,
    InterviewerIn,
    InterviewOut,
    ReportOut,
    SkipIn,
)
from app.services.interviews import (
    SKIP_TEXT,
    SKIPPED_LABEL,
    Action,
    Answer,
    Event,
    InterviewService,
    Retry,
    Start,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/interviews", tags=["interviews"])


def get_service(request: Request) -> InterviewService:
    return request.app.state.service


def _sse(event: Event) -> str:
    name, data = event
    return f"event: {name}\ndata: {json.dumps(data)}\n\n"


class _EventStream(StreamingResponse):
    """Closes the turn generator as soon as the response ends, even if the browser left."""

    def __init__(self, first: Event, events: AsyncIterator[Event]) -> None:
        async def body() -> AsyncIterator[str]:
            try:
                yield _sse(first)
                async for event in events:
                    yield _sse(event)
            except Exception:
                logger.exception("Interview stream failed")
                yield _sse(
                    ("error", {"message": "Something went wrong. Your answer is saved.", "retryable": True})
                )

        super().__init__(
            body(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )
        self.events = events

    async def __call__(self, scope, receive, send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            await self.body_iterator.aclose()
            await self.events.aclose()


async def _stream(
    service: InterviewService, interview_id: UUID, user: CurrentUser, action: Action
) -> StreamingResponse:
    events = service.turn(str(interview_id), user.id, action)
    # Pulling the first event here lets "not found" and "conflict" become normal HTTP errors.
    first = await anext(events)
    return _EventStream(first, events)


@router.post("", status_code=201)
async def create_interview(
    body: CreateInterviewIn,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> InterviewOut:
    interview = await service.create(
        user.id,
        body.role,
        body.level,
        body.type,
        body.duration,
        (body.job_description or "").strip() or None,
        body.interviewer,
        (body.resume or "").strip() or None,
        list(body.panel),
        options={
            "style": body.style.value,
            "company": None if body.company is CompanyStyle.ANY else body.company.value,
            "project": (body.project or "").strip() or None,
        },
        custom_questions=list(body.custom_questions),
        question_slugs=list(body.question_slugs),
    )
    return InterviewOut.of(interview)


@router.get("")
async def list_interviews(
    user: CurrentUser = Depends(get_current_user), service: InterviewService = Depends(get_service)
) -> list[InterviewOut]:
    interviews = await service.history(user.id)
    scores = await service.scores(interviews)
    return [InterviewOut.of(i, scores.get(i.id)) for i in interviews]


@router.get("/{interview_id}")
async def get_interview(
    interview_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> InterviewDetailOut:
    interview, messages = await service.detail(str(interview_id), user.id)
    current = await service.current_question(interview)
    return InterviewDetailOut.with_messages(interview, messages, current)


@router.post("/{interview_id}/start")
async def start_interview(
    interview_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> StreamingResponse:
    return await _stream(service, interview_id, user, Start())


@router.post("/{interview_id}/answer")
async def answer(
    interview_id: UUID,
    body: AnswerIn,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> StreamingResponse:
    delivery = body.delivery.model_dump() if body.delivery else None
    if body.code and body.code.strip():
        delivery = {**(delivery or {}), "code": body.code}
    action = Answer(body.content, body.client_message_id, delivery=delivery)
    return await _stream(service, interview_id, user, action)


@router.post("/{interview_id}/skip")
async def skip(
    interview_id: UUID,
    body: SkipIn,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> StreamingResponse:
    action = Answer(SKIP_TEXT, body.client_message_id, SKIPPED_LABEL)
    return await _stream(service, interview_id, user, action)


@router.post("/{interview_id}/retry")
async def retry(
    interview_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> StreamingResponse:
    return await _stream(service, interview_id, user, Retry())


@router.post("/{interview_id}/end")
async def end_interview(
    interview_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> InterviewOut:
    return InterviewOut.of(await service.end(str(interview_id), user.id))


@router.post("/{interview_id}/interviewer")
async def change_interviewer(
    interview_id: UUID,
    body: InterviewerIn,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> InterviewOut:
    return InterviewOut.of(await service.set_interviewer(str(interview_id), user.id, body.interviewer))


@router.get("/{interview_id}/report")
async def get_report(
    interview_id: UUID,
    request: Request,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> ReportOut:
    """Written the first time it is asked for (this can take a little while), then kept."""
    report = await service.report(str(interview_id), user.id)
    interview = await service.get(str(interview_id), user.id)
    gaps = None
    if interview.resume and interview.job_description:
        gaps = await request.app.state.practice.gaps(interview.resume, interview.job_description)
    delivery = await service.delivery(str(interview_id), user.id)
    cost = await service.cost(str(interview_id), user.id)
    flags = await service.repo.list_flags(interview_id=str(interview_id))
    return ReportOut.of(report, delivery, interview, gaps, cost, sorted({f.question_number for f in flags}))


@router.post("/{interview_id}/flags", status_code=201)
async def flag_score(
    interview_id: UUID,
    body: FlagIn,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> dict:
    """Mark one question's score as unfair. The answer can then join the scoring accuracy test."""
    report = await service.report(str(interview_id), user.id)
    entry = next((q for q in report.questions if q["number"] == body.question_number), None)
    if entry is None:
        raise HTTPException(404, "That question is not in this interview's feedback")
    flag = ScoreFlag(
        user_id=user.id,
        interview_id=str(interview_id),
        question_number=body.question_number,
        score=int(entry["score"]),
        note=" ".join(body.note.split()),
    )
    await service.repo.save_flag(flag)
    return {"question_number": flag.question_number}


@router.post("/{interview_id}/retry-weak", status_code=201)
async def retry_weak(
    interview_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> InterviewOut:
    """A short new interview with the questions this one went worst on."""
    return InterviewOut.of(await service.retry_weak(str(interview_id), user.id))


@router.post("/{interview_id}/hint")
async def hint(
    interview_id: UUID,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> HintOut:
    """A nudge on the current question. Hints used are noted in the feedback."""
    return HintOut(**await service.hint(str(interview_id), user.id))
