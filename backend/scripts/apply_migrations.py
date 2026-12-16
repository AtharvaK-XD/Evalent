"""Apply supabase/migrations/*.sql to the database in DATABASE_URL, once each.

Works on Supabase and on any other Postgres with pgvector (Neon, for example). On a plain
Postgres the first run adds the few Supabase pieces the early migrations refer to.

Usage (from the project folder):
    uv run --project backend python backend/scripts/apply_migrations.py
"""

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import asyncpg  # noqa: E402

from app.config import PROJECT_ROOT, Settings  # noqa: E402

MIGRATIONS = PROJECT_ROOT / "supabase" / "migrations"


# What the early migrations expect from Supabase, for databases that are not Supabase. Accounts
# live in public.users from migration 0007 on; these are never used for anything.
SUPABASE_STAND_INS = """
create schema if not exists auth;
create table if not exists auth.users (
    id uuid primary key,
    email text,
    raw_user_meta_data jsonb,
    created_at timestamptz default now()
);
create or replace function auth.uid() returns uuid language sql stable as 'select null::uuid';
do $$ begin
    create role authenticated nologin;
exception when duplicate_object then null;
end $$;
"""


async def apply(connection: asyncpg.Connection) -> list[str]:
    if await connection.fetchval("select to_regclass('auth.users') is null"):
        await connection.execute(SUPABASE_STAND_INS)
    await connection.execute(
        """
        create table if not exists public.schema_migrations (
            name text primary key,
            applied_at timestamptz not null default now()
        );
        alter table public.schema_migrations enable row level security;
        """
    )
    done = {row["name"] for row in await connection.fetch("select name from public.schema_migrations")}
    applied = []
    for path in sorted(MIGRATIONS.glob("*.sql")):
        if path.name in done:
            continue
        async with connection.transaction():
            await connection.execute(path.read_text(encoding="utf-8"))
            await connection.execute("insert into public.schema_migrations (name) values ($1)", path.name)
        applied.append(path.name)
    return applied


async def main() -> None:
    url = Settings().database_url
    if not url:
        raise SystemExit("DATABASE_URL is empty. Fill it in .env first.")
    connection = await asyncpg.connect(url, statement_cache_size=0)
    try:
        applied = await apply(connection)
    finally:
        await connection.close()
    print("Applied: " + ", ".join(applied) if applied else "Database is already up to date.")


if __name__ == "__main__":
    asyncio.run(main())
