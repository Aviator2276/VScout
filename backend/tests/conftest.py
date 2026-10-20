import os
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import delete

from app.cli import create_admin
from app.config import Settings
from app.db import make_engine, make_sessions
from app.main import create_app
from app.models import ChangeRecord, RefreshSession, User
from app.security import generate_keys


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
    with TestClient(
        app,
        base_url="https://api.example.com",
        headers={"X-Client-Version": "2.0.0-alpha.0"},
    ) as client:
        yield client, body, sessions
    with sessions.begin() as db:
        db.execute(
            delete(ChangeRecord).where(
                (ChangeRecord.scope == f"user:{user_id}")
                | (
                    (ChangeRecord.entity == "user")
                    & (ChangeRecord.envelope["id"].as_string() == str(user_id))
                )
            )
        )
        db.execute(delete(RefreshSession).where(RefreshSession.user_id == user_id))
        db.execute(delete(User).where(User.id == user_id))
    engine.dispose()
