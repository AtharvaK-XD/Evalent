"""Local demo server: no Supabase, no Claude, no keys, no cost.

It uses an in-memory database and a scripted interviewer so the whole flow can be
clicked through. It serves its own sign-in token, so it only listens on 127.0.0.1.
This file is the only place a demo token exists; the real app has no bypass.
"""

import sys
import time
from pathlib import Path
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import jwt  # noqa: E402
import uvicorn  # noqa: E402

from app.config import Settings  # noqa: E402
from app.llm.fake import FakeLLM  # noqa: E402
from app.main import create_app  # noqa: E402
from app.repos.memory import MemoryRepository  # noqa: E402

DEMO_URL = "http://demo.invalid"
DEMO_SECRET = uuid4().hex + uuid4().hex  # new on every start
DEMO_USER = "00000000-0000-4000-8000-000000000001"


def build_app():
    settings = Settings(
        _env_file=None,
        supabase_url=DEMO_URL,
        supabase_jwt_secret=DEMO_SECRET,
        cors_origins="http://localhost:5173,http://127.0.0.1:5173",
    )
    app = create_app(settings, repo=MemoryRepository(), llm=FakeLLM(delay=0.04, follow_ups=True))

    @app.get("/demo/token")
    async def demo_token() -> dict:
        claims = {
            "sub": DEMO_USER,
            "email": "demo@example.com",
            "role": "authenticated",
            "aud": "authenticated",
            "iss": f"{DEMO_URL}/auth/v1",
            "exp": int(time.time()) + 12 * 3600,
        }
        return {"access_token": jwt.encode(claims, DEMO_SECRET, algorithm="HS256")}

    return app


if __name__ == "__main__":
    uvicorn.run(build_app(), host="127.0.0.1", port=8000)
