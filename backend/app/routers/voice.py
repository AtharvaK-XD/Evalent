from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, StringConstraints

from app.auth import CurrentUser, get_current_user
from app.services.interviews import InterviewService
from app.voice import MAX_SPEECH_CHARS, SAMPLE_RATE, VoiceError, VoiceService

router = APIRouter(prefix="/voice", tags=["voice"])

SpeechText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_SPEECH_CHARS)
]


Voice = Literal["male", "female"]


class AvatarSessionIn(BaseModel):
    interview_id: UUID
    voice: Voice = "male"


class SpeechIn(BaseModel):
    text: SpeechText
    voice: Voice = "male"


def get_voice(request: Request) -> VoiceService:
    return request.app.state.voice


def _http(error: VoiceError) -> HTTPException:
    return HTTPException(error.status, str(error))


@router.get("/config")
async def config(
    _: CurrentUser = Depends(get_current_user), voice: VoiceService = Depends(get_voice)
) -> dict:
    return voice.describe()


@router.post("/avatar-session")
async def avatar_session(
    body: AvatarSessionIn,
    request: Request,
    user: CurrentUser = Depends(get_current_user),
    voice: VoiceService = Depends(get_voice),
) -> dict:
    # Only for the user's own interview, so a token cannot be minted for nothing.
    service: InterviewService = request.app.state.service
    interview = await service.get(str(body.interview_id), user.id)
    try:
        return {"session_token": await voice.avatar_session(user.id, interview.duration, body.voice)}
    except VoiceError as error:
        raise _http(error) from error


@router.post("/speech")
async def speech(
    body: SpeechIn,
    user: CurrentUser = Depends(get_current_user),
    voice: VoiceService = Depends(get_voice),
) -> StreamingResponse:
    try:
        audio = await voice.speech(user.id, body.text, body.voice)
    except VoiceError as error:
        raise _http(error) from error
    return StreamingResponse(
        audio,
        media_type="audio/pcm",
        headers={"X-Sample-Rate": str(SAMPLE_RATE), "Cache-Control": "no-store"},
    )
