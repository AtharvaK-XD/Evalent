"""Verifies the Supabase access token sent by the browser."""

import asyncio
from dataclasses import dataclass
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

ASYMMETRIC_ALGORITHMS = ("ES256", "RS256")
AUDIENCE = "authenticated"


@dataclass(frozen=True)
class CurrentUser:
    id: str
    email: str | None = None


class TokenVerifier:
    def __init__(self, supabase_url: str, jwt_secret: str = "", jwks_client=None) -> None:
        self.issuer = f"{supabase_url.rstrip('/')}/auth/v1"
        self.jwt_secret = jwt_secret
        self.jwks = jwks_client or jwt.PyJWKClient(f"{self.issuer}/.well-known/jwks.json", cache_keys=True)

    async def verify(self, token: str) -> CurrentUser:
        """Raises jwt.PyJWTError or ValueError for anything that is not a valid user token."""
        algorithm = jwt.get_unverified_header(token).get("alg")
        # The key is chosen by algorithm, and only that algorithm is then accepted.
        if algorithm == "HS256" and self.jwt_secret:
            key = self.jwt_secret
        elif algorithm in ASYMMETRIC_ALGORITHMS:
            signing_key = await asyncio.to_thread(self.jwks.get_signing_key_from_jwt, token)
            key = signing_key.key
        else:
            raise jwt.InvalidAlgorithmError("Unsupported signing algorithm")
        claims = jwt.decode(
            token,
            key,
            algorithms=[algorithm],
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
    except jwt.PyJWKClientConnectionError as error:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "Could not reach the sign-in service"
        ) from error
    except (jwt.PyJWTError, ValueError) as error:
        raise _unauthorized() from error
