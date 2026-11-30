"""Application factory. Run with:  uvicorn app.main:create_app --factory"""

import logging
from contextlib import asynccontextmanager

import anthropic
import httpx
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.auth import TokenVerifier
from app.config import Settings
from app.guardrails import install_log_scrubbing
from app.llm.anthropic_llm import AnthropicLLM
from app.llm.base import LLM, LLMError
from app.questions import load_seed_questions
from app.repos.base import Repository
from app.repos.postgres import PostgresRepository, create_pool
from app.retrieval import LocalEmbedder, VoyageEmbedder
from app.routers import extras, interviews, practice, voice
from app.services.interviews import ConflictError, InterviewService, LimitError, NotFoundError
from app.services.practice import PracticeService
from app.voice import VoiceService


def create_app(
    settings: Settings | None = None,
    repo: Repository | None = None,
    llm: LLM | None = None,
    http: httpx.AsyncClient | None = None,
) -> FastAPI:
    """Pass repo and llm to run without Supabase or Claude (tests and the demo).

    http is the client used for Simli and ElevenLabs; tests pass a mocked one.
    """
    settings = settings or Settings()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    install_log_scrubbing()
    # Checked first so a missing .env is reported by name.
    if repo is None or llm is None:
        settings.require_for_server()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        pool = client = None
        voice_http = http or httpx.AsyncClient()
        app.state.voice = VoiceService(settings, voice_http)
        app.state.http = voice_http
        repository, model = repo, llm
        if repository is None:
            pool = await create_pool(settings.database_url)
            repository = PostgresRepository(pool)
        if model is None:
            # max_retries=0: AnthropicLLM does its own single retry.
            client = anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key, max_retries=0, timeout=60.0)
            model = AnthropicLLM(client, settings, repository.log_llm_call)
        await repository.upsert_questions(load_seed_questions())
        embedder = (
            VoyageEmbedder(settings.voyage_api_key, voice_http)
            if settings.voyage_api_key
            else LocalEmbedder()
        )
        app.state.service = InterviewService(repository, model, embedder, settings.daily_interview_limit)
        app.state.practice = PracticeService(repository, embedder)
        try:
            yield
        finally:
            if http is None:
                await voice_http.aclose()
            if client is not None:
                await client.close()
            if pool is not None:
                await pool.close()

    app = FastAPI(title="Evalent", lifespan=lifespan)
    app.state.verifier = TokenVerifier(settings.supabase_url, settings.supabase_jwt_secret)
    # The admin page is open in tests and the local demo; otherwise only for ADMIN_EMAILS.
    app.state.open_admin = repo is not None
    app.state.admin_emails = {e.strip().lower() for e in settings.admin_emails.split(",") if e.strip()}
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
        expose_headers=["X-Sample-Rate"],
    )

    @app.exception_handler(NotFoundError)
    async def not_found(_: Request, __: NotFoundError) -> JSONResponse:
        return JSONResponse({"detail": "Interview not found"}, status_code=404)

    @app.exception_handler(ConflictError)
    async def conflict(_: Request, error: ConflictError) -> JSONResponse:
        return JSONResponse({"detail": str(error)}, status_code=409)

    @app.exception_handler(LimitError)
    async def limited(_: Request, error: LimitError) -> JSONResponse:
        return JSONResponse({"detail": str(error)}, status_code=429)

    @app.exception_handler(LLMError)
    async def model_unavailable(_: Request, __: LLMError) -> JSONResponse:
        return JSONResponse(
            {"detail": "The feedback could not be written just now. Try again."}, status_code=503
        )

    @app.get("/health")
    async def health() -> dict:
        return {"status": "ok"}

    app.include_router(interviews.router)
    app.include_router(voice.router)
    app.include_router(extras.router)
    app.include_router(practice.router)
    return app
