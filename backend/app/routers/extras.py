"""Reading a resume file, and the admin numbers (model cost, speed, reliability)."""

import base64
import binascii

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app import evaluation
from app.auth import CurrentUser, get_current_user
from app.llm.base import DocumentRequest, LLMError
from app.schemas import ResumeFileIn, ResumeTextOut
from app.services.interviews import InterviewService

router = APIRouter(tags=["extras"])

MAX_RESUME_BYTES = 5 * 1024 * 1024


def get_service(request: Request) -> InterviewService:
    return request.app.state.service


@router.post("/resumes/extract")
async def extract_resume(
    body: ResumeFileIn,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> ResumeTextOut:
    """The text of a resume file, for the candidate to check before it goes to the interviewer.

    Text and Markdown are read here; PDFs are read by Claude. Nothing is stored.
    """
    try:
        data = base64.b64decode(body.data, validate=True)
    except (binascii.Error, ValueError) as error:
        raise HTTPException(422, "The file could not be read.") from error
    if len(data) > MAX_RESUME_BYTES:
        raise HTTPException(413, "That file is larger than 5 MB.")
    name = body.filename.lower()
    if name.endswith((".txt", ".md", ".markdown")):
        text = data.decode("utf-8", errors="replace")
    elif name.endswith(".pdf") or data[:5] == b"%PDF-":
        try:
            text = await service.llm.read_document(
                DocumentRequest(data=data, media_type="application/pdf", user_id=user.id)
            )
        except LLMError as error:
            raise HTTPException(422 if not error.retryable else 503, str(error)) from error
    else:
        raise HTTPException(415, "Use a PDF, .txt or .md file, or paste the text.")
    text = text.strip()
    if not text:
        raise HTTPException(422, "The file has no text in it.")
    return ResumeTextOut(text=text[:12000])


@router.get("/admin/metrics")
async def admin_metrics(
    request: Request,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> dict:
    """Cost, latency and success rate of every kind of model call."""
    _require_admin(request, user)
    return await service.metrics()


def _require_admin(request: Request, user: CurrentUser) -> None:
    allowed = request.app.state.admin_emails
    if not request.app.state.open_admin and (user.email or "").lower() not in allowed:
        raise HTTPException(403, "Only admins can see this.")


class LabelsIn(BaseModel):
    labels: dict[str, int | None] = Field(max_length=500)


@router.get("/admin/eval")
async def eval_set(
    request: Request,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> dict:
    """The sample answers with their questions and your scores, and the last test result."""
    _require_admin(request, user)
    bank = {
        q.slug: q
        for q in await service.repo.questions_by_slugs(
            sorted({i["question_slug"] for i in evaluation.load_all()})
        )
    }
    items = [
        {
            "id": i["id"],
            "question": bank[i["question_slug"]].text if i["question_slug"] in bank else i["question_slug"],
            "rubric_points": bank[i["question_slug"]].rubric_points if i["question_slug"] in bank else [],
            "answer": i["answer"],
            "human_score": i.get("human_score"),
            "flagged": i["id"].startswith("flag-"),
        }
        for i in evaluation.load_all()
    ]
    return {"items": items, "last": evaluation.last_result()}


@router.post("/admin/eval/labels")
async def eval_labels(
    body: LabelsIn, request: Request, user: CurrentUser = Depends(get_current_user)
) -> dict:
    """Save your own scores (0 to 10) for the sample answers."""
    _require_admin(request, user)
    items = evaluation.save_all_labels(body.labels)
    return {"labelled": sum(1 for i in items if i.get("human_score") is not None), "total": len(items)}


@router.post("/admin/eval/run")
async def eval_run(
    request: Request,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> dict:
    """Have the model score every labelled answer and compare it with your scores.

    With a Claude key this makes one model call per labelled answer.
    """
    _require_admin(request, user)
    slugs = sorted({i["question_slug"] for i in evaluation.load_all()})
    bank = await service.repo.questions_by_slugs(slugs)
    name = getattr(getattr(service.llm, "settings", None), "report_model", "demo scorer")
    return await evaluation.run(service.llm, bank, name)


@router.get("/admin/flags")
async def admin_flags(
    request: Request,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> list[dict]:
    """Scores people marked as unfair, with the answer, newest first."""
    _require_admin(request, user)
    added = {i["id"] for i in evaluation.load(evaluation.FLAGGED)}
    out = []
    for flag in (await service.repo.list_flags())[:100]:
        item = await _flagged_item(service, flag)
        if item is not None:
            out.append({**item, "score": flag.score, "note": flag.note, "added": item["id"] in added})
    return out


class FlagRefIn(BaseModel):
    id: str = Field(pattern=r"^flag-[0-9a-f-]{36}$")


@router.post("/admin/eval/add")
async def add_flag_to_eval(
    body: FlagRefIn,
    request: Request,
    user: CurrentUser = Depends(get_current_user),
    service: InterviewService = Depends(get_service),
) -> dict:
    """Add a flagged answer to the scoring test, unlabelled, for you to score."""
    _require_admin(request, user)
    flag = next((f for f in await service.repo.list_flags() if f"flag-{f.id}" == body.id), None)
    item = await _flagged_item(service, flag) if flag else None
    if item is None:
        raise HTTPException(404, "That flag was not found")
    evaluation.add_flagged(
        {"id": item["id"], "question_slug": item["question_slug"], "answer": item["answer"]}
    )
    return {"added": True}


async def _flagged_item(service: InterviewService, flag) -> dict | None:
    """The question and the candidate's own words for a flagged score."""
    interview = await service.repo.get_interview(flag.interview_id, flag.user_id)
    if interview is None:
        return None
    questions = await service.repo.get_interview_questions(interview.id)
    if not 0 < flag.question_number <= len(questions):
        return None
    question = questions[flag.question_number - 1]
    said = [
        m.content
        for m in await service.repo.list_messages(interview.id)
        if m.sender.value == "candidate" and m.question_index == flag.question_number - 1
    ]
    return {
        "id": f"flag-{flag.id}",
        "question_slug": question.slug,
        "question": question.text,
        "answer": "\n\n".join(said),
    }
