import os
import subprocess
import time
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest


@pytest.fixture
def proxy(tmp_path):
    image = os.environ.get("CADDY_TEST_IMAGE")
    if not image:
        pytest.skip("Set CADDY_TEST_IMAGE to the custom Caddy image for Docker tests")
    config = tmp_path / "Caddyfile"
    source = Path(__file__).resolve().parents[1] / "deploy" / "Caddyfile"
    config.write_text(source.read_text() + '\n:8000 {\n respond "upstream"\n}\n')
    name = f"vscout-proxy-test-{uuid4()}"
    subprocess.run(
        [
            "docker",
            "run",
            "--detach",
            "--rm",
            "--name",
            name,
            "--add-host",
            "api:127.0.0.1",
            "--publish",
            "127.0.0.1::80",
            "--volume",
            f"{config}:/etc/caddy/Caddyfile:ro",
            "--env",
            "API_ADDRESS=http://localhost",
            "--env",
            "PWA_ORIGIN=https://app.example.com",
            "--env",
            "HTTP_RATE_LIMIT_EVENTS=4",
            "--env",
            "HTTP_RATE_LIMIT_WINDOW=2s",
            image,
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    try:
        address = subprocess.check_output(
            ["docker", "port", name, "80/tcp"], text=True
        ).strip()
        with httpx.Client(
            base_url=f"http://{address}", headers={"Host": "localhost"}, trust_env=False
        ) as client:
            for _ in range(100):
                try:
                    response = client.get("/health/live")
                    assert response.status_code == 200, response.text
                    assert response.text == "upstream"
                    break
                except httpx.TransportError:
                    time.sleep(0.1)
            else:
                pytest.fail("Caddy did not start")
            time.sleep(2.1)
            yield client
    finally:
        subprocess.run(
            ["docker", "rm", "--force", name], check=True, capture_output=True
        )


def test_site_limit_contract_and_recovery(proxy):
    for path in ["/health/live", "/api/v1/auth/login", "/api/v1/me", "/meta"]:
        response = proxy.get(path)
        assert response.status_code == 200
        assert response.text == "upstream"
    limited = proxy.post(
        "/api/v1/auth/login",
        headers={
            "Origin": "https://app.example.com",
            "X-Forwarded-For": "192.0.2.123",
            "X-VScout-Client-IP": "192.0.2.124",
        },
    )
    assert limited.status_code == 429
    assert limited.headers["content-type"] == "application/problem+json"
    assert limited.headers["cache-control"] == "no-store"
    assert int(limited.headers["retry-after"]) > 0
    assert limited.json()["code"] == "rate_limited"
    assert limited.json()["status"] == 429
    assert str(UUID(limited.json()["requestId"])) == limited.headers["x-request-id"]
    assert limited.headers["access-control-allow-origin"] == "https://app.example.com"
    assert limited.headers["access-control-allow-credentials"] == "true"
    assert "Retry-After" in limited.headers["access-control-expose-headers"]
    foreign = proxy.get("/meta", headers={"Origin": "https://evil.example"})
    assert foreign.status_code == 429
    assert "access-control-allow-origin" not in foreign.headers
    assert proxy.options("/api/v1/me").status_code == 429
    time.sleep(2.1)
    assert proxy.get("/api/v1/me").status_code == 200
