"""Voice endpoints against stand-ins for Simli and ElevenLabs (no network, no keys)."""

import json

import httpx
import pytest

from app.config import Settings
from app.llm.fake import FakeLLM
from app.main import create_app
from app.repos.memory import MemoryRepository
from app.voice import RateLimiter
from tests.helpers import ALICE, BOB, SECRET, SUPABASE_URL, auth

SETUP = {"role": "AI Engineer", "level": "junior", "type": "mixed", "duration": 15}
PCM = bytes(range(256)) * 40


class FakeVendors:
    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.simli_status = 200
        self.speech_status = 200

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.host == "api.simli.ai":
            if self.simli_status != 200:
                return httpx.Response(self.simli_status, json={"detail": "nope"})
            return httpx.Response(200, json={"session_token": "simli-session", "warnings": []})
        if request.url.host == "api.elevenlabs.io":
            if self.speech_status != 200:
                return httpx.Response(self.speech_status, json={"detail": "nope"})
            return httpx.Response(200, content=PCM)
        return httpx.Response(404)


@pytest.fixture
def vendors() -> FakeVendors:
    return FakeVendors()


async def start(vendors: FakeVendors, **keys):
    settings = Settings(_env_file=None, supabase_url=SUPABASE_URL, supabase_jwt_secret=SECRET, **keys)
    outbound = httpx.AsyncClient(transport=httpx.MockTransport(vendors))
    app = create_app(settings, repo=MemoryRepository(), llm=FakeLLM(), http=outbound)
    return app, outbound


@pytest.fixture
async def client(vendors):
    app, outbound = await start(vendors, simli_api_key="simli-key", elevenlabs_api_key="eleven-key")
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
            yield http
    await outbound.aclose()


async def interview(client, user=ALICE) -> str:
    response = await client.post("/interviews", json=SETUP, headers=auth(user))
    return response.json()["id"]


async def test_config_reports_what_is_set_up(client):
    response = await client.get("/voice/config", headers=auth())
    assert response.json() == {"avatar": True, "speech": True, "sample_rate": 16000}
    assert (await client.get("/voice/config")).status_code == 401


async def test_avatar_session_keeps_the_key_on_the_server(client, vendors):
    interview_id = await interview(client)
    response = await client.post("/voice/avatar-session", json={"interview_id": interview_id}, headers=auth())
    assert response.json() == {"session_token": "simli-session"}
    [sent] = vendors.requests
    assert sent.headers["x-simli-api-key"] == "simli-key"
    body = json.loads(sent.content)
    assert body["faceId"] and body["audioInputFormat"] == "pcm16"
    assert body["maxSessionLength"] == 25 * 60
    assert "simli-key" not in response.text


async def test_avatar_session_only_for_your_own_interview(client, vendors):
    interview_id = await interview(client)
    body = {"interview_id": interview_id}
    response = await client.post("/voice/avatar-session", json=body, headers=auth(BOB))
    assert response.status_code == 404
    assert vendors.requests == []


async def test_avatar_service_failure_is_a_clear_error(client, vendors):
    vendors.simli_status = 403
    interview_id = await interview(client)
    response = await client.post("/voice/avatar-session", json={"interview_id": interview_id}, headers=auth())
    assert response.status_code == 502
    assert "refused" in response.json()["detail"]


async def test_speech_streams_pcm(client, vendors):
    response = await client.post("/voice/speech", json={"text": "Hello there."}, headers=auth())
    assert response.status_code == 200
    assert response.headers["x-sample-rate"] == "16000"
    assert response.content == PCM
    [sent] = vendors.requests
    assert sent.url.params["output_format"] == "pcm_16000"
    assert sent.headers["xi-api-key"] == "eleven-key"
    assert json.loads(sent.content)["text"] == "Hello there."


async def test_female_interviewers_get_the_female_voice_and_face(client, vendors):
    await client.post("/voice/speech", json={"text": "Hello there.", "voice": "female"}, headers=auth())
    interview_id = await interview(client)
    body = {"interview_id": interview_id, "voice": "female"}
    await client.post("/voice/avatar-session", json=body, headers=auth())
    speech, session = vendors.requests
    assert "EXAVITQu4vr4xnSDxMaL" in str(speech.url)
    assert json.loads(session.content)["faceId"] == "14c60d62-6ebf-424d-b626-1f4f91c33b04"
    bad = await client.post("/voice/speech", json={"text": "Hi.", "voice": "robot"}, headers=auth())
    assert bad.status_code == 422


async def test_speech_errors_and_limits(client, vendors):
    assert (await client.post("/voice/speech", json={"text": "x" * 601}, headers=auth())).status_code == 422
    assert (await client.post("/voice/speech", json={"text": "  "}, headers=auth())).status_code == 422
    vendors.speech_status = 401
    response = await client.post("/voice/speech", json={"text": "Hi."}, headers=auth())
    assert response.status_code == 502


async def test_without_keys_everything_is_off(vendors):
    app, outbound = await start(vendors)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
            assert (await http.get("/voice/config", headers=auth())).json()["avatar"] is False
            assert (await http.post("/voice/speech", json={"text": "Hi."}, headers=auth())).status_code == 404
            interview_id = await interview(http)
            response = await http.post(
                "/voice/avatar-session", json={"interview_id": interview_id}, headers=auth()
            )
            assert response.status_code == 404
    await outbound.aclose()
    assert vendors.requests == []


async def test_avatar_needs_a_voice_too(vendors):
    app, outbound = await start(vendors, simli_api_key="simli-key")
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
            config = (await http.get("/voice/config", headers=auth())).json()
            assert config == {"avatar": False, "speech": False, "sample_rate": 16000}
    await outbound.aclose()


def test_rate_limiter_window():
    now = [0.0]
    limiter = RateLimiter(limit=10, window_seconds=60, clock=lambda: now[0])
    assert limiter.take("a", 6) and not limiter.take("a", 5) and limiter.take("b", 10)
    now[0] = 61
    assert limiter.take("a", 10)
