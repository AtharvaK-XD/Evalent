from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = PROJECT_ROOT / "backend"


@dataclass(frozen=True)
class ModelPrice:
    """US dollars per million tokens."""

    input: float
    output: float
    cache_read: float
    cache_write: float


PRICES: dict[str, ModelPrice] = {
    "claude-sonnet-5-5": ModelPrice(2.00, 10.00, 0.10, 2.50),
    "claude-haiku-5-5": ModelPrice(0.10, 0.50, 0.01, 0.125),
    # Where a declined Sonnet 5.5 request can be re-served by server-side fallback.
    "claude-sonnet-5": ModelPrice(2.00, 10.00, 0.20, 2.50),
}


def cost_usd(
    model: str, input_tokens: int, output_tokens: int, cache_read: int, cache_write: int
) -> float | None:
    price = PRICES.get(model)
    if price is None:
        return None
    total = (
        input_tokens * price.input
        + output_tokens * price.output
        + cache_read * price.cache_read
        + cache_write * price.cache_write
    )
    return round(total / 1_000_000, 6)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=PROJECT_ROOT / ".env", extra="ignore")

    supabase_url: str = ""
    supabase_jwt_secret: str = ""
    database_url: str = ""
    anthropic_api_key: str = ""
    voyage_api_key: str = ""

    interviewer_model: str = "claude-sonnet-5-5"
    interviewer_effort: Literal["low", "medium", "high"] = "low"
    interviewer_thinking: Literal["adaptive", "between_tools"] = "adaptive"
    # Thinking counts toward max_tokens, so leave room beyond the short reply.
    interviewer_max_tokens: int = 2000
    # The written feedback after an interview.
    report_model: str = "claude-sonnet-5-5"
    report_effort: Literal["low", "medium", "high"] = "medium"
    # Quick jobs: checking an answer for a follow-up, reading a resume PDF.
    assess_model: str = "claude-haiku-5-5"
    # Who may open the admin page (comma-separated emails). Anyone in the local demo.
    admin_emails: str = ""
    # Interviews one person may create in a day (UTC), to cap model costs.
    daily_interview_limit: int = 20

    # Photoreal talking avatar (Simli) and the interviewer's voice (ElevenLabs).
    # The avatar needs both: Simli lip-syncs to audio that ElevenLabs produces.
    simli_api_key: str = ""
    # A man and a woman for each service, matched to the interviewer the candidate picks.
    # Defaults: Simli presets "Lukas" and "Anna"; ElevenLabs "George" and "Sarah".
    simli_face_id: str = "a36d66df-a23d-4569-996b-d0e990019857"
    simli_face_female: str = "14c60d62-6ebf-424d-b626-1f4f91c33b04"
    elevenlabs_api_key: str = ""
    elevenlabs_voice_id: str = "JBFqnCBsd6RMkjVDRZzb"
    elevenlabs_voice_female: str = "EXAVITQu4vr4xnSDxMaL"
    elevenlabs_model: str = "eleven_flash_v2_5"

    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip().rstrip("/") for origin in self.cors_origins.split(",") if origin.strip()]

    def require_for_server(self) -> None:
        missing = [
            name.upper()
            for name in ("supabase_url", "database_url", "anthropic_api_key")
            if not getattr(self, name)
        ]
        if missing:
            raise RuntimeError(
                f"Missing settings: {', '.join(missing)}. "
                f"Copy .env.example to {PROJECT_ROOT / '.env'} and fill it in."
            )
