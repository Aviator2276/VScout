import os
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Event
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from sqlalchemy import delete

from app.config import Settings
from app.db import make_engine, make_sessions
from app.errors import Problem
from app.idempotency import (
    WriteResult,
    execute_write,
    parse_key,
    prune_idempotency,
    request_fingerprint,
)
from app.models import IdempotencyRecord, User
from app.security import utcnow


@pytest.fixture
def store(monkeypatch):
    url = os.environ.get("TEST_DATABASE_URL")
    if not url:
        pytest.skip("Set TEST_DATABASE_URL to an isolated PostgreSQL test database")
    monkeypatch.setenv("DATABASE_URL", url)
    command.upgrade(Config("alembic.ini"), "head")
    engine = make_engine(Settings(_env_file=None, database_url=url))
    sessions = make_sessions(engine)
    with sessions.begin() as db:
        users = [User(username=str(uuid4()), display_name="Before") for _ in range(2)]
        db.add_all(users)
    ids = [user.id for user in users]
    try:
        yield sessions, ids
    finally:
        with sessions.begin() as db:
            db.execute(delete(User).where(User.id.in_(ids)))
        engine.dispose()


def test_replay_survives_new_session_and_later_changes(store):
    sessions, users = store
    key = uuid4()
    started = utcnow()

    def operation(db):
        db.get(User, users[0]).display_name = "Written"
        return WriteResult(
            201, b'{"rev":1}', {"Content-Type": "application/json", "ETag": '"1"'}
        )

    first = execute_write(sessions, users[0], key, "hash", operation, "request-1")
    with sessions.begin() as db:
        assert db.get(User, users[0]).display_name == "Written"
        db.get(User, users[0]).display_name = "Later"
        row = db.get(IdempotencyRecord, (users[0], key))
        assert row.expires_at >= started + timedelta(days=7)
    sessions.kw["bind"].dispose()

    def unexpected(db):
        pytest.fail("Replayed write was executed")

    replay = execute_write(sessions, users[0], key, "hash", unexpected, "request-2")
    assert (replay.status, replay.body) == (first.status, first.body)
    assert replay.headers == {"content-type": "application/json", "etag": '"1"'}
    with sessions() as db:
        assert db.get(User, users[0]).display_name == "Later"
    with pytest.raises(Problem) as error:
        execute_write(sessions, users[0], key, "different", unexpected, "request-3")
    assert (error.value.status, error.value.code) == (422, "idempotency_key_reuse")
    assert (
        execute_write(
            sessions, users[1], key, "different", operation, "request-4"
        ).status
        == 201
    )


def test_concurrent_retry_is_nonblocking_and_replays_after_commit(store):
    sessions, users = store
    key = uuid4()
    entered, release = Event(), Event()

    def operation(db):
        db.get(User, users[0]).display_name = "Once"
        entered.set()
        assert release.wait(5)
        return WriteResult(204)

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(
            execute_write, sessions, users[0], key, "hash", operation, "one"
        )
        try:
            assert entered.wait(5)
            retry = pool.submit(
                execute_write, sessions, users[0], key, "hash", operation, "two"
            )
            with pytest.raises(Problem) as error:
                retry.result(timeout=2)
            assert error.value.code == "request_in_progress"
            assert error.value.headers == {"Retry-After": "1"}
        finally:
            release.set()
        assert first.result(timeout=5).status == 204
    assert (
        execute_write(
            sessions,
            users[0],
            key,
            "hash",
            lambda db: pytest.fail("duplicate"),
            "three",
        ).status
        == 204
    )


@pytest.mark.parametrize(
    "failure",
    [RuntimeError("crash"), Problem(503, "unavailable"), Problem(429, "rate_limited")],
)
def test_failed_transaction_leaves_no_write_or_reservation(store, failure):
    sessions, users = store
    key = uuid4()

    def operation(db):
        db.get(User, users[0]).display_name = "Should roll back"
        db.flush()
        raise failure

    with pytest.raises(type(failure)):
        execute_write(sessions, users[0], key, "hash", operation, "one")
    with sessions() as db:
        assert db.get(User, users[0]).display_name == "Before"
        assert db.get(IdempotencyRecord, (users[0], key)) is None
    assert (
        execute_write(
            sessions, users[0], key, "hash", lambda db: WriteResult(204), "two"
        ).status
        == 204
    )


def test_terminal_failure_rolls_back_mutation_but_replays_response(store):
    sessions, users = store
    key = uuid4()

    def operation(db):
        db.get(User, users[0]).display_name = "Should roll back"
        db.flush()
        raise Problem(409, "rev_conflict", current={"rev": 2})

    first = execute_write(sessions, users[0], key, "hash", operation, "one")
    replay = execute_write(
        sessions, users[0], key, "hash", lambda db: pytest.fail("duplicate"), "two"
    )
    assert first == replay
    assert first.status == 409
    assert b'"current":{"rev":2}' in first.body
    with sessions() as db:
        assert db.get(User, users[0]).display_name == "Before"


def test_expiration_and_pruning(store):
    sessions, users = store
    key, other = uuid4(), uuid4()
    for value in (key, other):
        execute_write(
            sessions, users[0], value, "hash", lambda db: WriteResult(204), "one"
        )
    with sessions.begin() as db:
        assert prune_idempotency(db) == 0
        db.get(IdempotencyRecord, (users[0], key)).expires_at = utcnow() - timedelta(
            seconds=1
        )
    assert (
        execute_write(
            sessions, users[0], key, "new", lambda db: WriteResult(201, b"new"), "two"
        ).body
        == b"new"
    )
    with sessions.begin() as db:
        db.get(IdempotencyRecord, (users[0], key)).expires_at = utcnow() - timedelta(
            seconds=1
        )
    with sessions.begin() as db:
        assert prune_idempotency(db) == 1
        assert db.get(IdempotencyRecord, (users[0], other)) is not None


def test_sensitive_headers_roll_back_write(store):
    sessions, users = store
    key = uuid4()

    def operation(db):
        db.get(User, users[0]).display_name = "Should roll back"
        return WriteResult(200, b"", {"Set-Cookie": "secret"})

    with pytest.raises(ValueError):
        execute_write(sessions, users[0], key, "hash", operation, "one")
    with sessions() as db:
        assert db.get(User, users[0]).display_name == "Before"
        assert db.get(IdempotencyRecord, (users[0], key)) is None


@pytest.mark.parametrize("value", [None, "", "invalid", "x" * 1000])
def test_invalid_key(value):
    with pytest.raises(Problem) as error:
        parse_key(value)
    assert error.value.status == 422


def test_encrypted_replay_requires_key_and_current_authorization(store):
    sessions, users = store
    key = uuid4()
    cipher = Fernet(Fernet.generate_key())
    first = execute_write(
        sessions,
        users[0],
        key,
        "hash",
        lambda db: WriteResult(201, b"one-time-secret"),
        "one",
        cipher=cipher,
    )
    with sessions() as db:
        row = db.get(IdempotencyRecord, (users[0], key))
        assert row.encrypted
        assert b"one-time-secret" not in row.body
    for wrong in (None, Fernet(Fernet.generate_key())):
        with pytest.raises(Problem) as error:
            execute_write(
                sessions,
                users[0],
                key,
                "hash",
                lambda db: pytest.fail("duplicate"),
                "two",
                cipher=wrong,
            )
        assert error.value.status == 503

    def deny(db):
        raise Problem(403, "role_required")

    with pytest.raises(Problem) as error:
        execute_write(
            sessions,
            users[0],
            key,
            "hash",
            lambda db: pytest.fail("duplicate"),
            "three",
            cipher=cipher,
            authorize=deny,
        )
    assert error.value.status == 403
    replay = execute_write(
        sessions,
        users[0],
        key,
        "hash",
        lambda db: pytest.fail("duplicate"),
        "four",
        cipher=cipher,
    )
    assert replay == first


def test_fingerprint_covers_request_semantics():
    base = {
        "method": "POST",
        "path": "/things",
        "body": b'{"x":1}',
        "query": "",
        "if_match": None,
        "content_type": "application/json",
    }
    digest = request_fingerprint(**base)
    for name, value in [
        ("method", "PUT"),
        ("path", "/other"),
        ("body", b'{"x":2}'),
        ("query", "rev=2"),
        ("if_match", '"2"'),
        ("content_type", "text/plain"),
    ]:
        assert request_fingerprint(**{**base, name: value}) != digest
    assert request_fingerprint(**{**base, "method": "post"}) == digest
