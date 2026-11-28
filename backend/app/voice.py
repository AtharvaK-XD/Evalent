"""The interviewer's face and voice: Simli sessions and ElevenLabs speech.

Both API keys stay on this server. The browser gets a short-lived Simli session
token and raw speech audio, never a key.
"""

import time
from collections import defaultdict, deque
from collections.abc import AsyncIterator

import httpx

from app.config import Settings

SIMLI_TOKEN_URL = "https://api.simli.ai/compose/token"
ELEVENLABS_URL = "https://api.elevenlabs.io/v1/text-to-speech/{voice}/stream"
# Simli takes 16 kHz, 16-bit mono PCM, so ElevenLabs is asked for exactly that.
SAMPLE_RATE = 16000
MAX_SPEECH_CHARS = 600


class VoiceError(Exception):
    def __init__(self, message: str, status: int = 502) -> None:
        super().__init__(message)
        self.status = status


class RateLimiter:
    """Sliding-window budget per user, kept in memory (one server process)."""

    def __init__(self, limit: int, window_seconds: float, clock=time.monotonic) -> None:
        self.limit = limit
        self.window = window_seconds
        self.clock = clock
        self.spent: defaultdict[str, deque[tuple[float, int]]] = defaultdict(deque)

    def take(self, user_id: str, amount: int = 1) -> bool:
        now = self.clock()
        spent = self.spent[user_id]
        while spent and spent[0][0] <= now - self.window:
            spent.popleft()
        if sum(cost for _, cost in spent) + amount > self.limit:
            return False
        spent.append((now, amount))
        return True


class VoiceService:
    def __init__(self, settings: Settings, client: httpx.AsyncClient) -> None:
        self.settings = settings
        self.client = client
        self.avatar_sessions = RateLimiter(limit=20, window_seconds=3600)
        self.speech_chars = RateLimiter(limit=60_000, window_seconds=3600)

    @property
    def speech_enabled(self) -> bool:
        return bool(self.settings.elevenlabs_api_key)

    @property
    def avatar_enabled(self) -> bool:
        return bool(self.settings.simli_api_key) and self.speech_enabled

    def describe(self) -> dict:
        return {"avatar": self.avatar_enabled, "speech": self.speech_enabled, "sample_rate": SAMPLE_RATE}

    async def avatar_session(self, user_id: str, max_minutes: int, voice: str = "male") -> str:
        if not self.avatar_enabled:
            raise VoiceError("The avatar is not set up on this server", 404)
        if not self.avatar_sessions.take(user_id):
            raise VoiceError("Too many interview sessions this hour. Try again later.", 429)
        try:
            response = await self.client.post(
                SIMLI_TOKEN_URL,
                headers={"x-simli-api-key": self.settings.simli_api_key},
                json={
                    "faceId": self.settings.simli_face_female
                    if voice == "female"
                    else self.settings.simli_face_id,
                    "handleSilence": True,
                    # A little longer than the interview, so it never cuts off mid-sentence.
                    "maxSessionLength": (max_minutes + 10) * 60,
                    "maxIdleTime": 300,
                    "audioInputFormat": "pcm16",
                    "streaming_width": 1280,
                    "streaming_height": 720,
                },
                timeout=15.0,
            )
        except httpx.HTTPError as error:
            raise VoiceError("Could not reach the avatar service") from error
        if response.status_code != 200:
            raise VoiceError(f"The avatar service refused the session ({response.status_code})")
        token = response.json().get("session_token")
        if not token:
            raise VoiceError("The avatar service returned no session")
        return token

    async def speech(self, user_id: str, text: str, voice: str = "male") -> AsyncIterator[bytes]:
        """Start ElevenLabs speech; errors are raised before the first byte is returned."""
        if not self.speech_enabled:
            raise VoiceError("Speech is not set up on this server", 404)
        if not self.speech_chars.take(user_id, len(text)):
            raise VoiceError("Speech limit reached for this hour. Try again later.", 429)
        request = self.client.build_request(
            "POST",
            ELEVENLABS_URL.format(
                voice=self.settings.elevenlabs_voice_female
                if voice == "female"
                else self.settings.elevenlabs_voice_id
            ),
            params={"output_format": f"pcm_{SAMPLE_RATE}"},
            headers={"xi-api-key": self.settings.elevenlabs_api_key},
            json={"text": text, "model_id": self.settings.elevenlabs_model},
            timeout=httpx.Timeout(30.0, connect=10.0),
        )
        try:
            response = await self.client.send(request, stream=True)
        except httpx.HTTPError as error:
            raise VoiceError("Could not reach the speech service") from error
        if response.status_code != 200:
            await response.aclose()
            raise VoiceError(f"The speech service refused the request ({response.status_code})")
        return self._relay(response)

    @staticmethod
    async def _relay(response: httpx.Response) -> AsyncIterator[bytes]:
        try:
            async for chunk in response.aiter_bytes():
                if chunk:
                    yield chunk
        finally:
            await response.aclose()
