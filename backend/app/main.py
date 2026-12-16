"""Application factory. Run with:  uvicorn app.main:create_app --factory"""

import asyncio
import logging
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.accounts import AccountService, AccountStore, AuthFailure, Mailer, SmtpMailer
from app.auth import TokenVerifier
from app.config import Settings
from app.guardrails import install_log_scrubbing
from app.llm.base import LLM, LLMError
from app.llm.gemini_llm import GeminiLLM
from app.questions import load_seed_questions
from app.repos.accounts import MemoryAccounts, PostgresAccounts
from app.repos.base import Repository
from app.repos.postgres import PostgresRepository, create_pool
from app.retrieval import GeminiEmbedder, LocalEmbedder, VoyageEmbedder
from app.routers import auth, extras, interviews, practice, voice
from app.services.interviews import ConflictError, InterviewService, LimitError, NotFoundError
from app.services.practice import PracticeService
from app.voice import VoiceService


class StartOnFirstRequest:
    """Makes sure the app has started before it answers.

    Uvicorn starts the app through its lifespan; a serverless host such as Vercel may not, so
    the first request starts it instead.
    """

    def __init__(self, app, start) -> None:
        self.app, self.start = app, start

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] == "http":
            await self.start()
        await self.app(scope, receive, send)


def create_app(
    settings: Settings | None = None,
    repo: Repository | None = None,
    llm: LLM | None = None,
    http: httpx.AsyncClient | None = None,
    accounts: AccountStore | None = None,
    mailer: Mailer | None = None,
) -> FastAPI:
    """Pass repo and llm to run without a database or model (tests and the demo).

    http is the client used for Gemini, Simli and ElevenLabs; tests pass a mocked one. accounts
    and mailer default to Postgres and SMTP, or to memory when repo is given.
    """
    settings = settings or Settings()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    install_log_scrubbing()
    # Checked first so a missing setting is reported by name.
    if repo is None or llm is None:
        settings.require_for_server()

    resources: dict = {}
    started = asyncio.Event()
    starting: list[asyncio.Lock] = []

    async def start() -> None:
        if started.is_set():
            return
        if not starting:
            starting.append(asyncio.Lock())
        async with starting[0]:
            if started.is_set():
                return
            await _start()
            started.set()

    async def _start() -> None:
        shared_http = http or httpx.AsyncClient()
        resources["http"] = shared_http
        app.state.voice = VoiceService(settings, shared_http)
        app.state.http = shared_http
        repository, model, store = repo, llm, accounts
        if repository is None:
            pool = await create_pool(settings.database_url)
            resources["pool"] = pool
            repository = PostgresRepository(pool)
            store = store or PostgresAccounts(pool)
        store = store or MemoryAccounts()
        if model is None:
            if settings.provider == "gemini":
                model = GeminiLLM(shared_http, settings, repository.log_llm_call)
            else:
                import anthropic

                from app.llm.anthropic_llm import AnthropicLLM

                # max_retries=0: AnthropicLLM does its own single retry.
                client = anthropic.AsyncAnthropic(
                    api_key=settings.anthropic_api_key, max_retries=0, timeout=60.0
                )
                resources["anthropic"] = client
                model = AnthropicLLM(client, settings, repository.log_llm_call)
        await repository.upsert_questions(load_seed_questions())
        if settings.gemini_api_key:
            embedder = GeminiEmbedder(settings.gemini_api_key, shared_http, settings.gemini_embedding_model)
        elif settings.voyage_api_key:
            embedder = VoyageEmbedder(settings.voyage_api_key, shared_http)
        else:
            embedder = LocalEmbedder()
        app.state.service = InterviewService(repository, model, embedder, settings.daily_interview_limit)
        app.state.practice = PracticeService(repository, embedder)
        app.state.accounts = AccountService(store, settings.auth_secret, mailer or SmtpMailer(settings))

    async def stop() -> None:
        if http is None and "http" in resources:
            await resources["http"].aclose()
        if "anthropic" in resources:
            await resources["anthropic"].close()
        if "pool" in resources:
            await resources["pool"].close()
        resources.clear()
        started.clear()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        await start()
        try:
            yield
        finally:
            await stop()

    app = FastAPI(title="Evalent", lifespan=lifespan)
    app.state.verifier = TokenVerifier(settings.auth_secret)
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
    app.add_middleware(StartOnFirstRequest, start=start)

    @app.exception_handler(AuthFailure)
    async def auth_failed(_: Request, error: AuthFailure) -> JSONResponse:
        return JSONResponse({"detail": str(error)}, status_code=error.status)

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

    app.include_router(auth.router)
    app.include_router(interviews.router)
    app.include_router(voice.router)
    app.include_router(extras.router)
    app.include_router(practice.router)
    return app
