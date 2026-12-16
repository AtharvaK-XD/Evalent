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
    # Gemini, paid tier, prompts up to 200k tokens (Google's prices for December 2026;
    # 3.8 Flash doubles on 2027-01-01). Gemini bills no separate cache-write price.
    "gemini-3.8-flash": ModelPrice(0.75, 3.75, 0.075, 0.0),
    "gemini-3.5-flash-lite": ModelPrice(0.30, 2.50, 0.03, 0.0),
    "gemini-3.1-pro-preview": ModelPrice(2.00, 12.00, 0.20, 0.0),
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

    database_url: str = ""
    # Signs sign-in tokens. A long random string (at least 32 characters); keep it secret.
    auth_secret: str = ""

    # The model provider. Gemini is used when GEMINI_API_KEY is set, otherwise Claude.
    gemini_api_key: str = ""
    anthropic_api_key: str = ""
    voyage_api_key: str = ""

    # Gemini models (used when GEMINI_API_KEY is set).
    gemini_interviewer_model: str = "gemini-3.8-flash"
    gemini_report_model: str = "gemini-3.8-flash"
    gemini_assess_model: str = "gemini-3.5-flash-lite"
    gemini_embedding_model: str = "gemini-embedding-001"
    # How much the model thinks before replying: minimal (where supported), low, medium, high.
    gemini_interviewer_thinking: str = "low"
    gemini_report_thinking: str = "medium"
    gemini_assess_thinking: str = "minimal"

    # Email for password reset codes, through any SMTP service (Gmail, Brevo, Resend, Zoho...).
    # Port 587 uses STARTTLS, port 465 uses SSL.
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""
    # The sender, e.g. "Evalent <no-reply@yourdomain.com>". Defaults to the username.
    smtp_from: str = ""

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

    @property
    def provider(self) -> Literal["gemini", "anthropic"]:
        return "gemini" if self.gemini_api_key else "anthropic"

    @property
    def email_ready(self) -> bool:
        return bool(self.smtp_host and (self.smtp_from or self.smtp_username))

    def require_for_server(self) -> None:
        missing = [name.upper() for name in ("database_url", "auth_secret") if not getattr(self, name)]
        if not self.gemini_api_key and not self.anthropic_api_key:
            missing.append("GEMINI_API_KEY")
        if missing:
            raise RuntimeError(
                f"Missing settings: {', '.join(missing)}. "
                f"Copy .env.example to {PROJECT_ROOT / '.env'} and fill it in "
                "(on Vercel: Project Settings > Environment Variables)."
            )
        if len(self.auth_secret) < 32:
            raise RuntimeError("AUTH_SECRET must be at least 32 characters long.")
