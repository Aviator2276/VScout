import json
import secrets
from importlib.resources import files
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from pydantic import ConfigDict, Field, StrictBool, field_validator, model_validator
from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert

from app.account_sync import (
    directory_payload,
    ensure_settings,
    publish,
    settings_payload,
)
from app.auth import WireModel, identity, iso, tokens_for, write_metadata
from app.errors import Problem
from app.idempotency import WriteResult, execute_write
from app.models import RefreshSession, User, UserSettings
from app.reference_writes import lock_clock
from app.security import password_hasher, utcnow

router = APIRouter(prefix="/api/v1/admin/users")
WORDS = tuple(files("app").joinpath("passphrase_words.txt").read_text().splitlines())


class CreateUser(WireModel):
    model_config = ConfigDict(extra="forbid")

    username: str = Field(
        min_length=1, max_length=128, pattern=r"^[a-z0-9][a-z0-9._-]*$"
    )
    display_name: str = Field(min_length=1, max_length=128)
    role: Literal["admin", "scouter"] = "scouter"

    @field_validator("username", mode="before")
    @classmethod
    def normalize_username(cls, value):
        return value.strip().lower() if isinstance(value, str) else value

    @field_validator("display_name", mode="before")
    @classmethod
    def normalize_name(cls, value):
        return value.strip() if isinstance(value, str) else value


class PatchUser(WireModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["admin", "scouter"] | None = None
    active: StrictBool | None = None
    scouter_level: Literal["new", "experienced"] | None = None

    @model_validator(mode="after")
    def nonempty_patch(self):
        if not self.model_fields_set or any(
            getattr(self, name) is None for name in self.model_fields_set
        ):
            raise ValueError("Supply at least one non-null field")
        return self


def generate_passphrase():
    return (
        "-".join(secrets.choice(WORDS) for _ in range(3))
        + f"-{secrets.randbelow(100):02d}"
    )


def admin_identity(request):
    user, family = identity(request)
    if user.role != "admin":
        raise Problem(403, "role_required")
    return user, family


def account_payload(user, settings):
    return {
        "id": str(user.id),
        "username": user.username,
        "displayName": user.display_name,
        "role": user.role,
        "active": user.active,
        "rev": user.rev,
        "updatedAt": iso(user.updated_at),
        "scouterLevel": (settings.data if settings else {}).get("scouterLevel", "new"),
    }


def json_result(status, payload):
    return WriteResult(
        status,
        json.dumps(payload, separators=(",", ":")).encode(),
        {"content-type": "application/json"},
    )


def admin_write(request, metadata, operation, encrypted=False):
    actor, family = admin_identity(request)
    request.state.account_actor_id = actor.id

    def authorize(db):
        db.execute(select(func.pg_advisory_xact_lock(867230, 1)))
        lock_clock(db)
        current = db.scalar(select(User).where(User.id == actor.id).with_for_update())
        session = db.scalar(
            select(RefreshSession)
            .where(RefreshSession.id == family.id)
            .with_for_update()
        )
        if (
            current is None
            or not current.active
            or current.auth_version != actor.auth_version
            or session is None
            or session.revoked
            or session.expires_at <= utcnow()
            or session.auth_version != current.auth_version
        ):
            raise Problem(401, "token_invalid")
        if current.role != "admin":
            raise Problem(403, "role_required")

    key, fingerprint = metadata
    result = execute_write(
        request.app.state.sessions,
        actor.id,
        key,
        fingerprint,
        operation,
        request.state.request_id,
        authorize=authorize,
        cipher=tokens_for(request).cipher if encrypted else None,
    )
    return Response(result.body, status_code=result.status, headers=result.headers)


def target_user(db, user_id):
    user = db.scalar(
        select(User).where(User.id == user_id, User.role != "guest").with_for_update()
    )
    if user is None:
        raise Problem(404, "not_found", current=None)
    return user


def revoke_user(db, user):
    user.auth_version += 1
    db.execute(
        update(RefreshSession)
        .where(RefreshSession.user_id == user.id)
        .values(revoked=True)
    )


@router.get("")
def list_users(request: Request):
    admin_identity(request)
    with request.app.state.sessions() as db:
        rows = db.execute(
            select(User, UserSettings)
            .outerjoin(UserSettings, UserSettings.user_id == User.id)
            .where(User.role != "guest")
            .order_by(User.username, User.id)
        )
        return {"items": [account_payload(user, settings) for user, settings in rows]}


@router.post("", status_code=201)
def create_user(body: CreateUser, request: Request, metadata=Depends(write_metadata)):
    def create(db):
        passphrase = generate_passphrase()
        user = db.scalar(
            insert(User)
            .values(
                username=body.username,
                display_name=body.display_name,
                role=body.role,
                password_hash=password_hasher.hash(passphrase),
            )
            .on_conflict_do_nothing(index_elements=[User.username])
            .returning(User)
        )
        if user is None:
            raise Problem(409, "username_taken")
        settings = ensure_settings(
            db, user.id, actor_id=request.state.account_actor_id, op_id=metadata[0]
        )
        db.flush()
        publish(
            db,
            "global",
            "user",
            directory_payload(user),
            actor_id=request.state.account_actor_id,
            op_id=metadata[0],
        )
        return json_result(
            201, {"user": account_payload(user, settings), "passphrase": passphrase}
        )

    return admin_write(request, metadata, create, encrypted=True)


@router.patch("/{user_id}")
def patch_user(
    user_id: UUID, body: PatchUser, request: Request, metadata=Depends(write_metadata)
):
    def patch(db):
        user = target_user(db, user_id)
        settings = db.get(UserSettings, user.id)
        settings_changed = False
        role = body.role if body.role is not None else user.role
        active = body.active if body.active is not None else user.active
        if user.role == "admin" and user.active and (role != "admin" or not active):
            count = db.scalar(
                select(func.count())
                .select_from(User)
                .where(User.role == "admin", User.active.is_(True))
            )
            if count <= 1:
                raise Problem(
                    409, "last_admin", current=account_payload(user, settings)
                )
        changed = role != user.role or active != user.active
        if role != user.role or (user.active and not active):
            revoke_user(db, user)
        user.role, user.active = role, active
        if body.scouter_level is not None:
            if settings is None:
                settings = UserSettings(
                    user_id=user.id, data={"scouterLevel": body.scouter_level}
                )
                db.add(settings)
                settings_changed = True
                changed = True
            elif settings.data.get("scouterLevel") != body.scouter_level:
                settings.data = {**settings.data, "scouterLevel": body.scouter_level}
                settings.rev += 1
                settings.updated_at = utcnow()
                settings_changed = True
                changed = True
        if changed:
            user.rev += 1
            user.updated_at = utcnow()
        db.flush()
        actor_id = request.state.account_actor_id
        if settings_changed:
            publish(
                db,
                f"user:{user.id}",
                "userSettings",
                settings_payload(settings),
                actor_id=actor_id,
                op_id=metadata[0],
            )
        if changed:
            publish(
                db,
                "global",
                "user",
                directory_payload(user),
                actor_id=actor_id,
                op_id=metadata[0],
            )
        return json_result(200, account_payload(user, settings))

    return admin_write(request, metadata, patch)


@router.post("/{user_id}/revoke-sessions", status_code=204)
def revoke_sessions(user_id: UUID, request: Request, metadata=Depends(write_metadata)):
    def revoke(db):
        user = target_user(db, user_id)
        revoke_user(db, user)
        user.rev += 1
        db.flush()
        publish(
            db,
            "global",
            "user",
            directory_payload(user),
            actor_id=request.state.account_actor_id,
            op_id=metadata[0],
        )
        return WriteResult(204)

    return admin_write(request, metadata, revoke)
