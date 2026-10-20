import os

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy.exc import IntegrityError

from app.cli import create_admin, password_hasher, read_password, reset_password
from app.config import Settings
from app.db import make_engine, make_sessions


@pytest.fixture(scope="module")
def engine():
    url = os.environ.get("TEST_DATABASE_URL")
    if not url:
        pytest.skip("Set TEST_DATABASE_URL to an isolated PostgreSQL test database")
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("DATABASE_URL", url)
        command.upgrade(Config("alembic.ini"), "head")
        command.check(Config("alembic.ini"))
    engine = make_engine(Settings(_env_file=None, database_url=url))
    yield engine
    engine.dispose()


@pytest.fixture
def session(engine):
    with engine.connect() as connection:
        transaction = connection.begin()
        with make_sessions(connection)() as session:
            yield session
        transaction.rollback()


def test_create_admin_and_reset(session):
    user = create_admin(session, "alex", "Alex", "initial password")
    assert user.id is not None
    assert user.active
    assert user.role == "admin"
    assert user.created_at.tzinfo is not None
    assert password_hasher.verify("initial password", user.password_hash)
    assert user.password_hash.startswith("$argon2id$")
    reset_password(session, "alex", "replacement password")
    session.flush()
    assert user.auth_version == 2
    assert user.rev == 2
    assert password_hasher.verify("replacement password", user.password_hash)


def test_duplicate_username(session):
    create_admin(session, "alex", "Alex", "initial password")
    with pytest.raises(IntegrityError):
        with session.begin_nested():
            create_admin(session, "alex", "Other", "different password")


def test_unknown_account_reset(session):
    with pytest.raises(ValueError, match="Account not found"):
        reset_password(session, "missing", "replacement password")


@pytest.mark.parametrize(
    "answers", [["short"], ["long enough password", "different password"]]
)
def test_password_prompt_rejects_invalid_input(monkeypatch, answers):
    answers = iter(answers)
    monkeypatch.setattr("app.cli.getpass", lambda _: next(answers))
    with pytest.raises(ValueError):
        read_password()
