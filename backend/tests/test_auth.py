import time
from types import SimpleNamespace

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from app.auth import TokenVerifier
from tests.helpers import ALICE, SECRET, SUPABASE_URL, token


@pytest.mark.parametrize(
    "bad",
    [
        None,
        "not-a-token",
        token(secret="another-secret-that-is-also-long-enough-123"),
        token(exp=int(time.time()) - 3600),
        token(aud="anon"),
        token(role="anon"),
        token(iss="https://someone-else.supabase.co/auth/v1"),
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


async def test_asymmetric_tokens_use_the_published_key():
    private = ec.generate_private_key(ec.SECP256R1())
    jwks = SimpleNamespace(get_signing_key_from_jwt=lambda _: SimpleNamespace(key=private.public_key()))
    verifier = TokenVerifier(SUPABASE_URL, jwks_client=jwks)
    claims = jwt.decode(token(), SECRET, algorithms=["HS256"], audience="authenticated")
    signed = jwt.encode(claims, private, algorithm="ES256")
    assert (await verifier.verify(signed)).id == ALICE
    # Without a configured secret, shared-secret tokens are refused outright.
    with pytest.raises(jwt.InvalidAlgorithmError):
        await verifier.verify(token())
