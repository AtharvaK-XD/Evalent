"""The one place the app calls Claude: streaming, retry once, refusals and call logging."""

import base64
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable

import anthropic

from app.config import Settings, cost_usd
from app.domain import LLMCall
from app.llm.base import (
    AnswerAssessment,
    AssessRequest,
    Completed,
    DocumentRequest,
    LLMError,
    ReplyEvent,
    ReplyRequest,
    ReportDraft,
    ReportRequest,
    Reset,
    TextDelta,
)

logger = logging.getLogger(__name__)

FALLBACK_BETA = "server-side-fallback-2026-07-01"
MAX_ATTEMPTS = 2

Recorder = Callable[[LLMCall], Awaitable[None]]


def _is_retryable(error: Exception) -> bool:
    if isinstance(error, anthropic.APIStatusError):
        return error.status_code in (408, 409, 429) or error.status_code >= 500
    return True


class AnthropicLLM:
    def __init__(self, client: anthropic.AsyncAnthropic, settings: Settings, record: Recorder) -> None:
        self.client = client
        self.settings = settings
        self.record = record
        self.use_fallbacks = True

    def _params(self, request: ReplyRequest, use_fallbacks: bool) -> dict:
        params: dict = {
            "model": self.settings.interviewer_model,
            "max_tokens": self.settings.interviewer_max_tokens,
            "system": [{"type": "text", "text": request.system, "cache_control": {"type": "ephemeral"}}],
            "messages": request.messages,
            # Caches the conversation so far, which only ever grows.
            "cache_control": {"type": "ephemeral"},
            "output_config": {"effort": self.settings.interviewer_effort},
        }
        if self.settings.interviewer_thinking == "between_tools":
            params["thinking"] = {"type": "between_tools"}
        if use_fallbacks:
            params["betas"] = [FALLBACK_BETA]
            params["fallbacks"] = "default"
        return params

    async def stream_reply(self, request: ReplyRequest) -> AsyncIterator[ReplyEvent]:
        attempt = 0
        use_fallbacks = self.use_fallbacks
        while True:
            attempt += 1
            started = time.perf_counter()
            first_token_ms: int | None = None
            params = self._params(request, use_fallbacks)
            try:
                async with self.client.beta.messages.stream(**params) as stream:
                    async for text in stream.text_stream:
                        if first_token_ms is None:
                            first_token_ms = _elapsed_ms(started)
                        yield TextDelta(text)
                    message = await stream.get_final_message()
            except anthropic.BadRequestError as error:
                await self._log(request, params["model"], "error", started, first_token_ms)
                # If the API will not accept fallbacks with this request shape, go without.
                if use_fallbacks:
                    logger.warning("Request rejected with fallbacks enabled, retrying without: %s", error)
                    use_fallbacks = False
                    attempt -= 1
                    continue
                raise LLMError("The model rejected the request", retryable=False) from error
            except Exception as error:  # network drops mid-stream are not all APIError
                logger.warning("Claude call failed (attempt %d): %s", attempt, error)
                await self._log(request, params["model"], "error", started, first_token_ms)
                if attempt >= MAX_ATTEMPTS or not _is_retryable(error):
                    raise LLMError("The model is unavailable", retryable=_is_retryable(error)) from error
                if first_token_ms is not None:
                    yield Reset()
                continue

            reply = "".join(block.text for block in message.content if block.type == "text").strip()
            status = "refusal" if message.stop_reason == "refusal" else "ok" if reply else "empty"
            await self._log(request, message.model, status, started, first_token_ms, message.usage)
            if status == "ok":
                # Remember only once going without fallbacks has actually worked.
                self.use_fallbacks = use_fallbacks
                yield Completed(reply)
                return
            if first_token_ms is not None:
                yield Reset()
            if status == "refusal":
                raise LLMError("The model declined to answer", retryable=False)
            if attempt >= MAX_ATTEMPTS:
                raise LLMError("The model returned no text")

    async def write_report(self, request: ReportRequest) -> ReportDraft:
        """One structured call: per-question scores, strengths, improvements, topics."""
        use_fallbacks = self.use_fallbacks
        for attempt in range(1, MAX_ATTEMPTS + 1):
            started = time.perf_counter()
            params: dict = {
                "model": self.settings.report_model,
                "max_tokens": 16000,
                "system": request.system,
                "messages": [{"role": "user", "content": request.prompt}],
                "output_format": ReportDraft,
                "output_config": {"effort": self.settings.report_effort},
            }
            if use_fallbacks:
                params["betas"] = [FALLBACK_BETA]
                params["fallbacks"] = "default"
            try:
                message = await self.client.beta.messages.parse(**params)
            except anthropic.BadRequestError as error:
                await self._log(request, params["model"], "error", started, None)
                if use_fallbacks:
                    logger.warning("Report request rejected with fallbacks, retrying without: %s", error)
                    use_fallbacks = False
                    continue
                raise LLMError("The model rejected the report request", retryable=False) from error
            except Exception as error:
                logger.warning("Report call failed (attempt %d): %s", attempt, error)
                await self._log(request, params["model"], "error", started, None)
                if attempt >= MAX_ATTEMPTS or not _is_retryable(error):
                    raise LLMError("The model is unavailable", retryable=_is_retryable(error)) from error
                continue
            if message.stop_reason == "refusal":
                await self._log(request, message.model, "refusal", started, None, message.usage)
                raise LLMError("The model declined to write the report", retryable=False)
            draft = message.parsed_output
            await self._log(request, message.model, "ok" if draft else "empty", started, None, message.usage)
            if draft is not None:
                return draft
        raise LLMError("The model returned no report")

    async def assess_answer(self, request: AssessRequest) -> AnswerAssessment:
        """A quick structured judgement of one answer, made before the interviewer's next move."""
        started = time.perf_counter()
        params: dict = {
            "model": self.settings.assess_model,
            "max_tokens": 1500,
            "system": request.system,
            "messages": [{"role": "user", "content": request.prompt}],
            "output_format": AnswerAssessment,
        }
        try:
            message = await self.client.beta.messages.parse(**params)
        except Exception as error:
            await self._log(request, params["model"], "error", started, None)
            raise LLMError("The answer check failed", retryable=_is_retryable(error)) from error
        if message.stop_reason == "refusal" or message.parsed_output is None:
            await self._log(
                request,
                message.model,
                "refusal" if message.stop_reason == "refusal" else "empty",
                started,
                None,
                message.usage,
            )
            raise LLMError("The answer check returned nothing", retryable=False)
        await self._log(request, message.model, "ok", started, None, message.usage)
        return message.parsed_output

    async def read_document(self, request: DocumentRequest) -> str:
        """Copies a resume PDF out as plain text (Claude reads PDFs directly)."""
        started = time.perf_counter()
        model = self.settings.assess_model
        content = [
            {
                "type": "document",
                "source": {
                    "type": "base64",
                    "media_type": request.media_type,
                    "data": base64.b64encode(request.data).decode("ascii"),
                },
            },
            {
                "type": "text",
                "text": "Copy this resume out as plain text. Keep its sections, roles, dates, projects and "
                "skills; leave out contact details (phone, email, address). Reply with the text only.",
            },
        ]
        try:
            message = await self.client.messages.create(
                model=model, max_tokens=4000, messages=[{"role": "user", "content": content}]
            )
        except Exception as error:
            await self._log(request, model, "error", started, None)
            raise LLMError("The resume could not be read", retryable=_is_retryable(error)) from error
        await self._log(request, message.model, message.stop_reason or "ok", started, None, message.usage)
        text = "".join(block.text for block in message.content if block.type == "text").strip()
        if not text:
            raise LLMError("The resume came back empty", retryable=False)
        return text

    async def _log(self, request, model, status, started, first_token_ms, usage=None) -> None:
        tokens = {
            "input_tokens": getattr(usage, "input_tokens", 0) or 0,
            "output_tokens": getattr(usage, "output_tokens", 0) or 0,
            "cache_read_input_tokens": getattr(usage, "cache_read_input_tokens", 0) or 0,
            "cache_creation_input_tokens": getattr(usage, "cache_creation_input_tokens", 0) or 0,
        }
        call = LLMCall(
            purpose=request.purpose,
            model=model,
            status=status,
            latency_ms=_elapsed_ms(started),
            ttft_ms=first_token_ms,
            interview_id=request.interview_id,
            user_id=request.user_id,
            cost_usd=cost_usd(
                model,
                tokens["input_tokens"],
                tokens["output_tokens"],
                tokens["cache_read_input_tokens"],
                tokens["cache_creation_input_tokens"],
            )
            if usage is not None
            else None,
            **tokens,
        )
        logger.info(
            "llm %s %s %s ttft=%sms total=%sms", call.purpose, model, status, first_token_ms, call.latency_ms
        )
        try:
            await self.record(call)
        except Exception:  # telemetry must never break an interview
            logger.exception("Could not record llm call")


def _elapsed_ms(started: float) -> int:
    return int((time.perf_counter() - started) * 1000)
