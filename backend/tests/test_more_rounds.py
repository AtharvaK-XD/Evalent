"""Case, take-home, reverse, negotiation and group rounds; pressure and company styles; the review
ladder, weekly summary, stories, unfair-score flags, cost, and keeping a copy of your data."""

import random
from datetime import date, timedelta

import pytest

from app import evaluation
from app.domain import InterviewState, InterviewType, LLMCall, utcnow
from app.engine import interview as engine
from app.questions import load_seed_questions, select_questions
from app.services.practice import review_schedule, story_tags
from tests.helpers import ALICE, BOB, auth, events, last
from tests.test_interview_flow import create, post
from tests.test_rounds_and_practice import answer, run_to_end


@pytest.mark.parametrize(
    ("kind", "prefix", "counts"),
    [
        (InterviewType.REVERSE, "reverse-", {15: 3, 30: 4, 45: 5}),
        (InterviewType.NEGOTIATION, "negotiation-", {15: 3, 30: 4, 45: 4}),
    ],
)
def test_fixed_rounds_run_their_steps_in_order(kind, prefix, counts):
    for duration, count in counts.items():
        chosen = select_questions(load_seed_questions(), "Frontend", kind, duration, random.Random(1))
        assert [q.slug for q in chosen] == [f"{prefix}{n}" for n in range(1, count + 1)]


def test_group_discussions_take_a_few_topics_and_case_rounds_have_enough_questions():
    bank = load_seed_questions()
    for duration, count in {15: 2, 30: 3, 45: 4}.items():
        chosen = select_questions(bank, "Campus placement", InterviewType.GROUP, duration, random.Random(2))
        assert len(chosen) == count and {q.qtype for q in chosen} == {"group"}
    for kind in (InterviewType.CASE, InterviewType.TAKEHOME):
        chosen = select_questions(bank, "Data Analyst", kind, 45, random.Random(3))
        assert len(chosen) == 10 and kind.value in {q.qtype for q in chosen}


def test_pressure_allows_a_second_push_back():
    now = utcnow()
    _, state = engine.start(InterviewState(total_questions=6), 45, now)
    pushed = 0
    for _ in range(6):
        _, state = engine.advance(state, now, max_challenges=2)
        move, state = engine.advance(state, now, challenge="a claim", max_challenges=2)
        pushed += move.kind is engine.MoveKind.CHALLENGE
    assert pushed == 2


async def test_a_group_discussion_seats_a_panel_that_answers_back(client, llm):
    interview = await create(client, type="group", interviewer="daniel", duration=15)
    assert len(interview["panel"]) == 2 and "daniel" not in interview["panel"]
    base = f"/interviews/{interview['id']}"
    opening = events((await post(client, f"{base}/start")).text)
    assert "group discussion" in last(opening, "done")["content"]
    topic = events((await post(client, f"{base}/answer", answer("Hi, I'm Ana, a final-year student"))).text)
    assert last(topic, "speaker")["id"] == "daniel" and "Next topic" in last(topic, "done")["content"]
    reply = events(
        (await post(client, f"{base}/answer", answer("I think remote work should be the norm"))).text
    )
    # Someone else at the table answers the candidate's point, as a fellow participant.
    assert last(reply, "speaker")["id"] == interview["panel"][0]
    assert "fellow participant" in llm.requests[-1].messages[-1]["content"]
    assert not llm.assess_requests


async def test_reverse_and_negotiation_rounds_follow_the_candidate(client, llm):
    llm.follow_ups = True
    reverse = await create(client, type="reverse")
    base = f"/interviews/{reverse['id']}"
    await post(client, f"{base}/start")
    assert "reverse interview" in llm.requests[-1].system
    parsed = events((await post(client, f"{base}/answer", answer("What does a normal week look like?"))).text)
    assert "What else would you like to ask?" in last(parsed, "done")["content"]
    assert "answer the candidate's last question" in llm.requests[-1].messages[-1]["content"]
    assert not llm.assess_requests  # no follow-ups: the candidate leads

    offer = await create(client, type="negotiation")
    base = f"/interviews/{offer['id']}"
    await post(client, f"{base}/start")
    parsed = events((await post(client, f"{base}/answer", answer("It has been good, thank you"))).text)
    assert "offer you the role" in last(parsed, "done")["content"]
    assert "recruiter" in llm.requests[-1].system


async def test_pressure_company_and_take_home_reach_the_prompt(client, llm):
    interview = await create(
        client, type="takehome", style="pressure", company="startup", project="A to-do API in FastAPI"
    )
    assert (interview["style"], interview["company"]) == ("pressure", "startup")
    await post(client, f"/interviews/{interview['id']}/start")
    system = llm.requests[-1].system
    assert "Style for this interview: pressure" in system
    assert "preparing for a startup" in system
    assert "take-home assignment the candidate submitted" in system and "A to-do API" in system
    plain = await create(client)
    assert plain["company"] == "any"


def test_the_review_ladder_spaces_out_weak_questions():
    today = date(2026, 12, 10)
    history = {
        "once": [(today - timedelta(days=1), 4)],
        "twice": [(today - timedelta(days=2), 3), (today - timedelta(days=1), 5)],
        "three": [
            (today - timedelta(days=9), 2),
            (today - timedelta(days=8), 4),
            (today - timedelta(days=7), 5),
        ],
        "fixed": [(today - timedelta(days=3), 3), (today - timedelta(days=1), 8)],
        "relapse": [(today - timedelta(days=5), 9), (today, 2)],
    }
    schedule = {r["slug"]: r for r in review_schedule(history, today)}
    assert "fixed" not in schedule
    assert (schedule["once"]["step"], schedule["once"]["due_now"]) == (1, True)
    assert (schedule["twice"]["step"], schedule["twice"]["due"]) == (2, "2026-12-12")
    assert (schedule["three"]["step"], schedule["three"]["due_now"]) == (3, True)
    assert (schedule["relapse"]["step"], schedule["relapse"]["due"]) == (1, "2026-12-11")


async def test_review_and_weekly_summary_after_an_interview(client):
    interview = await create(client, type="technical")
    await run_to_end(client, interview["id"], "Too short")
    await client.get(f"/interviews/{interview['id']}/report", headers=auth())
    review = (await client.get("/practice/review", headers=auth())).json()
    assert review["upcoming"] and all("rubric_points" not in r["question"] for r in review["upcoming"])
    weekly = (await client.get("/practice/weekly", headers=auth())).json()
    assert weekly["this_week"]["interviews"] == 1 and len(weekly["days"]) == 7
    assert weekly["diary"][0]["change"] == "Your first scored interview for this role."
    assert weekly["focus"]
    india = await client.get("/practice/weekly?tz=330", headers=auth())
    assert india.status_code == 200 and len(india.json()["days"]) == 7
    assert (await client.get("/practice/weekly?tz=9999", headers=auth())).status_code == 422


def test_story_themes():
    assert story_tags("I disagreed with my lead about a deadline and we missed it") == [
        "conflict",
        "failure",
        "deadline",
    ]


async def test_stories_are_tagged_matched_and_private(client):
    created = await client.post(
        "/stories",
        json={"title": "The release that broke", "text": "Our team missed a deadline and I owned the fix."},
        headers=auth(),
    )
    assert created.status_code == 201 and "failure" in created.json()["tags"]
    mine = (await client.get("/stories", headers=auth())).json()
    assert len(mine) == 1 and len(mine[0]["fits"]) == 3
    assert all(q["qtype"] == "behavioural" for q in mine[0]["fits"])
    # A story about a failure and a deadline is matched to questions on those themes first.
    assert mine[0]["fits"][0]["topic"] in {"failure", "ownership", "feedback", "delivery", "prioritisation"}
    assert (await client.get("/stories", headers=auth(BOB))).json() == []
    story_id = mine[0]["id"]
    assert (await client.delete(f"/stories/{story_id}", headers=auth(BOB))).status_code == 404
    assert (await client.delete(f"/stories/{story_id}", headers=auth())).status_code == 200
    assert (await client.get("/stories", headers=auth())).json() == []


async def test_unfair_scores_can_join_the_scoring_test(client, tmp_path, monkeypatch):
    # Never touch the real sample answers or flagged file.
    monkeypatch.setattr(evaluation, "FLAGGED", tmp_path / "flagged.jsonl")
    answers = tmp_path / "answers.jsonl"
    answers.write_bytes(evaluation.ANSWERS.read_bytes())
    monkeypatch.setattr(evaluation, "ANSWERS", answers)
    interview = await create(client, type="technical")
    await run_to_end(client, interview["id"], "Caching with a time to live")
    base = f"/interviews/{interview['id']}"
    assert (
        await client.post(f"{base}/flags", json={"question_number": 40}, headers=auth())
    ).status_code == 404
    flagged = await client.post(
        f"{base}/flags", json={"question_number": 2, "note": "Too harsh"}, headers=auth()
    )
    assert flagged.status_code == 201
    assert (
        await client.post(f"{base}/flags", json={"question_number": 2}, headers=auth(BOB))
    ).status_code == 404
    report = (await client.get(f"{base}/report", headers=auth())).json()
    assert report["flagged"] == [2] and report["cost_usd"] is None and report["model_calls"] == 0

    flags = (await client.get("/admin/flags", headers=auth())).json()
    assert flags[0]["answer"] == "Caching with a time to live" and flags[0]["note"] == "Too harsh"
    added = await client.post("/admin/eval/add", json={"id": flags[0]["id"]}, headers=auth())
    assert added.status_code == 200
    items = (await client.get("/admin/eval", headers=auth())).json()["items"]
    assert [i for i in items if i["flagged"]][0]["human_score"] is None
    labels = await client.post("/admin/eval/labels", json={"labels": {flags[0]["id"]: 6}}, headers=auth())
    assert labels.status_code == 200
    assert evaluation.load(evaluation.FLAGGED)[0]["human_score"] == 6


async def test_cost_and_spending(client, repo):
    interview = await create(client)
    await run_to_end(client, interview["id"])
    for cost in (0.01, 0.02):
        await repo.log_llm_call(
            LLMCall(
                purpose="interviewer",
                model="claude",
                status="ok",
                latency_ms=10,
                interview_id=interview["id"],
                user_id=ALICE,
                cost_usd=cost,
            )
        )
    report = (await client.get(f"/interviews/{interview['id']}/report", headers=auth())).json()
    assert (report["cost_usd"], report["model_calls"]) == (0.03, 2)
    spending = (await client.get("/me/spending", headers=auth())).json()
    assert spending["this_month_usd"] == 0.03 and spending["per_interview_usd"] == 0.03
    assert (await client.get("/me/spending", headers=auth(BOB))).json()["model_calls"] == 0


async def test_export_and_delete_include_stories_and_flags(client, repo):
    interview = await create(client)
    await run_to_end(client, interview["id"], "My only answer")
    await client.post("/stories", json={"title": "A story", "text": "I led a small team."}, headers=auth())
    await client.post(f"/interviews/{interview['id']}/flags", json={"question_number": 1}, headers=auth())
    export = (await client.get("/me/export", headers=auth())).json()
    saved = export["interviews"][0]
    assert saved["report"] is not None and saved["transcript"][1]["from"] == "you"
    assert "directive" not in str(saved) and export["stories"][0]["title"] == "A story"
    assert (await client.get("/me/export", headers=auth(BOB))).json()["interviews"] == []
    await client.delete("/me/data", headers=auth())
    assert not repo.stories and not repo.flags
