from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.config import Settings
from app.main import create_app


def test_liveness_and_request_ids():
    settings = Settings(
        _env_file=None,
        database_url="postgresql+psycopg://unused:unused@localhost/unused",
    )
    with TestClient(create_app(settings)) as client:
        first = client.get("/health/live")
        second = client.get("/health/live")
    assert first.status_code == 200
    assert first.json() == {"status": "ok"}
    assert first.headers["x-request-id"] != second.headers["x-request-id"]


def test_readiness_failure_is_sanitized(monkeypatch):
    def fail(*args, **kwargs):
        raise OperationalError("secret query", {}, Exception("secret password"))

    monkeypatch.setattr("sqlalchemy.engine.Engine.connect", fail)
    settings = Settings(
        _env_file=None,
        database_url="postgresql+psycopg://unused:unused@localhost/unused",
    )
    with TestClient(create_app(settings)) as client:
        response = client.get("/health/ready")
    assert response.status_code == 503
    assert response.headers["content-type"] == "application/problem+json"
    assert response.json()["requestId"] == response.headers["x-request-id"]
    assert "secret" not in response.text


def test_cors_allows_only_configured_origin():
    settings = Settings(
        _env_file=None,
        database_url="postgresql+psycopg://unused:unused@localhost/unused",
        pwa_origin="https://app.example.com",
    )
    with TestClient(create_app(settings)) as client:
        allowed = client.options(
            "/health/live",
            headers={
                "Origin": settings.pwa_origin,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Authorization,Idempotency-Key",
            },
        )
        denied = client.options(
            "/health/live",
            headers={
                "Origin": "https://attacker.example",
                "Access-Control-Request-Method": "GET",
            },
        )
    assert allowed.headers["access-control-allow-origin"] == settings.pwa_origin
    assert allowed.headers["access-control-allow-credentials"] == "true"
    assert denied.status_code == 400
    assert "access-control-allow-origin" not in denied.headers
