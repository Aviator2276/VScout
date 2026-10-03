import hashlib
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import jwt
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from pwdlib import PasswordHash

from app.config import Settings

password_hasher = PasswordHash.recommended()


def digest_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def generate_keys(directory: Path) -> None:
    directory.mkdir(mode=0o700, parents=True, exist_ok=False)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    for name, content in [("jwt.pem", private), ("refresh.key", Fernet.generate_key())]:
        path = directory / name
        with path.open("xb") as file:
            path.chmod(0o600)
            file.write(content)


class Tokens:
    def __init__(self, settings: Settings):
        if settings.auth_key_dir is None:
            raise ValueError("AUTH_KEY_DIR is required for authentication")
        self.settings = settings
        self.private_key = serialization.load_pem_private_key(
            (settings.auth_key_dir / "jwt.pem").read_bytes(), password=None
        )
        if not isinstance(self.private_key, rsa.RSAPrivateKey):
            raise ValueError("JWT signing key must be RSA")
        self.public_key = self.private_key.public_key()
        self.cipher = Fernet((settings.auth_key_dir / "refresh.key").read_bytes())
        self.jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(self.public_key))
        self.kid = digest_token(self.jwk["n"])[:16]
        self.jwk.update(kid=self.kid, use="sig", alg="RS256")

    def issue(self, user, session, now: datetime) -> tuple[str, datetime]:
        expires = now + timedelta(minutes=15)
        claims = {
            "sub": str(user.id),
            "role": user.role,
            "sid": str(session.id),
            "av": session.auth_version,
            "cid": f"vscout-{user.id}-{session.device_id}",
            "iat": now,
            "exp": expires,
            "iss": self.settings.jwt_issuer,
            "aud": self.settings.jwt_audience,
        }
        return jwt.encode(
            claims, self.private_key, algorithm="RS256", headers={"kid": self.kid}
        ), expires

    def decode(self, token: str) -> dict:
        claims = jwt.decode(
            token,
            self.public_key,
            algorithms=["RS256"],
            issuer=self.settings.jwt_issuer,
            audience=self.settings.jwt_audience,
            options={"require": ["sub", "sid", "av", "cid", "iat", "exp"]},
        )
        UUID(claims["sub"])
        UUID(claims["sid"])
        return claims


def utcnow() -> datetime:
    return datetime.now(UTC)
