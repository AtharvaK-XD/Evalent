"""Verifies the access token the browser sends with each request (issued by app.accounts)."""

from dataclasses import dataclass
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.accounts import AUDIENCE, ISSUER


@dataclass(frozen=True)
class CurrentUser:
    id: str
    email: str | None = None


class TokenVerifier:
    def __init__(self, secret: str, issuer: str = ISSUER) -> None:
        self.secret = secret
        self.issuer = issuer

    async def verify(self, token: str) -> CurrentUser:
        """Raises jwt.PyJWTError or ValueError for anything that is not a valid user token."""
        if not self.secret:
            raise jwt.InvalidKeyError("AUTH_SECRET is not set")
        claims = jwt.decode(
            token,
            self.secret,
            algorithms=["HS256"],
            audience=AUDIENCE,
            issuer=self.issuer,
            options={"require": ["exp", "sub", "aud", "iss"]},
            leeway=10,
        )
        if claims.get("role") != AUDIENCE:
            raise jwt.InvalidTokenError("Not a signed-in user")
        return CurrentUser(id=str(UUID(claims["sub"])), email=claims.get("email"))


_bearer = HTTPBearer(auto_error=False)


def _unauthorized() -> HTTPException:
    return HTTPException(
        status.HTTP_401_UNAUTHORIZED, "Please sign in again", headers={"WWW-Authenticate": "Bearer"}
    )


async def get_current_user(
    request: Request, credentials: HTTPAuthorizationCredentials | None = Depends(_bearer)
) -> CurrentUser:
    if credentials is None:
        raise _unauthorized()
    try:
        return await request.app.state.verifier.verify(credentials.credentials)
    except (jwt.PyJWTError, ValueError) as error:
        raise _unauthorized() from error
