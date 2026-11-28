import httpx
import pytest

from app.config import Settings
from app.llm.fake import FakeLLM
from app.main import create_app
from app.repos.memory import MemoryRepository
from tests.helpers import SECRET, SUPABASE_URL


@pytest.fixture
def repo() -> MemoryRepository:
    return MemoryRepository()


@pytest.fixture
def llm() -> FakeLLM:
    return FakeLLM()


@pytest.fixture
async def client(repo, llm):
    settings = Settings(_env_file=None, supabase_url=SUPABASE_URL, supabase_jwt_secret=SECRET)
    app = create_app(settings, repo=repo, llm=llm)
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
            yield http
