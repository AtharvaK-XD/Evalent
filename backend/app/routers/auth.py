"""Sign up, sign in, stay signed in, sign out, and reset a forgotten password by emailed code."""

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.accounts import AccountService

router = APIRouter(prefix="/auth", tags=["auth"])


class Credentials(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=1024)


class RefreshIn(BaseModel):
    refresh_token: str = Field(max_length=200)


class ForgotIn(BaseModel):
    email: str = Field(max_length=320)


class ResetIn(BaseModel):
    email: str = Field(max_length=320)
    code: str = Field(max_length=20)
    password: str = Field(max_length=1024)


def _accounts(request: Request) -> AccountService:
    return request.app.state.accounts


@router.post("/signup")
async def sign_up(body: Credentials, request: Request) -> dict:
    return await _accounts(request).sign_up(body.email, body.password)


@router.post("/signin")
async def sign_in(body: Credentials, request: Request) -> dict:
    return await _accounts(request).sign_in(body.email, body.password)


@router.post("/refresh")
async def refresh(body: RefreshIn, request: Request) -> dict:
    return await _accounts(request).refresh(body.refresh_token)


@router.post("/signout")
async def sign_out(body: RefreshIn, request: Request) -> dict:
    await _accounts(request).sign_out(body.refresh_token)
    return {"ok": True}


@router.post("/forgot")
async def forgot(body: ForgotIn, request: Request) -> dict:
    """Always the same answer, whether or not the email has an account."""
    await _accounts(request).send_reset_code(body.email)
    return {"sent": True}


@router.post("/reset")
async def reset(body: ResetIn, request: Request) -> dict:
    return await _accounts(request).reset_password(body.email, body.code, body.password)
