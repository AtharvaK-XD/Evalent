"""The app's calls to Google Gemini over its REST API: streaming, retry once, refusals and call logging.

It talks to generateContent directly with httpx, so no Google SDK is needed. The key is sent in
the x-goog-api-key header, never in the address.
"""

import base64
import json
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import TypeVar

import httpx
from pydantic import BaseModel, ValidationError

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

BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
MAX_ATTEMPTS = 2
# Reasons Gemini gives when it will not answer.
BLOCKED = {"SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION", "IMAGE_SAFETY"}

Recorder = Callable[[LLMCall], Awaitable[None]]
Model = TypeVar("Model", bound=BaseModel)


class _Failed(Exception):
    def __init__(self, message: str, retryable: bool) -> None:
        super().__init__(message)
        self.retryable = retryable


def to_contents(messages: list[dict]) -> list[dict]:
    """Our conversation in Gemini's shape: only "user" and "model" turns, alternating.

    Mid-conversation system messages (the interviewer's instruction for the turn) become user
    text marked as coming from the interview system, so the model never mistakes them for the
    candidate.
    """
    contents: list[dict] = []
    for message in messages:
        text = message["content"] if isinstance(message["content"], str) else _text(message["content"])
        if message["role"] == "system":
            role, text = "user", f"<interview_system>\n{text}\n</interview_system>"
        else:
            role = "model" if message["role"] == "assistant" else "user"
        if contents and contents[-1]["role"] == role:
            contents[-1]["parts"].append({"text": text})
        else:
            contents.append({"role": role, "parts": [{"text": text}]})
    return contents


def _text(blocks: list[dict]) -> str:
    return "\n".join(block.get("text", "") for block in blocks if block.get("type", "text") == "text")


def json_schema(model: type[BaseModel]) -> dict:
    """The model's JSON schema with $defs written out in place, the simplest form for Gemini."""
    schema = model.model_json_schema()
    defs = schema.pop("$defs", {})

    def expand(node):
        if isinstance(node, dict):
            if "$ref" in node:
                return expand(defs[node["$ref"].rsplit("/", 1)[-1]])
            return {key: expand(value) for key, value in node.items() if key != "title"}
        if isinstance(node, list):
            return [expand(item) for item in node]
        return node

    return expand(schema)


def _reply_text(data: dict) -> str:
    candidates = data.get("candidates") or []
    if not candidates:
        return ""
    parts = (candidates[0].get("content") or {}).get("parts") or []
    # Thought summaries are not part of the reply.
    return "".join(part.get("text", "") for part in parts if not part.get("thought"))


def _blocked(data: dict) -> bool:
    if (data.get("promptFeedback") or {}).get("blockReason"):
        return True
    candidates = data.get("candidates") or []
    return bool(candidates) and candidates[0].get("finishReason") in BLOCKED


def _retryable(status: int) -> bool:
    return status in (408, 409, 429) or status >= 500


class GeminiLLM:
    def __init__(self, http: httpx.AsyncClient, settings: Settings, record: Recorder) -> None:
        self.http = http
        self.settings = settings
        self.record = record

    def _headers(self) -> dict:
        return {"x-goog-api-key": self.settings.gemini_api_key, "Content-Type": "application/json"}

    @staticmethod
    def _config(max_tokens: int, thinking: str, schema: type[BaseModel] | None = None) -> dict:
        config: dict = {"maxOutputTokens": max_tokens}
        if thinking:
            config["thinkingConfig"] = {"thinkingLevel": thinking}
        if schema is not None:
            config["responseMimeType"] = "application/json"
            config["responseJsonSchema"] = json_schema(schema)
        return config

    async def stream_reply(self, request: ReplyRequest) -> AsyncIterator[ReplyEvent]:
        model = self.settings.gemini_interviewer_model
        body = {
            "systemInstruction": {"parts": [{"text": request.system}]},
            "contents": to_contents(request.messages),
            "generationConfig": self._config(
                self.settings.interviewer_max_tokens, self.settings.gemini_interviewer_thinking
            ),
        }
        url = f"{BASE_URL}/models/{model}:streamGenerateContent?alt=sse"
        attempt = 0
        while True:
            attempt += 1
            started = time.perf_counter()
            first_token_ms: int | None = None
            chunks: list[str] = []
            usage: dict | None = None
            blocked = False
            try:
                async with self.http.stream(
                    "POST", url, headers=self._headers(), json=body, timeout=60.0
                ) as response:
                    if response.status_code != 200:
                        detail = (await response.aread()).decode("utf-8", "replace")[:300]
                        raise _Failed(
                            f"HTTP {response.status_code}: {detail}", _retryable(response.status_code)
                        )
                    async for line in response.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        data = json.loads(line[5:].strip() or "{}")
                        usage = data.get("usageMetadata") or usage
                        if _blocked(data):
                            blocked = True
                            break
                        text = _reply_text(data)
                        if text:
                            if first_token_ms is None:
                                first_token_ms = _elapsed_ms(started)
                            chunks.append(text)
                            yield TextDelta(text)
            except (_Failed, httpx.HTTPError, ValueError) as error:
                retryable = error.retryable if isinstance(error, _Failed) else True
                logger.warning("Gemini call failed (attempt %d): %s", attempt, error)
                await self._log(request, model, "error", started, first_token_ms)
                if attempt >= MAX_ATTEMPTS or not retryable:
                    raise LLMError("The model is unavailable", retryable=retryable) from error
                if first_token_ms is not None:
                    yield Reset()
                continue

            reply = "".join(chunks).strip()
            status = "refusal" if blocked else "ok" if reply else "empty"
            await self._log(request, model, status, started, first_token_ms, usage)
            if status == "ok":
                yield Completed(reply)
                return
            if first_token_ms is not None:
                yield Reset()
            if blocked:
                raise LLMError("The model declined to answer", retryable=False)
            if attempt >= MAX_ATTEMPTS:
                raise LLMError("The model returned no text")

    async def _generate(self, request, model: str, body: dict, attempts: int = MAX_ATTEMPTS) -> dict:
        """One generateContent call, retried once on a temporary failure. Logs every attempt."""
        url = f"{BASE_URL}/models/{model}:generateContent"
        for attempt in range(1, attempts + 1):
            started = time.perf_counter()
            try:
                response = await self.http.post(url, headers=self._headers(), json=body, timeout=120.0)
                if response.status_code != 200:
                    raise _Failed(
                        f"HTTP {response.status_code}: {response.text[:300]}",
                        _retryable(response.status_code),
                    )
                data = response.json()
            except (_Failed, httpx.HTTPError, ValueError) as error:
                retryable = error.retryable if isinstance(error, _Failed) else True
                logger.warning("Gemini %s call failed (attempt %d): %s", request.purpose, attempt, error)
                await self._log(request, model, "error", started, None)
                if attempt >= attempts or not retryable:
                    raise LLMError("The model is unavailable", retryable=retryable) from error
                continue
            usage = data.get("usageMetadata")
            if _blocked(data):
                await self._log(request, model, "refusal", started, None, usage)
                raise LLMError("The model declined to answer", retryable=False)
            await self._log(
                request, model, "ok" if _reply_text(data).strip() else "empty", started, None, usage
            )
            return data
        raise LLMError("The model is unavailable")

    async def _structured(
        self, request, model: str, thinking: str, schema: type[Model], tokens: int
    ) -> Model:
        body = {
            "systemInstruction": {"parts": [{"text": request.system}]},
            "contents": [{"role": "user", "parts": [{"text": request.prompt}]}],
            "generationConfig": self._config(tokens, thinking, schema),
        }
        # A reply that does not match the schema is asked for once more.
        for attempt in range(MAX_ATTEMPTS):
            data = await self._generate(request, model, body, attempts=MAX_ATTEMPTS if attempt == 0 else 1)
            try:
                return schema.model_validate_json(_reply_text(data))
            except ValidationError as error:
                logger.warning("Gemini %s output did not match the schema: %s", request.purpose, error)
        raise LLMError(f"The model returned an unusable {request.purpose}")

    async def write_report(self, request: ReportRequest) -> ReportDraft:
        """One structured call: per-question scores, strengths, improvements, topics."""
        return await self._structured(
            request,
            self.settings.gemini_report_model,
            self.settings.gemini_report_thinking,
            ReportDraft,
            16000,
        )

    async def assess_answer(self, request: AssessRequest) -> AnswerAssessment:
        """A quick structured judgement of one answer, made before the interviewer's next move."""
        body = {
            "systemInstruction": {"parts": [{"text": request.system}]},
            "contents": [{"role": "user", "parts": [{"text": request.prompt}]}],
            "generationConfig": self._config(1500, self.settings.gemini_assess_thinking, AnswerAssessment),
        }
        data = await self._generate(request, self.settings.gemini_assess_model, body, attempts=1)
        try:
            return AnswerAssessment.model_validate_json(_reply_text(data))
        except ValidationError as error:
            raise LLMError("The answer check returned nothing", retryable=False) from error

    async def read_document(self, request: DocumentRequest) -> str:
        """Copies a resume PDF out as plain text (Gemini reads PDFs directly)."""
        body = {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {
                            "inlineData": {
                                "mimeType": request.media_type,
                                "data": base64.b64encode(request.data).decode("ascii"),
                            }
                        },
                        {
                            "text": "Copy this resume out as plain text. Keep its sections, roles, dates, "
                            "projects and skills; leave out contact details (phone, email, address). Reply "
                            "with the text only."
                        },
                    ],
                }
            ],
            "generationConfig": self._config(4000, self.settings.gemini_assess_thinking),
        }
        data = await self._generate(request, self.settings.gemini_assess_model, body, attempts=1)
        text = _reply_text(data).strip()
        if not text:
            raise LLMError("The resume came back empty", retryable=False)
        return text

    async def _log(self, request, model, status, started, first_token_ms, usage: dict | None = None) -> None:
        usage = usage or {}
        cached = int(usage.get("cachedContentTokenCount") or 0)
        # Gemini counts cached tokens inside the prompt total and bills thinking as output.
        tokens = {
            "input_tokens": max(0, int(usage.get("promptTokenCount") or 0) - cached),
            "output_tokens": int(usage.get("candidatesTokenCount") or 0)
            + int(usage.get("thoughtsTokenCount") or 0),
            "cache_read_input_tokens": cached,
            "cache_creation_input_tokens": 0,
        }
        call = LLMCall(
            purpose=request.purpose,
            model=model,
            status=status,
            latency_ms=_elapsed_ms(started),
            ttft_ms=first_token_ms,
            interview_id=request.interview_id,
            user_id=request.user_id,
            cost_usd=cost_usd(model, tokens["input_tokens"], tokens["output_tokens"], cached, 0)
            if usage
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
