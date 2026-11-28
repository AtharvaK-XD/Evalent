"""Reading a resume file, and the admin numbers (model cost, speed, reliability)."""

import base64
import binascii

from fastapi import APIRouter, Depends, HTTPException, Request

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
    allowed = request.app.state.admin_emails
    if not request.app.state.open_admin and (user.email or "").lower() not in allowed:
        raise HTTPException(403, "Only admins can see this.")
    return await service.metrics()
