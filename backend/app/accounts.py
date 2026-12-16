"""Accounts: email and password sign-in, sessions, and password reset codes sent by email.

- Passwords are hashed with scrypt (a slow, memory-hard hash) and a random salt per account.
- Signing in returns a short-lived access token (a JWT signed with AUTH_SECRET) and a refresh
  token. Only a hash of the refresh token is stored; each use replaces it with a new one.
- After ten wrong passwords in a row the account waits fifteen minutes.
- A forgotten password is reset with a six-digit code sent by email. Only a keyed hash of the
  code is stored; it lasts fifteen minutes and allows five tries. Resetting signs out every
  other device.
"""

import asyncio
import base64
import hashlib
import hmac
import logging
import re
import secrets
import smtplib
import ssl
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from email.utils import parseaddr
from typing import Protocol
from uuid import uuid4

import jwt

from app.config import Settings

logger = logging.getLogger(__name__)

ISSUER = "evalent"
AUDIENCE = "authenticated"
ACCESS_TTL = timedelta(hours=1)
REFRESH_TTL = timedelta(days=30)
CODE_TTL = timedelta(minutes=15)
CODE_ATTEMPTS = 5
CODE_RESEND_AFTER = timedelta(seconds=60)
MAX_FAILED_LOGINS = 10
LOCKOUT = timedelta(minutes=15)
MIN_PASSWORD, MAX_PASSWORD = 8, 128
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_SCRYPT = {"n": 2**14, "r": 8, "p": 1}


def utcnow() -> datetime:
    return datetime.now(UTC)


@dataclass
class User:
    email: str
    password_hash: str
    id: str = field(default_factory=lambda: str(uuid4()))
    failed_logins: int = 0
    locked_until: datetime | None = None
    created_at: datetime = field(default_factory=utcnow)


@dataclass
class ResetCode:
    user_id: str
    code_hash: str
    expires_at: datetime
    sent_at: datetime
    attempts: int = 0


class AccountStore(Protocol):
    async def create_user(self, user: User) -> bool:
        """False if an account with this email already exists."""

    async def user_by_email(self, email: str) -> User | None: ...

    async def user_by_id(self, user_id: str) -> User | None: ...

    async def save_login_state(
        self, user_id: str, failed_logins: int, locked_until: datetime | None
    ) -> None: ...

    async def set_password(self, user_id: str, password_hash: str) -> None:
        """Also clears failed sign-ins and any lockout."""

    async def add_session(self, token_hash: str, user_id: str, expires_at: datetime) -> None: ...

    async def take_session(self, token_hash: str) -> tuple[str, datetime] | None:
        """Removes a session and returns its user and expiry; None if there is none."""

    async def delete_sessions(self, user_id: str) -> None: ...

    async def put_reset(self, reset: ResetCode) -> None: ...

    async def get_reset(self, user_id: str) -> ResetCode | None: ...

    async def count_reset_attempt(self, user_id: str) -> None: ...

    async def delete_reset(self, user_id: str) -> None: ...


class AuthFailure(Exception):
    """Shown to the person as is."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


# --- passwords -------------------------------------------------------------------------------


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, dklen=32, **_SCRYPT)
    return f"scrypt${_SCRYPT['n']}${_SCRYPT['r']}${_SCRYPT['p']}${_b64(salt)}${_b64(digest)}"


def check_password(password: str, stored: str | None) -> bool:
    try:
        scheme, n, r, p, salt, digest = (stored or "").split("$")
        if scheme != "scrypt":
            return False
        expected = base64.b64decode(digest)
        actual = hashlib.scrypt(
            password.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p), dklen=len(expected)
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected)


# Checked against when the email is unknown, so a wrong email takes as long as a wrong password.
_DUMMY_HASH = hash_password(secrets.token_hex(16))


def normalise_email(email: str) -> str:
    email = (email or "").strip().lower()
    if len(email) > 254 or not _EMAIL.match(email):
        raise AuthFailure("Enter a valid email address.")
    return email


def check_new_password(password: str) -> None:
    if len(password or "") < MIN_PASSWORD:
        raise AuthFailure(f"Use at least {MIN_PASSWORD} characters for your password.")
    if len(password) > MAX_PASSWORD:
        raise AuthFailure(f"Use at most {MAX_PASSWORD} characters for your password.")


# --- email -----------------------------------------------------------------------------------


class Mailer(Protocol):
    ready: bool

    async def send(self, to: str, subject: str, text: str) -> None:
        """Raises OSError or smtplib.SMTPException if the message could not be sent."""


class SmtpMailer:
    """Sends mail through the SMTP server in the settings. Port 465 uses SSL, others STARTTLS."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.ready = settings.email_ready

    async def send(self, to: str, subject: str, text: str) -> None:
        await asyncio.to_thread(self._send, to, subject, text)

    def _send(self, to: str, subject: str, text: str) -> None:
        s = self.settings
        message = EmailMessage()
        message["From"] = s.smtp_from or s.smtp_username
        message["To"] = to
        message["Subject"] = subject
        message.set_content(text)
        context = ssl.create_default_context()
        if s.smtp_port == 465:
            server: smtplib.SMTP = smtplib.SMTP_SSL(s.smtp_host, s.smtp_port, timeout=15, context=context)
        else:
            server = smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=15)
        with server:
            if s.smtp_port != 465:
                server.starttls(context=context)
            if s.smtp_username:
                server.login(s.smtp_username, s.smtp_password)
            # The envelope sender is the bare address in SMTP_FROM.
            server.send_message(message, from_addr=parseaddr(message["From"])[1] or None)


# --- the service ------------------------------------------------------------------------------


class AccountService:
    def __init__(self, store: AccountStore, secret: str, mailer: Mailer) -> None:
        self.store = store
        self.secret = secret
        self.mailer = mailer

    def _access_token(self, user: User) -> tuple[str, datetime]:
        expires = utcnow() + ACCESS_TTL
        claims = {
            "sub": user.id,
            "email": user.email,
            "role": AUDIENCE,
            "aud": AUDIENCE,
            "iss": ISSUER,
            "iat": int(utcnow().timestamp()),
            "exp": int(expires.timestamp()),
        }
        return jwt.encode(claims, self.secret, algorithm="HS256"), expires

    @staticmethod
    def _token_hash(token: str) -> str:
        return hashlib.sha256(token.encode()).hexdigest()

    def _code_hash(self, user_id: str, code: str) -> str:
        return hmac.new(self.secret.encode(), f"{user_id}:{code}".encode(), hashlib.sha256).hexdigest()

    async def _session(self, user: User) -> dict:
        access, expires = self._access_token(user)
        refresh = secrets.token_urlsafe(32)
        await self.store.add_session(self._token_hash(refresh), user.id, utcnow() + REFRESH_TTL)
        return {
            "access_token": access,
            "refresh_token": refresh,
            "expires_at": int(expires.timestamp()),
            "user": {"id": user.id, "email": user.email},
        }

    async def sign_up(self, email: str, password: str) -> dict:
        email = normalise_email(email)
        check_new_password(password)
        user = User(email=email, password_hash=await asyncio.to_thread(hash_password, password))
        if not await self.store.create_user(user):
            raise AuthFailure("An account with this email already exists. Sign in instead.", 409)
        return await self._session(user)

    async def sign_in(self, email: str, password: str) -> dict:
        wrong = AuthFailure("That email and password do not match.", 401)
        try:
            email = normalise_email(email)
        except AuthFailure:
            raise wrong from None
        user = await self.store.user_by_email(email)
        if user and user.locked_until and user.locked_until > utcnow():
            raise AuthFailure("Too many wrong passwords. Wait 15 minutes, or reset your password.", 429)
        ok = await asyncio.to_thread(
            check_password, password or "", user.password_hash if user else _DUMMY_HASH
        )
        if not user or not ok:
            if user:
                failed = user.failed_logins + 1
                locked = utcnow() + LOCKOUT if failed >= MAX_FAILED_LOGINS else None
                await self.store.save_login_state(user.id, 0 if locked else failed, locked)
            raise wrong
        if user.failed_logins or user.locked_until:
            await self.store.save_login_state(user.id, 0, None)
        return await self._session(user)

    async def refresh(self, refresh_token: str) -> dict:
        found = await self.store.take_session(self._token_hash(refresh_token or ""))
        if not found or found[1] <= utcnow():
            raise AuthFailure("Please sign in again.", 401)
        user = await self.store.user_by_id(found[0])
        if not user:
            raise AuthFailure("Please sign in again.", 401)
        return await self._session(user)

    async def sign_out(self, refresh_token: str) -> None:
        await self.store.take_session(self._token_hash(refresh_token or ""))

    async def send_reset_code(self, email: str) -> None:
        """Emails a code if the account exists. Says nothing either way, so emails cannot be probed."""
        if not self.mailer.ready:
            raise AuthFailure("Password reset by email is not set up yet. Ask the site owner.", 503)
        email = normalise_email(email)
        user = await self.store.user_by_email(email)
        if not user:
            return
        existing = await self.store.get_reset(user.id)
        if existing and utcnow() - existing.sent_at < CODE_RESEND_AFTER:
            return  # one is already on its way
        code = f"{secrets.randbelow(1_000_000):06d}"
        now = utcnow()
        await self.store.put_reset(
            ResetCode(user.id, self._code_hash(user.id, code), expires_at=now + CODE_TTL, sent_at=now)
        )
        text = (
            f"Your Evalent password reset code is {code}\n\n"
            "Enter it on the sign-in page within 15 minutes to choose a new password.\n\n"
            "If you did not ask for this, ignore this email; your password stays the same."
        )
        try:
            await self.mailer.send(user.email, f"{code} is your Evalent reset code", text)
        except (OSError, smtplib.SMTPException) as error:
            logger.error("Could not send the reset email: %s", error)
            await self.store.delete_reset(user.id)
            raise AuthFailure("The email could not be sent just now. Try again in a minute.", 503) from error

    async def reset_password(self, email: str, code: str, password: str) -> dict:
        wrong = AuthFailure("That code is wrong or has expired. Ask for a new one.")
        check_new_password(password)
        try:
            email = normalise_email(email)
        except AuthFailure:
            raise wrong from None
        user = await self.store.user_by_email(email)
        reset = await self.store.get_reset(user.id) if user else None
        if not user or not reset or reset.expires_at <= utcnow() or reset.attempts >= CODE_ATTEMPTS:
            raise wrong
        code = re.sub(r"\D", "", code or "")
        if not hmac.compare_digest(self._code_hash(user.id, code), reset.code_hash):
            await self.store.count_reset_attempt(user.id)
            raise wrong
        await self.store.delete_reset(user.id)
        await self.store.set_password(user.id, await asyncio.to_thread(hash_password, password))
        await self.store.delete_sessions(user.id)
        return await self._session(user)
