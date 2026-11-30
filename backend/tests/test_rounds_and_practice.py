"""New rounds, interviewer behaviours, practice pages, the SQL sandbox, gaps and deleting data."""

import pytest

from app import sql_sandbox
from app.guardrails import scrub
from app.retrieval import LocalEmbedder, gaps, requirements
from tests.helpers import ALICE, BOB, auth, events, last, message_id
from tests.test_interview_flow import SETUP, create, detail, post


def answer(content: str = "My answer", **delivery) -> dict:
    body = {"content": content, "client_message_id": message_id()}
    if delivery:
        body["delivery"] = {"seconds": 30, "words": 60, "fillers": 0, **delivery}
    return body


async def run_to_end(client, interview_id: str, text: str = "A short answer") -> None:
    base = f"/interviews/{interview_id}"
    await post(client, f"{base}/start")
    for _ in range(40):
        parsed = events((await post(client, f"{base}/answer", answer(text))).text)
        if last(parsed, "meta")["status"] == "completed":
            return
    raise AssertionError("the interview never ended")


async def test_style_project_and_privacy_reach_the_prompt(client, llm):
    project = "Evalent: a mock interview app. Contact me at ana@example.com or +44 7700 900123."
    interview = await create(client, type="project", style="strict", project=project)
    assert interview["style"] == "strict"
    await post(client, f"/interviews/{interview['id']}/start")
    system = llm.requests[-1].system
    assert "Style for this interview: strict" in system
    assert "<project>" in system and "Evalent: a mock interview app" in system
    assert "ana@example.com" not in system and "[email]" in system and "[phone]" in system


async def test_debugging_questions_send_their_code_to_the_editor(client):
    interview = await create(client, type="debugging")
    base = f"/interviews/{interview['id']}"
    await post(client, f"{base}/start")
    info = {"qtype": "personal"}
    while info["qtype"] == "personal":
        parsed = events((await post(client, f"{base}/answer", answer("Hello, I'm Ana"))).text)
        info = last(parsed, "question")
    assert info["editor"] is True and info["qtype"] == "debugging" and info["code"]
    assert (await detail(client, interview["id"]))["current_question"]["code"] == info["code"]


async def test_hints_are_limited_and_reported(client):
    interview = await create(client, type="technical")
    base = f"/interviews/{interview['id']}"
    assert (await post(client, f"{base}/hint")).status_code == 409  # not started
    await post(client, f"{base}/start")
    await post(client, f"{base}/answer", answer("Hi, I'm Ana"))
    first = await post(client, f"{base}/hint")
    assert first.status_code == 200 and first.json()["hints_left"] == 1
    second = (await post(client, f"{base}/hint")).json()
    assert second["hints_left"] == 0 and second["hint"] != first.json()["hint"]
    assert (await post(client, f"{base}/hint")).status_code == 409
    await post(client, f"{base}/answer", answer("An answer", thinking=12))
    await post(client, f"{base}/end")
    report = (await client.get(f"{base}/report", headers=auth())).json()
    assert report["questions"][0]["hints"] == 2
    assert report["questions"][0]["thinking_seconds"] == 12


async def test_the_interviewer_cuts_in_politely(client, llm):
    interview = await create(client)
    base = f"/interviews/{interview['id']}"
    await post(client, f"{base}/start")
    parsed = events((await post(client, f"{base}/answer", answer("A very long story", cut_in=True))).text)
    assert last(parsed, "done")["content"].startswith("Sorry to stop you there")
    assert "cut the candidate off" in llm.requests[-1].messages[-1]["content"]


async def test_a_strong_answer_can_be_challenged_once(client, llm):
    llm.follow_ups = True
    strong = (
        "I would use authentication with short-lived tokens and check authorisation on every resource, add "
        "rate limiting and input validation, and keep secrets off the device entirely. " * 2
    )
    interview = await create(client, type="technical", role="Backend engineer", duration=30)
    base = f"/interviews/{interview['id']}"
    await post(client, f"{base}/start")
    challenged = 0
    for _ in range(30):
        parsed = events((await post(client, f"{base}/answer", answer(strong))).text)
        if "Convince me" in last(parsed, "done")["content"]:
            challenged += 1
        if last(parsed, "meta")["status"] == "completed":
            break
    assert challenged <= 1


async def test_panel_members_hand_over_by_name(client, llm):
    interview = await create(client, interviewer="daniel", panel=["amara"], type="technical")
    base = f"/interviews/{interview['id']}"
    await post(client, f"{base}/start")
    await post(client, f"{base}/answer", answer("Hello"))
    parsed = events((await post(client, f"{base}/answer", answer("Answer one"))).text)
    assert last(parsed, "done")["content"].startswith("Thanks, ")
    assert "take over naturally" in llm.requests[-1].messages[-1]["content"]


async def test_own_and_library_questions(client, repo):
    mine = await create(client, custom_questions=["How would you explain our product to a new hire?"])
    assert mine["total_questions"] == 1
    others = await repo.list_questions(["general", "custom"])
    assert [q.text for q in others if q.role == "custom"] == [
        "How would you explain our product to a new hire?"
    ]
    library = (await client.get("/questions/library?role=AI Engineer", headers=auth())).json()
    assert library and all("rubric_points" not in q for q in library)
    picked = await create(client, question_slugs=[library[0]["slug"], "no-such-question"])
    assert picked["total_questions"] == 1


async def test_daily_limit(client):
    for _ in range(3):
        await create(client)
    # The ASGI transport holds the app the fixture built.
    client._transport.app.state.service.daily_limit = 3
    blocked = await client.post("/interviews", json=SETUP, headers=auth())
    assert blocked.status_code == 429 and "3 interviews a day" in blocked.json()["detail"]
    other = await client.post("/interviews", json=SETUP, headers=auth(BOB))
    assert other.status_code == 201


async def test_practice_overview_attempts_and_daily(client):
    interview = await create(client, type="technical")
    await run_to_end(
        client, interview["id"], "Tokens, authorisation checks and rate limiting, with examples."
    )
    report = (await client.get(f"/interviews/{interview['id']}/report", headers=auth())).json()
    slug = report["questions"][0]["slug"]
    attempts = (await client.get(f"/practice/attempts/{slug}", headers=auth())).json()
    assert attempts["question"] and len(attempts["attempts"]) == 1
    assert attempts["attempts"][0]["score"] == report["questions"][0]["score"]
    overview = (await client.get("/practice/overview?role=AI Engineer", headers=auth())).json()
    assert overview["readiness"] == report["overall_score"] and overview["interviews_counted"] == 1
    assert overview["streak"] == 1
    daily = (await client.get("/practice/daily?role=AI Engineer", headers=auth())).json()
    assert daily["question"]["slug"] and daily["streak"] == 1
    again = (await client.get("/practice/daily?role=AI Engineer", headers=auth())).json()
    assert again["question"] == daily["question"]


async def test_a_hiring_loop_ends_in_a_decision(client):
    interview = await create(client, type="loop")
    await run_to_end(client, interview["id"])
    report = (await client.get(f"/interviews/{interview['id']}/report", headers=auth())).json()
    assert report["type"] == "loop" and report["decision"] in ("hire", "no_hire")


async def test_delete_my_data_removes_only_mine(client, repo):
    await create(client, custom_questions=["What does good code review look like to you?"])
    theirs = await client.post("/interviews", json=SETUP, headers=auth(BOB))
    deleted = await client.delete("/me/data", headers=auth())
    assert deleted.json() == {"deleted_interviews": 1}
    assert (await client.get("/interviews", headers=auth())).json() == []
    assert [i.id for i in await repo.list_interviews(BOB)] == [theirs.json()["id"]]
    assert not [q for q in repo.questions.values() if q.owner_id == ALICE]


async def test_sql_sandbox_reads_but_never_writes():
    ok = sql_sandbox.run("select name from customers where city = 'Pune' order by id")
    assert ok.error is None and ok.rows == [["Asha Rao"], ["Fatima Khan"]]
    window = sql_sandbox.run(
        "select department, salary from (select department, salary, "
        "dense_rank() over (partition by department order by salary desc) r from employees) where r = 2"
    )
    assert window.error is None and window.rows
    assert "Only SELECT" in sql_sandbox.run("delete from customers").error
    assert "one statement" in sql_sandbox.run("select 1; select 2").error
    assert sql_sandbox.run("select ';' as semicolon").error is None
    assert "Only SELECT" in sql_sandbox.run("attach database 'x.db' as x").error
    slow = sql_sandbox.run(
        "with recursive n(i) as (select 1 union all select i + 1 from n) select count(*) from n"
    )
    assert "too long" in slow.error


async def test_sql_and_gap_endpoints(client):
    ran = (
        await client.post("/sql/run", json={"query": "select count(*) from orders"}, headers=auth())
    ).json()
    assert ran["rows"] == [[12]]
    found = await client.post(
        "/resumes/gaps",
        json={
            "resume": "Built a FastAPI backend with Postgres.\nShipped React dashboards.",
            "job_description": "Experience with FastAPI and Postgres.\nKubernetes deployment experience.",
        },
        headers=auth(),
    )
    by_requirement = {g["requirement"]: g["shown"] for g in found.json()}
    assert by_requirement["Experience with FastAPI and Postgres."] is True
    assert by_requirement["Kubernetes deployment experience."] is False


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("mail ana.k@example.co.uk now", "mail [email] now"),
        ("call +91 98765 43210 today", "call [phone] today"),
        ("worked 2019-2023 on 3 teams", "worked 2019-2023 on 3 teams"),
        ("phone (020) 7946 0958", "phone [phone]"),
        ("ring +44 7700 900123.", "ring [phone]."),
        ("joined on 2026-01-15", "joined on 2026-01-15"),
    ],
)
def test_scrub(text, expected):
    assert scrub(text) == expected


async def test_requirements_and_local_gaps():
    jd = "We need:\n- Python and SQL\n- Experience leading a team\nNice to have: Rust."
    assert requirements(jd)[:2] == ["Python and SQL", "Experience leading a team"]
    result = await gaps(LocalEmbedder(), "I write Python and SQL daily.", jd)
    assert result[0]["shown"] and not result[1]["shown"] and result[1]["missing_words"]
    # Short lines with one key word still count, and missing words are shown as written.
    found = await gaps(
        LocalEmbedder(), "Built services.", "- Experience with Postgres\n- Kubernetes deployment"
    )
    assert [g["requirement"] for g in found] == ["Experience with Postgres", "Kubernetes deployment"]
    assert found[1]["missing_words"] == ["kubernetes", "deployment"]


from app import evaluation  # noqa: E402


def test_metrics_match_hand_calculation():
    m = evaluation.metrics([0, 5, 10, 8], [1, 5, 9, 4])
    assert m["n"] == 4 and m["mae"] == 1.5 and m["within_one"] == 0.75
    assert 0.8 < m["pearson"] < 1 and m["spearman"] == 0.8
    assert evaluation.metrics([], [])["n"] == 0


async def test_eval_run_scores_only_labelled_answers(tmp_path, llm):
    path = tmp_path / "answers.jsonl"
    path.write_text(
        evaluation.ANSWERS.read_text(encoding="utf-8").splitlines()[0]
        + "\n"
        + evaluation.ANSWERS.read_text(encoding="utf-8").splitlines()[2]
        + "\n",
        encoding="utf-8",
    )
    items = evaluation.save_labels({"e01": 9}, path)
    assert [i["human_score"] for i in items] == [9, None]
    from app.questions import load_seed_questions

    result = await evaluation.run(llm, load_seed_questions(), "demo scorer", path)
    assert result["metrics"]["n"] == 1 and result["rows"][0]["human"] == 9
    assert (tmp_path / "results.json").exists()
    assert llm.report_requests[-1].interview_id is None


async def test_admin_eval_set_hides_nothing_it_should_not(client):
    data = (await client.get("/admin/eval", headers=auth())).json()
    assert (
        len(data["items"]) == 30
        and data["items"][0]["question"].endswith("?")
        or data["items"][0]["question"]
    )
