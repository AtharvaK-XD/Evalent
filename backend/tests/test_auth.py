import time
from datetime import timedelta

import httpx
import pytest

from app.accounts import CODE_ATTEMPTS, MAX_FAILED_LOGINS, check_password, hash_password, utcnow
from app.config import Settings
from app.llm.fake import FakeLLM
from app.main import create_app
from app.repos.accounts import MemoryAccounts
from app.repos.memory import MemoryRepository
from tests.helpers import SECRET, token


@pytest.mark.parametrize(
    "bad",
    [
        None,
        "not-a-token",
        token(secret="another-secret-that-is-also-long-enough-123"),
        token(exp=int(time.time()) - 3600),
        token(aud="anon"),
        token(role="anon"),
        token(iss="https://someone-else.example/auth/v1"),
        token(sub="not-a-uuid"),
    ],
    ids=["missing", "garbage", "wrong-key", "expired", "audience", "role", "issuer", "subject"],
)
async def test_bad_tokens_are_rejected(client, bad):
    headers = {"Authorization": f"Bearer {bad}"} if bad else {}
    response = await client.get("/interviews", headers=headers)
    assert response.status_code == 401


async def test_good_token_is_accepted(client):
    response = await client.get("/interviews", headers={"Authorization": f"Bearer {token()}"})
    assert response.status_code == 200
    assert response.json() == []


def test_passwords_are_salted_and_checked():
    first, second = hash_password("correct horse"), hash_password("correct horse")
    assert first != second and first.startswith("scrypt$")
    assert check_password("correct horse", first)
    assert not check_password("Correct horse", first)
    assert not check_password("anything", "") and not check_password("anything", "md5$abc")


async def status(http: httpx.AsyncClient, path: str, **body) -> int:
    return (await http.post(path, json=body)).status_code


class FakeMailer:
    ready = True

    def __init__(self) -> None:
        self.sent: list[tuple[str, str, str]] = []

    async def send(self, to: str, subject: str, text: str) -> None:
        self.sent.append((to, subject, text))

    def last_code(self) -> str:
        return self.sent[-1][1].split()[0]


@pytest.fixture
async def site():
    mailer, store = FakeMailer(), MemoryAccounts()
    app = create_app(
        Settings(_env_file=None, auth_secret=SECRET),
        repo=MemoryRepository(),
        llm=FakeLLM(),
        accounts=store,
        mailer=mailer,
    )
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as http:
            yield http, mailer, store


async def test_sign_up_then_sign_in_and_use_the_app(site):
    http, _, store = site
    response = await http.post("/auth/signup", json={"email": " Ana@Example.COM ", "password": "long enough"})
    assert response.status_code == 200
    session = response.json()
    assert session["user"]["email"] == "ana@example.com"
    assert "long enough" not in next(iter(store.users.values())).password_hash
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    assert (await http.get("/interviews", headers=headers)).status_code == 200

    again = await http.post("/auth/signup", json={"email": "ana@example.com", "password": "another one"})
    assert again.status_code == 409
    assert await status(http, "/auth/signup", email="b@x.io", password="short") == 400
    assert await status(http, "/auth/signup", email="nope", password="long enough") == 400

    wrong = await http.post("/auth/signin", json={"email": "ana@example.com", "password": "wrong password"})
    unknown = await http.post("/auth/signin", json={"email": "who@example.com", "password": "long enough"})
    # The same answer for a wrong password and an unknown email.
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()
    ok = await http.post("/auth/signin", json={"email": "ANA@example.com", "password": "long enough"})
    assert ok.status_code == 200


async def test_refresh_tokens_rotate_and_sign_out_ends_them(site):
    http, _, _ = site
    first = (await http.post("/auth/signup", json={"email": "a@b.co", "password": "password1"})).json()
    second = await http.post("/auth/refresh", json={"refresh_token": first["refresh_token"]})
    assert second.status_code == 200
    # The old refresh token was used up.
    assert await status(http, "/auth/refresh", refresh_token=first["refresh_token"]) == 401
    await http.post("/auth/signout", json={"refresh_token": second.json()["refresh_token"]})
    gone = await http.post("/auth/refresh", json={"refresh_token": second.json()["refresh_token"]})
    assert gone.status_code == 401


async def test_too_many_wrong_passwords_wait(site):
    http, _, store = site
    await http.post("/auth/signup", json={"email": "a@b.co", "password": "password1"})
    for _ in range(MAX_FAILED_LOGINS):
        await http.post("/auth/signin", json={"email": "a@b.co", "password": "nope nope"})
    locked = await http.post("/auth/signin", json={"email": "a@b.co", "password": "password1"})
    assert locked.status_code == 429
    user = next(iter(store.users.values()))
    store.users[user.id].locked_until = utcnow() - timedelta(seconds=1)
    assert await status(http, "/auth/signin", email="a@b.co", password="password1") == 200


async def test_forgotten_password_is_reset_with_an_emailed_code(site):
    http, mailer, store = site
    old = (await http.post("/auth/signup", json={"email": "a@b.co", "password": "password1"})).json()

    # Unknown emails get the same answer and no email.
    assert (await http.post("/auth/forgot", json={"email": "who@b.co"})).json() == {"sent": True}
    assert mailer.sent == []

    assert (await http.post("/auth/forgot", json={"email": "A@B.co"})).json() == {"sent": True}
    to, subject, text = mailer.sent[-1]
    code = mailer.last_code()
    assert to == "a@b.co" and len(code) == 6 and code in text
    assert code not in str(store.resets)  # only a hash is kept
    # Asking again straight away does not send another.
    await http.post("/auth/forgot", json={"email": "a@b.co"})
    assert len(mailer.sent) == 1

    wrong = "000000" if code != "000000" else "111111"
    bad = await http.post("/auth/reset", json={"email": "a@b.co", "code": wrong, "password": "new password"})
    assert bad.status_code == 400
    done = await http.post("/auth/reset", json={"email": "a@b.co", "code": code, "password": "new password"})
    assert done.status_code == 200
    # The code works once, the old password and old sessions are gone, the new password works.
    reused = await http.post("/auth/reset", json={"email": "a@b.co", "code": code, "password": "other pass"})
    assert reused.status_code == 400
    assert await status(http, "/auth/refresh", refresh_token=old["refresh_token"]) == 401
    assert await status(http, "/auth/signin", email="a@b.co", password="password1") == 401
    assert await status(http, "/auth/signin", email="a@b.co", password="new password") == 200


async def test_a_reset_code_allows_only_a_few_guesses(site):
    http, mailer, store = site
    await http.post("/auth/signup", json={"email": "a@b.co", "password": "password1"})
    await http.post("/auth/forgot", json={"email": "a@b.co"})
    code = mailer.last_code()
    wrong = "000000" if code != "000000" else "111111"
    for _ in range(CODE_ATTEMPTS):
        await http.post("/auth/reset", json={"email": "a@b.co", "code": wrong, "password": "new password"})
    late = await http.post("/auth/reset", json={"email": "a@b.co", "code": code, "password": "new password"})
    assert late.status_code == 400


async def test_reset_says_so_when_email_is_not_set_up():
    mailer = FakeMailer()
    mailer.ready = False
    app = create_app(
        Settings(_env_file=None, auth_secret=SECRET), repo=MemoryRepository(), llm=FakeLLM(), mailer=mailer
    )
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as http:
            response = await http.post("/auth/forgot", json={"email": "a@b.co"})
    assert response.status_code == 503
    assert "not set up" in response.json()["detail"]


async def test_the_app_starts_on_its_first_request_without_a_lifespan():
    """As on Vercel, where the lifespan may not run."""
    app = create_app(Settings(_env_file=None, auth_secret=SECRET), repo=MemoryRepository(), llm=FakeLLM())
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as http:
        response = await http.post("/auth/signup", json={"email": "a@b.co", "password": "password1"})
    assert response.status_code == 200
