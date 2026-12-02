"""The real migration and PostgresRepository against a throwaway Postgres (PGlite).

Supabase's auth schema and roles are stubbed. Skipped if Node or tools/pgtest
packages are missing.
"""

import shutil
import socket
import subprocess

import pytest

from app.config import PROJECT_ROOT
from app.domain import (
    Interview,
    InterviewState,
    InterviewType,
    Level,
    LLMCall,
    Message,
    ScoreFlag,
    Sender,
    Status,
    Story,
    utcnow,
)
from app.questions import load_seed_questions
from app.repos.postgres import PostgresRepository, create_pool
from scripts.apply_migrations import apply
from tests.helpers import ALICE, BOB

PGTEST = PROJECT_ROOT / "tools" / "pgtest"

SUPABASE_STUB = """
create role anon;
create role authenticated;
create schema auth;
create table auth.users (id uuid primary key, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
"""


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@pytest.fixture(scope="module")
def database_url():
    node = shutil.which("node")
    if not node or not (PGTEST / "node_modules").exists():
        pytest.skip("Run `npm install` in tools/pgtest to enable database tests")
    port = _free_port()
    process = subprocess.Popen(
        [node, str(PGTEST / "server.mjs"), str(port)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert process.stdout.readline().strip() == "READY", "test Postgres did not start"
        yield f"postgresql://postgres:postgres@127.0.0.1:{port}/postgres?sslmode=disable"
    finally:
        process.kill()
        process.wait(timeout=15)


async def test_migration_repository_and_row_level_security(database_url):
    # One test, one connection: PGlite is a single database session.
    pool = await create_pool(database_url, min_size=1, max_size=1)
    try:
        async with pool.acquire() as connection:
            await connection.execute(SUPABASE_STUB)
            assert await apply(connection) == [
                "0001_init.sql",
                "0002_personal_questions.sql",
                "0003_interviewers_and_reports.sql",
                "0004_resume_panel_coaching.sql",
                "0005_rounds_practice.sql",
                "0006_more_rounds_stories_flags.sql",
            ]
            assert await apply(connection) == []
            await connection.execute(
                "insert into auth.users values ($1, $2), ($3, null)", ALICE, {"full_name": "Alice"}, BOB
            )
            profiles = await connection.fetch("select name from public.profiles order by name nulls last")
            assert [row["name"] for row in profiles] == ["Alice", None]

        repo = PostgresRepository(pool)
        seed = load_seed_questions()
        await repo.upsert_questions(seed)
        await repo.upsert_questions(load_seed_questions())  # new ids, same slugs
        bank = await repo.list_questions(["ai_engineer", "general"])
        assert len(bank) == sum(q.role in ("ai_engineer", "general") for q in seed)
        assert {q.id for q in bank} <= {q.id for q in seed}

        chosen = [bank[3], bank[1]]
        interview = Interview(
            user_id=ALICE,
            role="AI Engineer",
            level=Level.MID,
            type=InterviewType.MIXED,
            duration=30,
            job_description="RAG",
            state=InterviewState(total_questions=2),
        )
        await repo.create_interview(interview, [q.id for q in chosen])
        assert await repo.get_interview_questions(interview.id) == chosen
        assert await repo.get_interview(interview.id, BOB) is None
        assert await repo.get_interview(interview.id, ALICE) == interview
        assert await repo.list_interviews(BOB) == []

        interview.status = Status.IN_PROGRESS
        interview.started_at = utcnow()
        interview.state = InterviewState(total_questions=2, question_index=0, deadline=utcnow())
        greeting = Message(interview.id, Sender.INTERVIEWER, "Hello", -1, directive="Open")
        await repo.commit_turn(interview, greeting)
        reply = Message(interview.id, Sender.CANDIDATE, "Hi", 0, client_message_id="client-0001")
        await repo.add_message(reply)
        assert await repo.list_messages(interview.id) == [greeting, reply]
        assert await repo.get_interview(interview.id, ALICE) == interview
        with pytest.raises(Exception, match="duplicate key"):
            await repo.add_message(
                Message(interview.id, Sender.CANDIDATE, "Again", 0, client_message_id="client-0001")
            )

        await repo.log_llm_call(
            LLMCall("interviewer", "claude-sonnet-5-5", "ok", 900, interview.id, ALICE, cost_usd=0.0032)
        )
        assert float(await pool.fetchval("select cost_usd from public.llm_calls")) == 0.0032
        assert [c.cost_usd for c in await repo.list_llm_calls_for(interview_id=interview.id)] == [0.0032]
        assert await repo.list_llm_calls_for(user_id=BOB) == []

        # Prepared stories and unfair-score flags belong to one person; a second flag replaces the first.
        story = Story(user_id=ALICE, title="Outage", text="I owned the fix.", tags=["ownership"])
        await repo.save_story(story)
        assert [s.title for s in await repo.list_stories(ALICE)] == ["Outage"]
        assert await repo.delete_story(BOB, story.id) is False
        await repo.save_flag(ScoreFlag(user_id=ALICE, interview_id=interview.id, question_number=1, score=3))
        await repo.save_flag(
            ScoreFlag(user_id=ALICE, interview_id=interview.id, question_number=1, score=3, note="Harsh")
        )
        assert [f.note for f in await repo.list_flags(interview_id=interview.id)] == ["Harsh"]
        assert await repo.list_flags(user_id=BOB) == []

        # What a browser holding Bob's or Alice's token can do directly.
        async with pool.acquire() as connection:
            await connection.execute("set role authenticated")
            for user, expected in ((BOB, 0), (ALICE, 1)):
                await connection.execute("select set_config('request.jwt.claim.sub', $1, false)", user)
                assert await connection.fetchval("select count(*) from public.interviews") == expected
                assert await connection.fetchval("select count(*) from public.messages") == expected * 2
                assert await connection.fetchval("select count(*) from public.stories") == expected
                assert await connection.fetchval("select count(*) from public.score_flags") == expected
                # Rubrics and telemetry are never readable.
                assert await connection.fetchval("select count(*) from public.questions") == 0
                assert await connection.fetchval("select count(*) from public.llm_calls") == 0
            # Nothing is writable, including the admin flag.
            await connection.execute("update public.profiles set is_admin = true")
            await connection.execute("delete from public.interviews")
            with pytest.raises(Exception, match="row-level security"):
                await connection.execute(
                    "insert into public.messages (interview_id, sender, content, question_index) "
                    "values ($1, 'candidate', 'forged', 0)",
                    interview.id,
                )
            await connection.execute("reset role")
            assert await connection.fetchval("select count(*) from public.interviews") == 1
            assert await connection.fetchval("select count(*) from public.profiles where is_admin") == 0
    finally:
        # PGlite never answers a graceful goodbye, so drop the connections.
        pool.terminate()
