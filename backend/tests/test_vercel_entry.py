"""api/index.py, the Vercel entry point: the backend answers under /api without a lifespan."""

import importlib.util

import httpx

import app.main
from app.config import PROJECT_ROOT, Settings
from app.llm.fake import FakeLLM
from app.repos.memory import MemoryRepository
from tests.helpers import SECRET


async def test_the_backend_answers_under_api(monkeypatch):
    real = app.main.create_app
    settings = Settings(_env_file=None, auth_secret=SECRET)
    monkeypatch.setattr(
        app.main, "create_app", lambda: real(settings, repo=MemoryRepository(), llm=FakeLLM())
    )
    spec = importlib.util.spec_from_file_location("vercel_entry", PROJECT_ROOT / "api" / "index.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    transport = httpx.ASGITransport(app=module.app)
    async with httpx.AsyncClient(transport=transport, base_url="https://evalent.test") as http:
        assert (await http.get("/api/health")).json() == {"status": "ok"}
        assert (await http.get("/health")).json() == {"status": "ok"}
        signed_up = await http.post("/api/auth/signup", json={"email": "a@b.co", "password": "password1"})
        token = signed_up.json()["access_token"]
        mine = await http.get("/api/interviews", headers={"Authorization": f"Bearer {token}"})
        assert mine.status_code == 200 and mine.json() == []
