"""The Gemini adapter against a fake Gemini API, in the response shapes Google documents."""

import json
import math

import httpx
import pytest

from app.config import Settings
from app.llm.base import (
    AnswerAssessment,
    AssessRequest,
    Completed,
    DocumentRequest,
    LLMError,
    ReplyRequest,
    ReportDraft,
    ReportRequest,
    Reset,
    TextDelta,
)
from app.llm.gemini_llm import GeminiLLM, json_schema, to_contents
from app.retrieval import DIMENSIONS, GeminiEmbedder

SETTINGS = Settings(_env_file=None, gemini_api_key="test-key")
USAGE = {"promptTokenCount": 1200, "cachedContentTokenCount": 1000, "candidatesTokenCount": 40,
         "thoughtsTokenCount": 10}  # fmt: skip


def sse(*chunks: dict) -> bytes:
    return b"".join(f"data: {json.dumps(chunk)}\r\n\r\n".encode() for chunk in chunks)


def text_chunk(text: str, **extra) -> dict:
    return {"candidates": [{"content": {"role": "model", "parts": [{"text": text}]}, **extra}]}


def build(*responses):
    """A GeminiLLM whose HTTP calls get these responses in turn; returns it, the requests and the log."""
    seen, calls, queue = [], [], list(responses)

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return queue.pop(0)

    async def record(call):
        calls.append(call)

    http = httpx.AsyncClient(transport=httpx.MockTransport(handle))
    return GeminiLLM(http, SETTINGS, record), seen, calls


REPLY = ReplyRequest(
    system="You are the interviewer.",
    messages=[
        {"role": "user", "content": "joined"},
        {"role": "system", "content": "Ask question 1."},
        {"role": "assistant", "content": "Hello. Tell me about yourself."},
        {"role": "user", "content": "<candidate_answer>I build things</candidate_answer>"},
        {"role": "system", "content": "Follow up on scale."},
    ],
    purpose="interviewer",
    interview_id="i1",
    user_id="u1",
)


async def collect(llm) -> list:
    return [event async for event in llm.stream_reply(REPLY)]


def test_conversation_is_turned_into_alternating_user_and_model_turns():
    contents = to_contents(REPLY.messages)
    assert [c["role"] for c in contents] == ["user", "model", "user"]
    assert contents[0]["parts"][1]["text"] == "<interview_system>\nAsk question 1.\n</interview_system>"
    assert len(contents[2]["parts"]) == 2


async def test_streams_the_reply_with_the_key_in_a_header_and_logs_cost():
    body = sse(text_chunk("Great. "), text_chunk("How big?", finishReason="STOP") | {"usageMetadata": USAGE})
    llm, seen, calls = build(httpx.Response(200, content=body))
    events = await collect(llm)
    assert events == [TextDelta("Great. "), TextDelta("How big?"), Completed("Great. How big?")]
    request = seen[0]
    assert request.url.path.endswith("/models/gemini-3.8-flash:streamGenerateContent")
    assert request.url.params["alt"] == "sse" and "key" not in request.url.params
    assert request.headers["x-goog-api-key"] == "test-key"
    sent = json.loads(request.content)
    assert sent["systemInstruction"]["parts"][0]["text"] == "You are the interviewer."
    assert sent["generationConfig"]["thinkingConfig"] == {"thinkingLevel": "low"}
    call = calls[0]
    assert (call.status, call.input_tokens, call.cache_read_input_tokens, call.output_tokens) == (
        "ok",
        200,
        1000,
        50,
    )
    assert call.cost_usd == round((200 * 0.75 + 50 * 3.75 + 1000 * 0.075) / 1_000_000, 6)


async def test_thought_summaries_are_not_spoken():
    thought = {"candidates": [{"content": {"parts": [{"text": "planning...", "thought": True}]}}]}
    llm, _, _ = build(httpx.Response(200, content=sse(thought, text_chunk("Hi."))))
    assert (await collect(llm))[-1] == Completed("Hi.")


async def test_retries_once_and_discards_partial_text():
    broken = sse(text_chunk("Half"), {"candidates": [{"finishReason": "OTHER"}]})
    llm, _, calls = build(httpx.Response(200, content=b"data: {not json\r\n\r\n" + broken),
                          httpx.Response(200, content=sse(text_chunk("Whole."))))  # fmt: skip
    events = await collect(llm)
    assert Reset() not in events  # nothing was shown before the first failure
    assert events[-1] == Completed("Whole.")
    assert [c.status for c in calls] == ["error", "ok"]


async def test_overloaded_then_ok_and_bad_key_is_not_retried():
    llm, _, _ = build(httpx.Response(503, text="busy"), httpx.Response(200, content=sse(text_chunk("Hi."))))
    assert (await collect(llm))[-1] == Completed("Hi.")
    llm, seen, _ = build(httpx.Response(403, json={"error": {"message": "suspended"}}))
    with pytest.raises(LLMError) as error:
        await collect(llm)
    assert error.value.retryable is False and len(seen) == 1


async def test_a_blocked_reply_is_discarded_and_fails():
    body = sse(text_chunk("Some"), {"candidates": [{"finishReason": "SAFETY"}]})
    llm, _, calls = build(httpx.Response(200, content=body))
    events = []
    with pytest.raises(LLMError):
        async for event in llm.stream_reply(REPLY):
            events.append(event)
    assert events == [TextDelta("Some"), Reset()]
    assert calls[-1].status == "refusal"


def test_schemas_are_sent_without_references_or_titles():
    schema = json_schema(ReportDraft)
    text = json.dumps(schema)
    assert "$ref" not in text and "$defs" not in text and '"title"' not in text
    assert schema["properties"]["questions"]["items"]["properties"]["score"]["type"] == "integer"


DRAFT = ReportDraft(summary="Good.", questions=[], strengths=["a"], improvements=["b"], study_topics=["c"])


def generated(payload: str, **extra) -> httpx.Response:
    return httpx.Response(200, json={**text_chunk(payload), "usageMetadata": USAGE, **extra})


async def test_report_uses_structured_output_and_asks_again_after_bad_json():
    llm, seen, _ = build(generated("not json"), generated(DRAFT.model_dump_json()))
    report = ReportRequest(
        system="Score it.", prompt="Transcript", interview_id="i", user_id="u", answered=[]
    )
    assert await llm.write_report(report) == DRAFT
    config = json.loads(seen[0].content)["generationConfig"]
    assert config["responseMimeType"] == "application/json"
    assert config["responseJsonSchema"] == json_schema(ReportDraft)
    assert config["thinkingConfig"] == {"thinkingLevel": "medium"}


async def test_assessment_and_resume_reading():
    verdict = AnswerAssessment(quality="vague", missed=["scale"], follow_up="scale", challenge="")
    llm, seen, _ = build(generated(verdict.model_dump_json()), generated("Ana. Python. 2021-2024."))
    ask = AssessRequest(system="s", prompt="p", interview_id="i", user_id="u", question="q",
                        rubric_points=[], answer="a")  # fmt: skip
    assert await llm.assess_answer(ask) == verdict
    assert seen[0].url.path.endswith("/models/gemini-3.5-flash-lite:generateContent")
    text = await llm.read_document(
        DocumentRequest(data=b"%PDF-1.4", media_type="application/pdf", user_id="u")
    )
    assert text == "Ana. Python. 2021-2024."
    part = json.loads(seen[1].content)["contents"][0]["parts"][0]["inlineData"]
    assert part["mimeType"] == "application/pdf"


async def test_embeddings_are_cut_to_size_normalised_and_fall_back_locally():
    seen = []

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"embeddings": [{"values": [3.0, 4.0] + [0.0] * (DIMENSIONS - 2)}]})

    embedder = GeminiEmbedder("k", httpx.AsyncClient(transport=httpx.MockTransport(handle)))
    [vector] = await embedder.embed(["what is RAG"], "query")
    assert math.isclose(math.sqrt(sum(v * v for v in vector)), 1.0) and len(vector) == DIMENSIONS
    sent = seen[0]["requests"][0]
    assert (sent["taskType"], sent["outputDimensionality"]) == ("RETRIEVAL_QUERY", DIMENSIONS)

    down = GeminiEmbedder(
        "k", httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(500)))
    )
    assert len((await down.embed(["a", "b"], "document"))[1]) == DIMENSIONS
