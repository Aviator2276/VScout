import hashlib
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import timedelta
from uuid import UUID

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session, sessionmaker

from app.errors import Problem
from app.models import IdempotencyRecord
from app.security import utcnow


@dataclass
class WriteResult:
    status: int
    body: bytes = b""
    headers: dict[str, str] = field(default_factory=dict)


def parse_key(value: str | None) -> UUID:
    if not value:
        raise Problem(422, "validation_failed")
    try:
        return UUID(value)
    except ValueError:
        raise Problem(422, "validation_failed") from None


def request_fingerprint(
    method: str,
    path: str,
    body: bytes,
    query: str = "",
    if_match: str | None = None,
    content_type: str | None = None,
) -> str:
    metadata = json.dumps(
        [method.upper(), path, query, if_match, content_type], separators=(",", ":")
    ).encode()
    return hashlib.sha256(metadata + b"\x00" + body).hexdigest()


def execute_write(
    sessions: sessionmaker,
    user_id: UUID,
    key: UUID,
    fingerprint: str,
    operation: Callable[[Session], WriteResult],
    request_id: str,
    *,
    authorize: Callable[[Session], None] | None = None,
    cipher: Fernet | None = None,
) -> WriteResult:
    lock_key = int.from_bytes(
        hashlib.sha256(user_id.bytes + key.bytes).digest()[:8], signed=True
    )
    with sessions.begin() as db:
        if not db.scalar(select(func.pg_try_advisory_xact_lock(lock_key))):
            raise Problem(409, "request_in_progress", {"Retry-After": "1"})
        if authorize is not None:
            authorize(db)
        now = utcnow()
        record = db.get(IdempotencyRecord, (user_id, key))
        if record is not None and record.expires_at > now:
            if record.request_hash != fingerprint:
                raise Problem(422, "idempotency_key_reuse")
            body = record.body
            if record.encrypted:
                if cipher is None:
                    raise Problem(503, "replay_unavailable")
                try:
                    body = cipher.decrypt(body)
                except InvalidToken:
                    raise Problem(503, "replay_unavailable") from None
            return WriteResult(record.status, body, record.headers)
        if record is not None:
            db.delete(record)
            db.flush()
        try:
            with db.begin_nested():
                result = operation(db)
                if not 200 <= result.status < 300:
                    raise ValueError("Write callbacks must return 2xx or raise Problem")
        except Problem as error:
            if (
                error.status not in (400, 404, 409, 413, 422)
                or error.code == "request_in_progress"
            ):
                raise
            payload = {
                "type": f"https://vscout.app/errors/{error.code}",
                "title": error.code.replace("_", " ").capitalize(),
                "status": error.status,
                "code": error.code,
                "requestId": request_id,
            }
            if error.status == 409:
                payload["current"] = None
            if error.status in (400, 422):
                payload["errors"] = []
            payload.update(error.extra)
            result = WriteResult(
                error.status,
                json.dumps(payload, separators=(",", ":")).encode(),
                {"content-type": "application/problem+json", **error.headers},
            )
        headers = {name.lower(): value for name, value in result.headers.items()}
        if set(headers) - {"content-type", "etag", "location"}:
            raise ValueError("Only representation headers may be stored for replay")
        db.add(
            IdempotencyRecord(
                user_id=user_id,
                key=key,
                request_hash=fingerprint,
                status=result.status,
                body=cipher.encrypt(result.body) if cipher is not None else result.body,
                encrypted=cipher is not None,
                headers=headers,
                expires_at=utcnow() + timedelta(days=7),
            )
        )
        return result


def prune_idempotency(db: Session) -> int:
    return db.execute(
        delete(IdempotencyRecord).where(IdempotencyRecord.expires_at <= utcnow())
    ).rowcount
