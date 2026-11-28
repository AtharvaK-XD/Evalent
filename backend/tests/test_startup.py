import pytest

from app.config import Settings
from app.main import create_app


def test_missing_settings_are_named(monkeypatch):
    for name in ("SUPABASE_URL", "DATABASE_URL", "ANTHROPIC_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(RuntimeError, match="SUPABASE_URL, DATABASE_URL, ANTHROPIC_API_KEY"):
        create_app(Settings(_env_file=None))
