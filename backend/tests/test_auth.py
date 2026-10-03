import os
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.auth import COOKIE
from app.cli import create_admin, reset_password
from app.config import Settings
from app.db import make_engine, make_sessions
from app.main import create_app
from app.models import LoginBucket, RefreshSession, RefreshToken, User
from app.security import digest_token, generate_keys, utcnow


@pytest.fixture
def auth(tmp_path, monkeypatch):
    url = os.environ.get("TEST_DATABASE_URL")
    if not url:
        pytest.skip("Set TEST_DATABASE_URL to an isolated PostgreSQL test database")
    monkeypatch.setenv("DATABASE_URL", url)
    command.upgrade(Config("alembic.ini"), "head")
    keys = tmp_path / "keys"
    generate_keys(keys)
    settings = Settings(
        _env_file=None,
        database_url=url,
        auth_key_dir=keys,
        pwa_origin="https://app.example.com",
    )
    engine = make_engine(settings)
    sessions = make_sessions(engine)
    username = f"alex-{uuid4()}"
    with sessions.begin() as db:
        user = create_admin(db, username, "Alex", "a strong test password")
        user_id = user.id
    app = create_app(settings)
    body = {
        "username": username,
        "password": "a strong test password",
        "deviceId": str(uuid4()),
        "deviceName": "Test phone",
    }
    with TestClient(app, base_url="https://api.example.com") as client:
        yield client, body, sessions
    with sessions.begin() as db:
        db.execute(delete(RefreshSession).where(RefreshSession.user_id == user_id))
        db.execute(delete(User).where(User.id == user_id))
        db.execute(delete(LoginBucket))
    engine.dispose()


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
    for _ in range(2):
        result = client.post(
            "/api/v1/auth/logout",
            json={"deviceId": body["deviceId"]},
            headers=bearer(first),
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


def test_rate_limit_persists_failed_attempts(auth):
    client, body, _ = auth
    for _ in range(10):
        result = client.post("/api/v1/auth/login", json={**body, "password": "wrong"})
        assert result.status_code == 401
        assert result.json()["code"] == "invalid_credentials"
    limited = client.post("/api/v1/auth/login", json=body)
    assert limited.status_code == 429
    assert int(limited.headers["retry-after"]) > 0


def test_logout_cannot_target_another_device(auth):
    client, _, _ = auth
    response = login(auth)
    assert (
        client.post(
            "/api/v1/auth/logout",
            json={"deviceId": str(uuid4())},
            headers=bearer(response),
        ).status_code
        == 403
    )
    assert client.get("/api/v1/me", headers=bearer(response)).status_code == 200
