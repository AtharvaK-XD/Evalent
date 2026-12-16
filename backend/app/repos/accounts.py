"""Where accounts, sessions and reset codes are kept: in memory (tests, demo) or in Postgres."""

from dataclasses import replace
from datetime import datetime

import asyncpg

from app.accounts import ResetCode, User


class MemoryAccounts:
    def __init__(self) -> None:
        self.users: dict[str, User] = {}  # by id
        self.sessions: dict[str, tuple[str, datetime]] = {}  # token hash -> (user id, expiry)
        self.resets: dict[str, ResetCode] = {}  # by user id

    async def create_user(self, user: User) -> bool:
        if await self.user_by_email(user.email):
            return False
        self.users[user.id] = replace(user)
        return True

    async def user_by_email(self, email: str) -> User | None:
        found = next((u for u in self.users.values() if u.email == email), None)
        return replace(found) if found else None

    async def user_by_id(self, user_id: str) -> User | None:
        found = self.users.get(user_id)
        return replace(found) if found else None

    async def save_login_state(self, user_id: str, failed_logins: int, locked_until: datetime | None) -> None:
        if user_id in self.users:
            self.users[user_id] = replace(
                self.users[user_id], failed_logins=failed_logins, locked_until=locked_until
            )

    async def set_password(self, user_id: str, password_hash: str) -> None:
        if user_id in self.users:
            self.users[user_id] = replace(
                self.users[user_id], password_hash=password_hash, failed_logins=0, locked_until=None
            )

    async def add_session(self, token_hash: str, user_id: str, expires_at: datetime) -> None:
        self.sessions[token_hash] = (user_id, expires_at)

    async def take_session(self, token_hash: str) -> tuple[str, datetime] | None:
        return self.sessions.pop(token_hash, None)

    async def delete_sessions(self, user_id: str) -> None:
        self.sessions = {k: v for k, v in self.sessions.items() if v[0] != user_id}

    async def put_reset(self, reset: ResetCode) -> None:
        self.resets[reset.user_id] = replace(reset)

    async def get_reset(self, user_id: str) -> ResetCode | None:
        found = self.resets.get(user_id)
        return replace(found) if found else None

    async def count_reset_attempt(self, user_id: str) -> None:
        if user_id in self.resets:
            self.resets[user_id].attempts += 1

    async def delete_reset(self, user_id: str) -> None:
        self.resets.pop(user_id, None)


def _user(row: asyncpg.Record) -> User:
    return User(
        id=str(row["id"]),
        email=row["email"],
        password_hash=row["password_hash"] or "",
        failed_logins=row["failed_logins"],
        locked_until=row["locked_until"],
        created_at=row["created_at"],
    )


class PostgresAccounts:
    """Tables from supabase/migrations/0007_own_accounts.sql."""

    def __init__(self, pool: asyncpg.Pool) -> None:
        self.pool = pool

    async def create_user(self, user: User) -> bool:
        async with self.pool.acquire() as connection, connection.transaction():
            created = await connection.fetchval(
                """
                insert into public.users (id, email, password_hash, created_at)
                values ($1, $2, $3, $4) on conflict (email) do nothing returning true
                """,
                user.id,
                user.email,
                user.password_hash,
                user.created_at,
            )
            if created:
                await connection.execute(
                    "insert into public.profiles (id) values ($1) on conflict (id) do nothing", user.id
                )
        return bool(created)

    async def user_by_email(self, email: str) -> User | None:
        row = await self.pool.fetchrow("select * from public.users where email = $1", email)
        return _user(row) if row else None

    async def user_by_id(self, user_id: str) -> User | None:
        row = await self.pool.fetchrow("select * from public.users where id = $1", user_id)
        return _user(row) if row else None

    async def save_login_state(self, user_id: str, failed_logins: int, locked_until: datetime | None) -> None:
        await self.pool.execute(
            "update public.users set failed_logins = $2, locked_until = $3 where id = $1",
            user_id,
            failed_logins,
            locked_until,
        )

    async def set_password(self, user_id: str, password_hash: str) -> None:
        await self.pool.execute(
            "update public.users set password_hash = $2, failed_logins = 0, locked_until = null "
            "where id = $1",
            user_id,
            password_hash,
        )

    async def add_session(self, token_hash: str, user_id: str, expires_at: datetime) -> None:
        # Expired sessions are cleared out as new ones are made.
        async with self.pool.acquire() as connection, connection.transaction():
            await connection.execute(
                "delete from public.auth_sessions where user_id = $1 and expires_at < now()", user_id
            )
            await connection.execute(
                "insert into public.auth_sessions (token_hash, user_id, expires_at) values ($1, $2, $3)",
                token_hash,
                user_id,
                expires_at,
            )

    async def take_session(self, token_hash: str) -> tuple[str, datetime] | None:
        row = await self.pool.fetchrow(
            "delete from public.auth_sessions where token_hash = $1 returning user_id, expires_at", token_hash
        )
        return (str(row["user_id"]), row["expires_at"]) if row else None

    async def delete_sessions(self, user_id: str) -> None:
        await self.pool.execute("delete from public.auth_sessions where user_id = $1", user_id)

    async def put_reset(self, reset: ResetCode) -> None:
        await self.pool.execute(
            """
            insert into public.password_resets (user_id, code_hash, expires_at, sent_at, attempts)
            values ($1, $2, $3, $4, $5)
            on conflict (user_id) do update set code_hash = excluded.code_hash,
                expires_at = excluded.expires_at, sent_at = excluded.sent_at, attempts = excluded.attempts
            """,
            reset.user_id,
            reset.code_hash,
            reset.expires_at,
            reset.sent_at,
            reset.attempts,
        )

    async def get_reset(self, user_id: str) -> ResetCode | None:
        row = await self.pool.fetchrow("select * from public.password_resets where user_id = $1", user_id)
        if not row:
            return None
        return ResetCode(
            user_id=str(row["user_id"]),
            code_hash=row["code_hash"],
            expires_at=row["expires_at"],
            sent_at=row["sent_at"],
            attempts=row["attempts"],
        )

    async def count_reset_attempt(self, user_id: str) -> None:
        await self.pool.execute(
            "update public.password_resets set attempts = attempts + 1 where user_id = $1", user_id
        )

    async def delete_reset(self, user_id: str) -> None:
        await self.pool.execute("delete from public.password_resets where user_id = $1", user_id)
