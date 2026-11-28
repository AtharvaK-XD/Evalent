import json
import time
from uuid import uuid4

import jwt

SUPABASE_URL = "https://test.supabase.co"
SECRET = "test-secret-that-is-long-enough-for-hs256-signing"
ALICE = "11111111-1111-4111-8111-111111111111"
BOB = "22222222-2222-4222-8222-222222222222"


def token(user_id: str = ALICE, secret: str = SECRET, **overrides) -> str:
    claims = {
        "sub": user_id,
        "role": "authenticated",
        "aud": "authenticated",
        "iss": f"{SUPABASE_URL}/auth/v1",
        "exp": int(time.time()) + 600,
    }
    claims.update(overrides)
    return jwt.encode(claims, secret, algorithm="HS256")


def auth(user_id: str = ALICE) -> dict:
    return {"Authorization": f"Bearer {token(user_id)}"}


def message_id() -> str:
    return uuid4().hex


def events(body: str) -> list[tuple[str, dict]]:
    parsed = []
    for block in body.strip().split("\n\n"):
        name_line, data_line = block.split("\n")
        parsed.append((name_line.removeprefix("event: "), json.loads(data_line.removeprefix("data: "))))
    return parsed


def last(parsed: list[tuple[str, dict]], name: str) -> dict:
    return [data for event, data in parsed if event == name][-1]
