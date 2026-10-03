from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import jwt
import pytest
from cryptography.fernet import InvalidToken

from app.config import Settings
from app.security import Tokens, generate_keys, utcnow


@pytest.fixture
def tokens(tmp_path):
    directory = tmp_path / "keys"
    generate_keys(directory)
    return Tokens(
        Settings(
            _env_file=None,
            auth_key_dir=directory,
            database_url="postgresql+psycopg://unused:unused@localhost/unused",
        )
    )


def test_access_token_and_jwks(tokens):
    user = SimpleNamespace(id=uuid4(), role="scouter")
    session = SimpleNamespace(id=uuid4(), auth_version=1, device_id=uuid4())
    token, expires = tokens.issue(user, session, utcnow())
    claims = tokens.decode(token)
    assert claims["sub"] == str(user.id)
    assert claims["cid"] == f"vscout-{user.id}-{session.device_id}"
    assert claims["exp"] == int(expires.timestamp())
    public = jwt.PyJWK.from_dict(tokens.jwk).key
    assert jwt.decode(token, public, algorithms=["RS256"], audience="vscout")
    assert "d" not in tokens.jwk


def test_expired_token(tokens):
    user = SimpleNamespace(id=uuid4(), role="admin")
    session = SimpleNamespace(id=uuid4(), auth_version=1, device_id=uuid4())
    token, _ = tokens.issue(user, session, utcnow() - timedelta(hours=1))
    with pytest.raises(jwt.ExpiredSignatureError):
        tokens.decode(token)


def test_refresh_encryption_and_tamper_detection(tokens):
    encrypted = tokens.cipher.encrypt(b"refresh-secret")
    assert b"refresh-secret" not in encrypted
    assert tokens.cipher.decrypt(encrypted) == b"refresh-secret"
    with pytest.raises(InvalidToken):
        tokens.cipher.decrypt(encrypted[:-2] + b"xx")


def test_key_generation_refuses_existing_directory(tokens):
    directory = tokens.settings.auth_key_dir
    before = (directory / "jwt.pem").read_bytes()
    with pytest.raises(FileExistsError):
        generate_keys(directory)
    assert (directory / "jwt.pem").read_bytes() == before
    assert (directory / "jwt.pem").stat().st_mode & 0o777 == 0o600
