from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.auth import COOKIE
from app.cli import reset_password
from app.models import RefreshToken, User
from app.security import digest_token, utcnow


def login(auth):
    client, body, _ = auth
    response = client.post("/api/v1/auth/login", json=body)
    assert response.status_code == 200, response.text
    return response


def bearer(response):
    return {"Authorization": f"Bearer {response.json()['accessToken']}"}


def test_login_cookie_me_and_jwks(auth):
    client, body, _ = auth
    response = login(auth)
    cookie = response.headers["set-cookie"]
    for expected in ["HttpOnly", "Secure", "SameSite=strict", "Path=/api/v1/auth"]:
        assert expected in cookie
    assert "refreshToken" not in response.json()
    assert response.headers["cache-control"] == "no-store"
    me = client.get("/api/v1/me", headers=bearer(response))
    assert me.status_code == 200
    assert me.json()["user"]["username"] == body["username"]
    assert me.json()["serverTime"].endswith("Z")
    assert "d" not in client.get("/.well-known/jwks.json").json()["keys"][0]


def test_refresh_replays_same_successor_and_expires_grace(auth):
    client, _, sessions = auth
    login(auth)
    old = client.cookies.get(COOKIE)
    first = client.post("/api/v1/auth/refresh")
    assert first.status_code == 200
    replacement = client.cookies.get(COOKIE)
    assert replacement != old
    client.cookies.clear()
    replay = client.post("/api/v1/auth/refresh", headers={"Cookie": f"{COOKIE}={old}"})
    assert replay.status_code == 200
    assert client.cookies.get(COOKIE) == replacement
    with sessions.begin() as db:
        token = db.get(RefreshToken, digest_token(old))
        assert old not in token.replacement
        token.used_at = utcnow() - timedelta(seconds=61)
    client.cookies.clear()
    expired = client.post("/api/v1/auth/refresh", headers={"Cookie": f"{COOKIE}={old}"})
    assert expired.status_code == 401
    valid = client.post(
        "/api/v1/auth/refresh", headers={"Cookie": f"{COOKIE}={replacement}"}
    )
    assert valid.status_code == 200


def test_concurrent_refresh_replays_same_cookie(auth):
    client, _, _ = auth
    login(auth)
    old = client.cookies.get(COOKIE)

    def refresh(_):
        with TestClient(client.app, base_url="https://api.example.com") as other:
            result = other.post(
                "/api/v1/auth/refresh", headers={"Cookie": f"{COOKIE}={old}"}
            )
            assert result.status_code == 200
            return other.cookies.get(COOKIE)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(refresh, range(2)))
    assert results[0] == results[1]


def test_logout_is_device_scoped_and_repeatable(auth):
    client, body, _ = auth
    first = login(auth)
    old_refresh = client.cookies.get(COOKIE)
    second = client.post("/api/v1/auth/login", json={**body, "deviceId": str(uuid4())})
    key = str(uuid4())
    for _ in range(2):
        result = client.post(
            "/api/v1/auth/logout",
            json={"deviceId": body["deviceId"]},
            headers={**bearer(first), "Idempotency-Key": key},
        )
        assert result.status_code == 204
    assert client.get("/api/v1/me", headers=bearer(first)).status_code == 401
    assert client.get("/api/v1/me", headers=bearer(second)).status_code == 200
    assert (
        client.post(
            "/api/v1/auth/refresh", headers={"Cookie": f"{COOKIE}={old_refresh}"}
        ).status_code
        == 401
    )


def test_password_reset_invalidates_access_and_refresh(auth):
    client, body, sessions = auth
    response = login(auth)
    with sessions.begin() as db:
        reset_password(db, body["username"], "a replacement password")
    assert client.get("/api/v1/me", headers=bearer(response)).status_code == 401
    assert client.post("/api/v1/auth/refresh").status_code == 401
    assert client.post("/api/v1/auth/login", json=body).status_code == 401
    assert (
        client.post(
            "/api/v1/auth/login", json={**body, "password": "a replacement password"}
        ).status_code
        == 200
    )


def test_disable_user_invalidates_session(auth):
    client, body, sessions = auth
    response = login(auth)
    with sessions.begin() as db:
        user = db.scalar(select(User).where(User.username == body["username"]))
        user.active = False
    assert client.get("/api/v1/me", headers=bearer(response)).status_code == 401
    assert client.post("/api/v1/auth/refresh").status_code == 401


def test_errors_do_not_leak_password_and_origin_is_checked(auth):
    client, body, _ = auth
    invalid = client.post("/api/v1/auth/login", json={**body, "deviceId": "bad"})
    assert invalid.status_code == 422
    assert body["password"] not in invalid.text
    assert invalid.json()["code"] == "validation_failed"
    assert (
        client.post(
            "/api/v1/auth/login", json=body, headers={"Origin": "https://evil.example"}
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/v1/auth/refresh", headers={"Origin": "https://evil.example"}
        ).status_code
        == 403
    )
    assert client.get("/api/v1/me").status_code == 401
    assert (
        client.get(
            "/api/v1/me", headers={"Authorization": "Bearer invalid"}
        ).status_code
        == 401
    )


def test_login_has_no_account_specific_throttle(auth):
    client, body, _ = auth
    for _ in range(11):
        result = client.post("/api/v1/auth/login", json={**body, "password": "wrong"})
        assert result.status_code == 401
        assert result.json()["code"] == "invalid_credentials"
    assert login(auth).status_code == 200


def test_logout_cannot_target_another_device(auth):
    client, _, _ = auth
    response = login(auth)
    assert (
        client.post(
            "/api/v1/auth/logout",
            json={"deviceId": str(uuid4())},
            headers={**bearer(response), "Idempotency-Key": str(uuid4())},
        ).status_code
        == 403
    )
    assert client.get("/api/v1/me", headers=bearer(response)).status_code == 200


def test_logout_requires_key_and_replay_still_checks_identity(auth):
    client, body, sessions = auth
    response = login(auth)
    headers = bearer(response)
    payload = {"deviceId": body["deviceId"]}
    for extra in ({}, {"Idempotency-Key": "bad"}):
        invalid = client.post(
            "/api/v1/auth/logout", json=payload, headers={**headers, **extra}
        )
        assert invalid.status_code == 422
        assert invalid.json()["errors"] == []
    assert client.get("/api/v1/me", headers=headers).status_code == 200
    headers["Idempotency-Key"] = str(uuid4())
    first = client.post("/api/v1/auth/logout", json=payload, headers=headers)
    assert first.status_code == 204
    replay = client.post("/api/v1/auth/logout", json=payload, headers=headers)
    assert replay.status_code == 204
    assert "Max-Age=0" in replay.headers["set-cookie"]
    changed = client.post(
        "/api/v1/auth/logout", json={**payload, "extra": True}, headers=headers
    )
    assert changed.status_code == 422
    assert changed.json()["code"] == "idempotency_key_reuse"
    with sessions.begin() as db:
        user = db.scalar(select(User).where(User.username == body["username"]))
        user.active = False
    assert (
        client.post("/api/v1/auth/logout", json=payload, headers=headers).status_code
        == 401
    )
