"""Interviewer personalities, memory of earlier interviews, and the written report."""

from tests.helpers import BOB, auth, events, last
from tests.test_interview_flow import answer_body, create, post


async def run_to_the_end(client, interview: dict, answers: list[str]) -> None:
    base = f"/interviews/{interview['id']}"
    await post(client, f"{base}/start")
    for index in range(interview["total_questions"] + 1):
        text = answers[index % len(answers)]
        if text == "SKIP":
            await post(client, f"{base}/skip", {"client_message_id": answer_body()["client_message_id"]})
        else:
            await post(client, f"{base}/answer", answer_body(text))


async def test_each_interviewer_plays_their_own_part(client, llm):
    interview = await create(client, interviewer="sofia")
    assert interview["interviewer"] == "sofia" and not interview["remembers_you"]
    parsed = events((await post(client, f"/interviews/{interview['id']}/start")).text)
    assert "Sofia" in last(parsed, "done")["content"]
    system = llm.requests[-1].system
    assert system.startswith("You are Sofia, product lead and hiring manager")
    assert "spoken aloud" in system


async def test_unknown_interviewer_is_rejected(client):
    response = await client.post(
        "/interviews",
        json={"role": "AI Engineer", "level": "junior", "type": "mixed", "duration": 15, "interviewer": "x"},
        headers=auth(),
    )
    assert response.status_code == 422


async def test_interviewer_can_change_only_before_the_start(client):
    interview = await create(client)
    base = f"/interviews/{interview['id']}"
    changed = await post(client, f"{base}/interviewer", {"interviewer": "arjun"})
    assert changed.status_code == 200 and changed.json()["interviewer"] == "arjun"
    assert (await post(client, f"{base}/interviewer", {"interviewer": "amara"}, user=BOB)).status_code == 404
    await post(client, f"{base}/start")
    assert (await post(client, f"{base}/interviewer", {"interviewer": "amara"})).status_code == 409


async def test_report_scores_every_question_and_is_kept(client, llm):
    interview = await create(client, interviewer="marcus")
    base = f"/interviews/{interview['id']}"
    assert (await client.get(f"{base}/report", headers=auth())).status_code == 409  # not finished yet
    await run_to_the_end(
        client,
        interview,
        [
            "SKIP",
            "I would chunk the documents, embed them, retrieve the top matches and evaluate answers " * 3,
        ],
    )

    response = await client.get(f"{base}/report", headers=auth())
    assert response.status_code == 200, response.text
    report = response.json()
    assert [q["number"] for q in report["questions"]] == list(range(1, interview["total_questions"] + 1))
    skipped = [q for q in report["questions"] if q["skipped"]]
    assert skipped and all(q["score"] == 0 for q in skipped)
    expected = round(sum(q["score"] for q in report["questions"]) * 10 / len(report["questions"]))
    assert report["overall_score"] == expected
    assert report["verdict"] in ("ready", "close", "not_yet")
    # Candidate words reach the scorer only inside their wrapper, and the rubric goes with them.
    request = llm.report_requests[-1]
    assert "<candidate_answer>" in request.prompt and "Rubric points" in request.prompt
    assert request.system.startswith("You are Marcus")

    again = await client.get(f"{base}/report", headers=auth())
    assert again.json() == report and len(llm.report_requests) == 1
    assert (await client.get(f"{base}/report", headers=auth(BOB))).status_code == 404
    history = (await client.get("/interviews", headers=auth())).json()
    assert history[0]["score"] == report["overall_score"]


async def test_report_failure_can_be_retried(client, llm):
    interview = await create(client)
    await run_to_the_end(client, interview, ["An answer"])
    llm.failures = 1
    base = f"/interviews/{interview['id']}"
    assert (await client.get(f"{base}/report", headers=auth())).status_code == 503
    assert (await client.get(f"{base}/report", headers=auth())).status_code == 200


async def test_the_same_interviewer_remembers_you(client, llm, repo):
    first = await create(client, interviewer="daniel")
    await run_to_the_end(client, first, ["My answer about retrieval and evaluation"])
    await client.get(f"/interviews/{first['id']}/report", headers=auth())
    asked_before = {q.id for q in await repo.get_interview_questions(first["id"])}

    other = await create(client, interviewer="amara")
    assert not other["remembers_you"]

    second = await create(client, interviewer="daniel")
    assert second["remembers_you"]
    parsed = events((await post(client, f"/interviews/{second['id']}/start")).text)
    assert "again" in last(parsed, "done")["content"].lower()
    system = llm.requests[-1].system
    assert "You have interviewed this candidate before" in system
    assert "overall score was" in system
    # New questions where the bank allows it.
    asked_now = {q.id for q in await repo.get_interview_questions(second["id"])}
    assert len(asked_now - asked_before) >= len(asked_now) // 2

    # Switching interviewer in the waiting room switches the memory too.
    switched = (
        await post(client, f"/interviews/{other['id']}/interviewer", {"interviewer": "daniel"})
    ).json()
    assert switched["remembers_you"]
