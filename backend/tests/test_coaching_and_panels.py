"""Follow-up questions, panels, resumes, delivery coaching, retrying weak questions, coding rounds
and the admin numbers."""

import base64
import random
from datetime import timedelta

from app.domain import InterviewState, InterviewType, utcnow
from app.engine import interview as engine
from app.questions import load_seed_questions, select_questions
from tests.helpers import auth, events, last
from tests.test_interview_flow import answer_body, create, detail, post
from tests.test_interviewers_and_reports import run_to_the_end

STRONG = "I would chunk the documents, embed them, retrieve the top matches and evaluate answers " * 3


def test_engine_asks_one_follow_up_only_when_there_is_time():
    now = utcnow()
    state = InterviewState(total_questions=5, question_index=1, deadline=now + timedelta(minutes=20))
    move, after = engine.advance(state, now, "a concrete example")
    assert move.kind is engine.MoveKind.FOLLOW_UP and move.question_index == 1 and after.follow_ups == 1
    move, after = engine.advance(after, now, "something else")  # only one per question
    assert move.kind is engine.MoveKind.ASK and after.question_index == 2 and after.follow_ups == 0
    rushed = InterviewState(total_questions=5, question_index=1, deadline=now + timedelta(seconds=90))
    assert engine.advance(rushed, now, "an example")[0].kind is engine.MoveKind.ASK


async def test_vague_answer_gets_a_follow_up_and_the_question_counts_once(client, llm, repo):
    llm.follow_ups = True
    interview = await create(client)
    base = f"/interviews/{interview['id']}"
    await post(client, f"{base}/start")
    await post(client, f"{base}/answer", answer_body("Hi, I'm Sam and I like building things."))
    first = (await detail(client, interview["id"]))["question_number"]
    # The first real question is personal: no follow-up there, even for a short answer.
    await post(client, f"{base}/answer", answer_body("Coffee."))
    second = await detail(client, interview["id"])
    assert second["question_number"] == first + 1
    # A short answer to a technical question earns one follow-up on the same question.
    parsed = events((await post(client, f"{base}/answer", answer_body("Not sure really."))).text)
    assert last(parsed, "meta")["question_number"] == second["question_number"]
    assert "Next move: ask one short follow-up" in llm.requests[-1].messages[-1]["content"]
    assert llm.assess_requests and llm.assess_requests[-1].answer == "Not sure really."
    # Then it moves on, whatever the answer.
    parsed = events((await post(client, f"{base}/answer", answer_body("Still not sure."))).text)
    assert last(parsed, "meta")["question_number"] == second["question_number"] + 1


async def test_panel_takes_turns_and_names_who_speaks(client, llm):
    interview = await create(client, interviewer="daniel", panel=["marcus", "sofia", "daniel"])
    assert interview["panel"] == ["marcus", "sofia"]
    base = f"/interviews/{interview['id']}"
    speakers = [last(events((await post(client, f"{base}/start")).text), "speaker")["id"]]
    for _ in range(3):
        parsed = events((await post(client, f"{base}/answer", answer_body(STRONG))).text)
        speakers.append(last(parsed, "speaker")["id"])
    assert speakers[0] == "daniel"
    assert set(speakers[1:]) == {"daniel", "marcus", "sofia"}
    assert "This is a panel interview" in llm.requests[-1].system
    assert "speaks this turn" in llm.requests[-1].messages[-1]["content"]
    messages = (await detail(client, interview["id"]))["messages"]
    assert [m["speaker"] for m in messages if m["sender"] == "interviewer"] == speakers


async def test_resume_shapes_the_interview(client, llm):
    interview = await create(client, resume="Built a RAG search tool for 2,000 support articles at Acme.")
    assert interview["has_resume"]
    await post(client, f"/interviews/{interview['id']}/start")
    assert "<resume>" in llm.requests[-1].system and "Acme" in llm.requests[-1].system


async def test_resume_files_are_read(client):
    text = base64.b64encode(b"Sam Lee\nData analyst, 3 years").decode()
    response = await post(client, "/resumes/extract", {"filename": "cv.txt", "data": text})
    assert response.status_code == 200 and response.json()["text"].startswith("Sam Lee")
    pdf = base64.b64encode(b"%PDF-1.4 fake").decode()
    response = await post(client, "/resumes/extract", {"filename": "cv.pdf", "data": pdf})
    assert response.status_code == 422 and "Claude key" in response.json()["detail"]
    word = base64.b64encode(b"PK\x03\x04").decode()
    assert (await post(client, "/resumes/extract", {"filename": "cv.docx", "data": word})).status_code == 415


async def test_delivery_is_summarised_in_the_report(client):
    interview = await create(client)
    base = f"/interviews/{interview['id']}"
    await post(client, f"{base}/start")
    for _ in range(interview["total_questions"] + 1):
        body = answer_body(STRONG) | {
            "delivery": {"seconds": 20, "words": 70, "fillers": 4, "filler_words": {"um": 3, "like": 1}}
        }
        await post(client, f"{base}/answer", body)
    report = (await client.get(f"{base}/report", headers=auth())).json()
    delivery = report["delivery"]
    assert delivery["words_per_minute"] == 210 and delivery["fillers_per_minute"] == 12.0
    assert delivery["top_fillers"][0] == ["um", 3 * delivery["answers"]]
    assert any("Slow down" in tip for tip in delivery["tips"])


async def test_retry_weak_questions(client):
    interview = await create(client)
    base = f"/interviews/{interview['id']}"
    assert (await post(client, f"{base}/retry-weak")).status_code == 409  # no feedback yet
    await run_to_the_end(client, interview, ["SKIP", STRONG])
    await client.get(f"{base}/report", headers=auth())
    response = await post(client, f"{base}/retry-weak")
    assert response.status_code == 201
    again = response.json()
    assert again["duration"] == 15 and again["role"] == interview["role"] and again["total_questions"] >= 1


async def test_coding_interviews_use_coding_questions(client, llm):
    chosen = select_questions(
        load_seed_questions(), "Frontend Developer", InterviewType.CODING, 30, random.Random(3)
    )
    assert [q for q in chosen if q.qtype == "coding"]
    assert all(q.qtype in ("coding", "personal") for q in chosen)
    interview = await create(client, type="coding", role="Frontend Developer")
    base = f"/interviews/{interview['id']}"
    await post(client, f"{base}/start")
    body = answer_body("I'd keep a timer and reset it on every call.") | {
        "code": "function debounce(f, ms) {}"
    }
    await post(client, f"{base}/answer", body)
    assert "coding interview" in llm.requests[-1].system
    assert "<code>" in llm.requests[-1].messages[-2]["content"]


async def test_admin_metrics_summarise_model_calls(client, repo):
    from app.domain import LLMCall

    await repo.log_llm_call(
        LLMCall(
            purpose="interviewer",
            model="m",
            status="ok",
            latency_ms=900,
            ttft_ms=400,
            interview_id="a",
            cost_usd=0.01,
        )
    )
    await repo.log_llm_call(LLMCall(purpose="report", model="m", status="ok", latency_ms=5000, cost_usd=0.05))
    metrics = (await client.get("/admin/metrics", headers=auth())).json()
    assert metrics["total"]["calls"] == 2 and metrics["total"]["cost_usd"] == 0.06
    assert metrics["by_purpose"]["interviewer"]["ttft_p50_ms"] == 400
    assert metrics["cost_per_interview_usd"] == 0.06
