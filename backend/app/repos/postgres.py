"""Supabase Postgres repository.

The backend connects with a privileged role, so every user-facing query filters by
user_id itself. Row Level Security protects direct access from the browser.
"""

import json

import asyncpg

from app.domain import (
    Interview,
    InterviewState,
    InterviewType,
    Level,
    LLMCall,
    Message,
    Question,
    Report,
    ScoreFlag,
    Sender,
    Status,
    Story,
)


async def _init_connection(connection: asyncpg.Connection) -> None:
    await connection.set_type_codec("jsonb", encoder=json.dumps, decoder=json.loads, schema="pg_catalog")


async def create_pool(database_url: str, min_size: int = 1, max_size: int = 5) -> asyncpg.Pool:
    # statement_cache_size=0 keeps asyncpg compatible with Supabase's connection poolers.
    return await asyncpg.create_pool(
        database_url,
        min_size=min_size,
        max_size=max_size,
        init=_init_connection,
        statement_cache_size=0,
    )


def _question(row: asyncpg.Record) -> Question:
    return Question(
        id=str(row["id"]),
        slug=row["slug"],
        role=row["role"],
        level=row["level"],
        topic=row["topic"],
        qtype=row["qtype"],
        difficulty=row["difficulty"],
        text=row["text"],
        rubric_points=row["rubric_points"],
        code=row.get("code"),
        owner_id=str(row["owner_id"]) if row.get("owner_id") else None,
    )


def _interview(row: asyncpg.Record) -> Interview:
    return Interview(
        id=str(row["id"]),
        user_id=str(row["user_id"]),
        role=row["role"],
        level=Level(row["level"]),
        type=InterviewType(row["type"]),
        duration=row["duration"],
        job_description=row["job_description"],
        interviewer=row["interviewer"],
        memory=row["memory"],
        resume=row["resume"],
        panel=list(row["panel"] or []),
        options=dict(row.get("options") or {}),
        status=Status(row["status"]),
        state=InterviewState.from_dict(row["state"]),
        started_at=row["started_at"],
        ended_at=row["ended_at"],
        created_at=row["created_at"],
    )


def _llm_call(row: asyncpg.Record) -> LLMCall:
    return LLMCall(
        purpose=row["purpose"],
        model=row["model"],
        status=row["status"],
        latency_ms=row["latency_ms"],
        interview_id=str(row["interview_id"]) if row["interview_id"] else None,
        user_id=str(row["user_id"]) if row["user_id"] else None,
        input_tokens=row["input_tokens"],
        output_tokens=row["output_tokens"],
        cache_read_input_tokens=row["cache_read_input_tokens"],
        cache_creation_input_tokens=row["cache_creation_input_tokens"],
        ttft_ms=row["ttft_ms"],
        cost_usd=float(row["cost_usd"]) if row["cost_usd"] is not None else None,
        created_at=row["created_at"],
    )


def _story(row: asyncpg.Record) -> Story:
    return Story(
        id=str(row["id"]),
        user_id=str(row["user_id"]),
        title=row["title"],
        text=row["text"],
        tags=list(row["tags"] or []),
        created_at=row["created_at"],
    )


def _flag(row: asyncpg.Record) -> ScoreFlag:
    return ScoreFlag(
        id=str(row["id"]),
        user_id=str(row["user_id"]),
        interview_id=str(row["interview_id"]),
        question_number=row["question_number"],
        score=row["score"],
        note=row["note"],
        created_at=row["created_at"],
    )


def _message(row: asyncpg.Record) -> Message:
    return Message(
        id=str(row["id"]),
        interview_id=str(row["interview_id"]),
        sender=Sender(row["sender"]),
        content=row["content"],
        question_index=row["question_index"],
        answer_label=row["answer_label"],
        directive=row["directive"],
        client_message_id=row["client_message_id"],
        delivery=row["delivery"],
        speaker=row["speaker"],
        created_at=row["created_at"],
    )


class PostgresRepository:
    def __init__(self, pool: asyncpg.Pool) -> None:
        self.pool = pool

    async def upsert_questions(self, questions: list[Question]) -> None:
        await self.pool.executemany(
            """
            insert into public.questions
                (id, slug, role, level, topic, qtype, difficulty, text, rubric_points, code, owner_id)
            values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            on conflict (slug) do update set
                role = excluded.role, level = excluded.level, topic = excluded.topic,
                qtype = excluded.qtype, difficulty = excluded.difficulty, text = excluded.text,
                rubric_points = excluded.rubric_points, code = excluded.code
            """,
            [
                (
                    q.id,
                    q.slug,
                    q.role,
                    q.level,
                    q.topic,
                    q.qtype,
                    q.difficulty,
                    q.text,
                    q.rubric_points,
                    q.code,
                    q.owner_id,
                )
                for q in questions
            ],
        )

    async def questions_by_slugs(self, slugs: list[str]) -> list[Question]:
        rows = await self.pool.fetch("select * from public.questions where slug = any($1::text[])", slugs)
        by_slug = {row["slug"]: _question(row) for row in rows}
        return [by_slug[s] for s in slugs if s in by_slug]

    async def delete_user_data(self, user_id: str) -> int:
        async with self.pool.acquire() as connection, connection.transaction():
            deleted = await connection.fetchval(
                "with gone as (delete from public.interviews where user_id = $1 returning 1) "
                "select count(*) from gone",
                user_id,
            )
            await connection.execute("delete from public.stories where user_id = $1", user_id)
            await connection.execute("delete from public.score_flags where user_id = $1", user_id)
            await connection.execute(
                """
                delete from public.questions q where q.owner_id = $1
                and not exists (select 1 from public.interview_questions iq where iq.question_id = q.id)
                """,
                user_id,
            )
        return int(deleted or 0)

    async def list_questions(self, roles: list[str]) -> list[Question]:
        rows = await self.pool.fetch(
            "select * from public.questions where role = any($1::text[]) order by slug", roles
        )
        return [_question(row) for row in rows]

    async def create_interview(self, interview: Interview, question_ids: list[str]) -> None:
        async with self.pool.acquire() as connection, connection.transaction():
            await connection.execute(
                """
                insert into public.interviews
                    (id, user_id, role, level, type, duration, job_description, status, state, created_at,
                     interviewer, memory, resume, panel, options)
                values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
                """,
                interview.id,
                interview.user_id,
                interview.role,
                interview.level.value,
                interview.type.value,
                interview.duration,
                interview.job_description,
                interview.status.value,
                interview.state.to_dict(),
                interview.created_at,
                interview.interviewer,
                interview.memory,
                interview.resume,
                interview.panel,
                interview.options,
            )
            await connection.executemany(
                """
                insert into public.interview_questions (interview_id, question_id, order_index)
                values ($1, $2, $3)
                """,
                [(interview.id, question_id, index) for index, question_id in enumerate(question_ids)],
            )

    async def get_interview(self, interview_id: str, user_id: str) -> Interview | None:
        row = await self.pool.fetchrow(
            "select * from public.interviews where id = $1 and user_id = $2", interview_id, user_id
        )
        return _interview(row) if row else None

    async def list_interviews(self, user_id: str) -> list[Interview]:
        rows = await self.pool.fetch(
            "select * from public.interviews where user_id = $1 order by created_at desc limit 100", user_id
        )
        return [_interview(row) for row in rows]

    async def get_interview_questions(self, interview_id: str) -> list[Question]:
        rows = await self.pool.fetch(
            """
            select q.* from public.interview_questions iq
            join public.questions q on q.id = iq.question_id
            where iq.interview_id = $1
            order by iq.order_index
            """,
            interview_id,
        )
        return [_question(row) for row in rows]

    async def list_messages(self, interview_id: str) -> list[Message]:
        rows = await self.pool.fetch(
            "select * from public.messages where interview_id = $1 order by seq", interview_id
        )
        return [_message(row) for row in rows]

    async def add_message(self, message: Message) -> None:
        async with self.pool.acquire() as connection:
            await self._insert_message(connection, message)

    async def update_interview(self, interview: Interview) -> None:
        async with self.pool.acquire() as connection:
            await self._update_interview(connection, interview)

    async def commit_turn(self, interview: Interview, message: Message) -> None:
        async with self.pool.acquire() as connection, connection.transaction():
            await self._insert_message(connection, message)
            await self._update_interview(connection, interview)

    async def log_llm_call(self, call: LLMCall) -> None:
        await self.pool.execute(
            """
            insert into public.llm_calls
                (interview_id, user_id, purpose, model, status, input_tokens, output_tokens,
                 cache_read_input_tokens, cache_creation_input_tokens, latency_ms, ttft_ms, cost_usd)
            values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::double precision)
            """,
            call.interview_id,
            call.user_id,
            call.purpose,
            call.model,
            call.status,
            call.input_tokens,
            call.output_tokens,
            call.cache_read_input_tokens,
            call.cache_creation_input_tokens,
            call.latency_ms,
            call.ttft_ms,
            call.cost_usd,
        )

    async def list_llm_calls(self, limit: int = 500) -> list[LLMCall]:
        rows = await self.pool.fetch(
            "select * from public.llm_calls order by created_at desc limit $1", limit
        )
        return [_llm_call(row) for row in rows]

    async def list_llm_calls_for(
        self, interview_id: str | None = None, user_id: str | None = None
    ) -> list[LLMCall]:
        rows = await self.pool.fetch(
            """
            select * from public.llm_calls
            where ($1::uuid is null or interview_id = $1::uuid) and ($2::uuid is null or user_id = $2::uuid)
            order by created_at desc limit 2000
            """,
            interview_id,
            user_id,
        )
        return [_llm_call(row) for row in rows]

    async def save_story(self, story: Story) -> None:
        await self.pool.execute(
            """
            insert into public.stories (id, user_id, title, text, tags, created_at)
            values ($1, $2, $3, $4, $5, $6)
            on conflict (id) do update set title = excluded.title, text = excluded.text, tags = excluded.tags
            """,
            story.id,
            story.user_id,
            story.title,
            story.text,
            story.tags,
            story.created_at,
        )

    async def list_stories(self, user_id: str) -> list[Story]:
        rows = await self.pool.fetch(
            "select * from public.stories where user_id = $1 order by created_at desc limit 200", user_id
        )
        return [_story(row) for row in rows]

    async def delete_story(self, user_id: str, story_id: str) -> bool:
        gone = await self.pool.fetchval(
            "with gone as (delete from public.stories where id = $1 and user_id = $2 returning 1) "
            "select count(*) from gone",
            story_id,
            user_id,
        )
        return bool(gone)

    async def save_flag(self, flag: ScoreFlag) -> None:
        await self.pool.execute(
            """
            insert into public.score_flags
                (id, user_id, interview_id, question_number, score, note, created_at)
            values ($1, $2, $3, $4, $5, $6, $7)
            on conflict (interview_id, question_number) do update
                set note = excluded.note, score = excluded.score, created_at = excluded.created_at
            """,
            flag.id,
            flag.user_id,
            flag.interview_id,
            flag.question_number,
            flag.score,
            flag.note,
            flag.created_at,
        )

    async def list_flags(
        self, user_id: str | None = None, interview_id: str | None = None
    ) -> list[ScoreFlag]:
        rows = await self.pool.fetch(
            """
            select * from public.score_flags
            where ($1::uuid is null or user_id = $1::uuid) and ($2::uuid is null or interview_id = $2::uuid)
            order by created_at desc limit 500
            """,
            user_id,
            interview_id,
        )
        return [_flag(row) for row in rows]

    async def save_report(self, report: Report) -> None:
        await self.pool.execute(
            """
            insert into public.reports
                (interview_id, overall_score, hire_signal, summary, per_question, strengths,
                 improvements, study_topics, created_at)
            values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            on conflict (interview_id) do nothing
            """,
            report.interview_id,
            report.overall_score,
            report.verdict,
            report.summary,
            report.questions,
            report.strengths,
            report.improvements,
            report.study_topics,
            report.created_at,
        )

    async def get_report(self, interview_id: str) -> Report | None:
        row = await self.pool.fetchrow("select * from public.reports where interview_id = $1", interview_id)
        if row is None:
            return None
        return Report(
            interview_id=str(row["interview_id"]),
            overall_score=row["overall_score"],
            verdict=row["hire_signal"],
            summary=row["summary"] or "",
            questions=row["per_question"] or [],
            strengths=row["strengths"] or [],
            improvements=row["improvements"] or [],
            study_topics=row["study_topics"] or [],
            created_at=row["created_at"],
        )

    async def report_scores(self, interview_ids: list[str]) -> dict[str, int]:
        if not interview_ids:
            return {}
        rows = await self.pool.fetch(
            "select interview_id, overall_score from public.reports where interview_id = any($1::uuid[])",
            interview_ids,
        )
        return {str(row["interview_id"]): row["overall_score"] for row in rows}

    @staticmethod
    async def _insert_message(connection: asyncpg.Connection, message: Message) -> None:
        await connection.execute(
            """
            insert into public.messages
                (id, interview_id, sender, content, question_index, answer_label, directive,
                 client_message_id, created_at, delivery, speaker)
            values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            """,
            message.id,
            message.interview_id,
            message.sender.value,
            message.content,
            message.question_index,
            message.answer_label,
            message.directive,
            message.client_message_id,
            message.created_at,
            message.delivery,
            message.speaker,
        )

    @staticmethod
    async def _update_interview(connection: asyncpg.Connection, interview: Interview) -> None:
        await connection.execute(
            """
            update public.interviews
            set status = $3, state = $4, started_at = $5, ended_at = $6, interviewer = $7, memory = $8
            where id = $1 and user_id = $2
            """,
            interview.id,
            interview.user_id,
            interview.status.value,
            interview.state.to_dict(),
            interview.started_at,
            interview.ended_at,
            interview.interviewer,
            interview.memory,
        )
