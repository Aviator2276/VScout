from datetime import datetime
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select

from app.config import Settings
from app.main import create_app
from app.models import IdempotencyRecord, User
from app.security import utcnow


@pytest.fixture
def client():
    settings = Settings(
        _env_file=None,
        database_url="postgresql+psycopg://unused:unused@localhost/unused",
        pwa_origin="https://app.example.com",
        min_client_version="2.0.0-alpha.2",
    )
    with TestClient(create_app(settings)) as client:
        yield client


def test_meta_is_public_fresh_and_does_not_claim_unsupported_features(
    client, monkeypatch
):
    def no_database(*args, **kwargs):
        pytest.fail("Meta must not access the database")

    monkeypatch.setattr("sqlalchemy.engine.Engine.connect", no_database)
    before = utcnow()
    first = client.get("/api/v1/meta")
    after = utcnow()
    body = first.json()
    assert first.status_code == 200
    assert body == {
        "apiVersion": 1,
        "minClientVersion": "2.0.0-alpha.2",
        "serverTime": body["serverTime"],
        "activeGameId": None,
        "gameSchemaVersions": {},
        "capabilities": {},
    }
    timestamp = datetime.fromisoformat(body["serverTime"])
    assert (
        before.replace(microsecond=before.microsecond // 1000 * 1000)
        <= timestamp
        <= after
    )
    assert body["serverTime"].endswith("Z")
    assert len(body["serverTime"].split(".")[1]) == 4
    assert first.headers["cache-control"] == "no-store"
    second = client.get("/api/v1/meta", headers={"X-Client-Version": "invalid"})
    assert second.status_code == 200
    assert second.headers["x-request-id"] != first.headers["x-request-id"]


@pytest.mark.parametrize(
    "version", ["1.99.99", "2.0.0-alpha.1", "2.0.0-alpha.1+build.99"]
)
def test_old_version_returns_upgrade_contract(client, version):
    response = client.get(
        "/api/v1/me",
        headers={"X-Client-Version": version, "Origin": "https://app.example.com"},
    )
    assert response.status_code == 426
    assert response.json()["code"] == "upgrade_required"
    assert response.json()["minVersion"] == "2.0.0-alpha.2"
    assert response.json()["requestId"] == response.headers["x-request-id"]
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["content-type"] == "application/problem+json"
    assert response.headers["access-control-allow-origin"] == "https://app.example.com"
    assert response.headers["access-control-allow-credentials"] == "true"


@pytest.mark.parametrize(
    "version",
    [
        "2.0.0-alpha.2",
        "2.0.0-alpha.2+build",
        "2.0.0-alpha.10",
        "2.0.0-beta.1",
        "2.0.0",
        "2.10.0",
        "3.0.0",
    ],
)
def test_compatible_version_reaches_auth(client, version):
    response = client.get("/api/v1/me", headers={"X-Client-Version": version})
    assert response.status_code == 503
    assert response.json()["code"] == "auth_not_configured"


@pytest.mark.parametrize(
    "version",
    [
        None,
        "",
        "2",
        "2.0",
        "v2.0.0",
        "02.0.0",
        "2.0.0-01",
        "2.0.0 ",
        "2.0.0,3.0.0",
        "x" * 129,
    ],
)
def test_missing_or_invalid_version_is_validation_failure(client, version):
    headers = {} if version is None else {"X-Client-Version": version}
    response = client.get("/api/v1/me", headers=headers)
    assert response.status_code == 422
    assert response.json()["code"] == "validation_failed"
    assert response.json()["errors"][0]["path"] == "header.X-Client-Version"


def test_duplicate_header_is_rejected(client):
    response = client.get(
        "/api/v1/me",
        headers=[("X-Client-Version", "2.0.0"), ("X-Client-Version", "3.0.0")],
    )
    assert response.status_code == 422


def test_exemptions_and_path_boundaries(client):
    headers = {"X-Client-Version": "0.0.0"}
    assert client.get("/health/live", headers=headers).status_code == 200
    assert client.get("/api/v1/meta/", headers=headers).status_code == 200
    for path in ("/api/v1/auth/login", "/api/v1/auth/refresh", "/api/v1/auth/logout"):
        assert client.post(path, headers=headers).status_code != 426
    assert (
        client.get("/.well-known/jwks.json", headers=headers).json()["code"]
        == "auth_not_configured"
    )
    for path in ("/api/v1/metadata", "/api/v1/authentic", "/api/v1/meta/permissions"):
        assert client.get(path, headers=headers).status_code == 426
    preflight = client.options(
        "/api/v1/admin/users",
        headers={
            "Origin": "https://app.example.com",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": (
                "Authorization,Idempotency-Key,X-Client-Version"
            ),
        },
    )
    assert preflight.status_code == 200
    foreign = client.get(
        "/api/v1/me", headers={**headers, "Origin": "https://evil.example"}
    )
    assert foreign.status_code == 426
    assert "access-control-allow-origin" not in foreign.headers


@pytest.mark.parametrize("minimum", ["", "2.0", "v2.0.0", "2.0.0-01", "x" * 129])
def test_invalid_minimum_fails_configuration(minimum):
    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            database_url="postgresql+psycopg://unused:unused@localhost/unused",
            min_client_version=minimum,
        )


def test_environment_minimum(monkeypatch):
    monkeypatch.setenv("MIN_CLIENT_VERSION", "2.0.0-rc.1")
    settings = Settings(
        _env_file=None,
        database_url="postgresql+psycopg://unused:unused@localhost/unused",
    )
    assert settings.min_client_version == "2.0.0-rc.1"


def test_gate_does_not_create_write_or_replay_record(auth):
    client, login_body, sessions = auth
    login = client.post(
        "/api/v1/auth/login", json=login_body, headers={"X-Client-Version": "0.0.0"}
    )
    assert login.status_code == 200
    key = str(uuid4())
    username = f"gated-{uuid4()}"
    payload = {"username": username, "displayName": "Gated account"}
    headers = {
        "Authorization": f"Bearer {login.json()['accessToken']}",
        "Idempotency-Key": key,
        "X-Client-Version": "0.0.0",
    }
    actor_id = UUID(login.json()["user"]["id"])
    response = client.post("/api/v1/admin/users", headers=headers, json=payload)
    assert response.status_code == 426
    with sessions() as db:
        assert db.scalar(select(User).where(User.username == username)) is None
        assert db.get(IdempotencyRecord, (actor_id, UUID(key))) is None
    headers["X-Client-Version"] = "2.0.0"
    response = client.post("/api/v1/admin/users", headers=headers, json=payload)
    assert response.status_code == 201
    with sessions.begin() as db:
        user = db.get(User, UUID(response.json()["user"]["id"]))
        db.delete(user)
    headers["X-Client-Version"] = "0.0.0"
    assert (
        client.post("/api/v1/admin/users", headers=headers, json=payload).status_code
        == 426
    )
    headers["X-Client-Version"] = "2.0.0"
    assert (
        client.post("/api/v1/admin/users", headers=headers, json=payload).content
        == response.content
    )
