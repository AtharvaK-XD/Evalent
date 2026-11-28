"""The Claude wrapper, tested against a stand-in client (no network)."""

from types import SimpleNamespace

import anthropic
import httpx2
import pytest

from app.config import Settings
from app.llm.anthropic_llm import AnthropicLLM
from app.llm.base import Completed, LLMError, ReplyRequest, ReportDraft, ReportRequest, Reset, TextDelta

REQUEST = ReplyRequest(
    system="s",
    messages=[{"role": "user", "content": "hi"}],
    purpose="interviewer",
    interview_id="i",
    user_id="u",
)


def status_error(cls, code: int):
    response = httpx2.Response(code, request=httpx2.Request("POST", "https://api.test"))
    return cls("boom", response=response, body=None)


class FakeStream:
    """One scripted attempt: some text, then either a final message or an error."""

    def __init__(self, chunks=(), error=None, stop_reason="end_turn", enter_error=None):
        self.chunks, self.error, self.stop_reason = list(chunks), error, stop_reason
        self.enter_error = enter_error

    async def __aenter__(self):
        if self.enter_error:
            raise self.enter_error
        return self

    async def __aexit__(self, *_):
        return False

    @property
    async def text_stream(self):
        for chunk in self.chunks:
            yield chunk
        if self.error:
            raise self.error

    async def get_final_message(self):
        text = "".join(self.chunks)
        return SimpleNamespace(
            model="claude-sonnet-5-5",
            stop_reason=self.stop_reason,
            content=[SimpleNamespace(type="text", text=text)] if text else [],
            usage=SimpleNamespace(
                input_tokens=1000,
                output_tokens=100,
                cache_read_input_tokens=2000,
                cache_creation_input_tokens=0,
            ),
        )


def build(*attempts):
    calls, recorded = [], []
    queue = list(attempts)

    def stream(**params):
        calls.append(params)
        return queue.pop(0)

    async def record(call):
        recorded.append(call)

    client = SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(stream=stream)))
    llm = AnthropicLLM(client, Settings(_env_file=None), record)
    return llm, calls, recorded


async def collect(llm):
    return [event async for event in llm.stream_reply(REQUEST)]


async def test_success_streams_and_logs_cost():
    llm, calls, recorded = build(FakeStream(["Hello ", "there"]))
    assert await collect(llm) == [TextDelta("Hello "), TextDelta("there"), Completed("Hello there")]
    assert calls[0]["model"] == "claude-sonnet-5-5"
    assert calls[0]["fallbacks"] == "default"
    assert calls[0]["output_config"] == {"effort": "low"}
    assert "thinking" not in calls[0]
    [call] = recorded
    # 1000 x $2 + 100 x $10 + 2000 x $0.10, per million
    assert call.cost_usd == pytest.approx(0.0032)
    assert call.status == "ok" and call.ttft_ms is not None


async def test_retries_once_and_discards_partial_text():
    dropped = FakeStream(["Hel"], error=ConnectionError("dropped"))
    llm, calls, recorded = build(dropped, FakeStream(["Hello"]))
    assert await collect(llm) == [TextDelta("Hel"), Reset(), TextDelta("Hello"), Completed("Hello")]
    assert [c.status for c in recorded] == ["error", "ok"]


async def test_gives_up_after_the_second_failure():
    error = status_error(anthropic.InternalServerError, 529)
    llm, calls, _ = build(FakeStream(enter_error=error), FakeStream(enter_error=error))
    with pytest.raises(LLMError) as raised:
        await collect(llm)
    assert raised.value.retryable and len(calls) == 2


async def test_auth_errors_are_not_retried():
    error = status_error(anthropic.AuthenticationError, 401)
    llm, calls, _ = build(FakeStream(enter_error=error))
    with pytest.raises(LLMError) as raised:
        await collect(llm)
    assert not raised.value.retryable and len(calls) == 1


async def test_refusal_discards_text_and_fails():
    llm, _, recorded = build(FakeStream(["partial"], stop_reason="refusal"))
    seen = []
    with pytest.raises(LLMError):
        async for event in llm.stream_reply(REQUEST):
            seen.append(event)
    assert seen == [TextDelta("partial"), Reset()]
    assert recorded[0].status == "refusal"


async def test_drops_fallbacks_if_the_api_rejects_the_request():
    rejected = FakeStream(enter_error=status_error(anthropic.BadRequestError, 400))
    llm, calls, _ = build(rejected, FakeStream(["Fine"]))
    assert (await collect(llm))[-1] == Completed("Fine")
    assert "fallbacks" in calls[0] and "fallbacks" not in calls[1]
    assert llm.use_fallbacks is False


async def test_a_bad_request_for_another_reason_keeps_fallbacks_on():
    rejected = [FakeStream(enter_error=status_error(anthropic.BadRequestError, 400)) for _ in range(2)]
    llm, calls, _ = build(*rejected)
    with pytest.raises(LLMError) as raised:
        await collect(llm)
    assert not raised.value.retryable and len(calls) == 2
    assert llm.use_fallbacks is True


async def test_empty_reply_is_retried():
    llm, calls, _ = build(FakeStream(stop_reason="max_tokens"), FakeStream(["Ok"]))
    assert (await collect(llm))[-1] == Completed("Ok")
    assert len(calls) == 2


REPORT_REQUEST = ReportRequest(system="s", prompt="p", interview_id="i", user_id="u", answered=[])
DRAFT = ReportDraft(summary="ok", questions=[], strengths=[], improvements=[], study_topics=[])


def report_llm(*outcomes):
    """outcomes: a ReportDraft (parsed), "refusal", or an exception to raise."""
    calls, recorded = [], []
    queue = list(outcomes)

    async def parse(**params):
        calls.append(params)
        outcome = queue.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        usage = SimpleNamespace(
            input_tokens=10, output_tokens=5, cache_read_input_tokens=0, cache_creation_input_tokens=0
        )
        refused = outcome == "refusal"
        return SimpleNamespace(
            model="claude-sonnet-5-5",
            stop_reason="refusal" if refused else "end_turn",
            parsed_output=None if refused else outcome,
            usage=usage,
        )

    async def record(call):
        recorded.append(call)

    client = SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(parse=parse)))
    settings = Settings(_env_file=None)
    return AnthropicLLM(client, settings, record), calls, recorded


async def test_report_uses_structured_output_with_fallbacks():
    llm, calls, recorded = report_llm(DRAFT)
    assert await llm.write_report(REPORT_REQUEST) == DRAFT
    assert calls[0]["output_format"] is ReportDraft and calls[0]["fallbacks"] == "default"
    assert calls[0]["model"] == "claude-sonnet-5-5" and recorded[0].purpose == "report"


async def test_report_drops_fallbacks_when_rejected_and_stops_on_refusal():
    llm, calls, _ = report_llm(status_error(anthropic.BadRequestError, 400), DRAFT)
    assert await llm.write_report(REPORT_REQUEST) == DRAFT
    assert "fallbacks" not in calls[1]

    llm, _, _ = report_llm("refusal")
    with pytest.raises(LLMError) as raised:
        await llm.write_report(REPORT_REQUEST)
    assert not raised.value.retryable
