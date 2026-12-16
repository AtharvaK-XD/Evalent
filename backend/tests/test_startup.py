import pytest

from app.config import Settings
from app.main import create_app


def test_missing_settings_are_named():
    with pytest.raises(RuntimeError, match="DATABASE_URL, AUTH_SECRET, GEMINI_API_KEY"):
        create_app(Settings(_env_file=None))


def test_a_short_auth_secret_is_refused():
    settings = Settings(
        _env_file=None, database_url="postgresql://x", auth_secret="short", gemini_api_key="k"
    )
    with pytest.raises(RuntimeError, match="at least 32"):
        create_app(settings)


def test_gemini_is_used_when_its_key_is_set():
    assert Settings(_env_file=None, gemini_api_key="k", anthropic_api_key="a").provider == "gemini"
    assert Settings(_env_file=None, anthropic_api_key="a").provider == "anthropic"
