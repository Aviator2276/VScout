import json
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from pydantic import ConfigDict, Field, field_validator

from app.account_sync import (
    authorize_settings,
    directory_payload,
    ensure_settings,
    publish,
    settings_payload,
    team_settings_payload,
)
from app.auth import WireModel, identity, write_metadata
from app.errors import Problem
from app.idempotency import WriteResult, execute_write
from app.models import TeamSettings, User, UserSettings
from app.security import utcnow
from app.settings_schema import PreferenceDocument

router = APIRouter()
RESERVED = {"id", "userId", "rev", "updatedAt"}


class SettingsPatch(WireModel):
    model_config = ConfigDict(extra="forbid")

    base_rev: int = Field(ge=0, strict=True)
    patch: dict

    @field_validator("patch")
    @classmethod
    def valid_patch(cls, value):
        if RESERVED & value.keys():
            raise ValueError("Record metadata cannot be patched")
        if value.get("v") is not None and type(value["v"]) is not int:
            raise ValueError("Invalid settings version")
        PreferenceDocument.model_validate(
            {k: v for k, v in value.items() if v is not None}
        )
        json.dumps(value, allow_nan=False)
        return value


class TeamRecord(WireModel):
    model_config = ConfigDict(extra="forbid")

    team_number: Annotated[int, Field(ge=1, le=99999, strict=True)] | None


class TeamPut(WireModel):
    model_config = ConfigDict(extra="forbid")

    base_rev: int = Field(ge=1, strict=True)
    record: TeamRecord


def result(payload):
    return WriteResult(
        200,
        json.dumps(payload, separators=(",", ":")).encode(),
        {"content-type": "application/json"},
    )


def principal(request, admin=False):
    actor, family = identity(request)
    if actor.role not in (("admin",) if admin else ("admin", "scouter")):
        raise Problem(403, "role_required")
    return actor, family


@router.get("/api/v1/me/settings")
def get_settings(request: Request):
    actor, family = principal(request)
    with request.app.state.sessions.begin() as db:
        authorize_settings(db, actor, family)
        return settings_payload(ensure_settings(db, actor.id))


@router.patch("/api/v1/me/settings")
def patch_settings(
    body: SettingsPatch, request: Request, metadata=Depends(write_metadata)
):
    actor, family = principal(request)
    key, fingerprint = metadata

    def authorize(db):
        authorize_settings(db, actor, family)
        ensure_settings(db, actor.id)

    def patch(db):
        row = db.get(UserSettings, actor.id)
        if body.base_rev != row.rev:
            raise Problem(409, "rev_conflict", current=settings_payload(row))
        updated = dict(row.data)
        for name, value in body.patch.items():
            if value is None:
                updated.pop(name, None)
            else:
                updated[name] = value
        if len(json.dumps(updated, allow_nan=False).encode()) > 131072:
            raise Problem(413, "payload_too_large")
        old_level = row.data.get("scouterLevel", "new")
        row.data = updated
        row.rev += 1
        row.updated_at = utcnow()
        db.flush()
        payload = settings_payload(row)
        publish(
            db,
            f"user:{actor.id}",
            "userSettings",
            payload,
            actor_id=actor.id,
            op_id=key,
        )
        if old_level != updated.get("scouterLevel", "new"):
            user = db.get(User, actor.id)
            user.rev += 1
            user.updated_at = utcnow()
            db.flush()
            publish(
                db,
                "global",
                "user",
                directory_payload(user),
                actor_id=actor.id,
                op_id=key,
            )
        return result(payload)

    stored = execute_write(
        request.app.state.sessions,
        actor.id,
        key,
        fingerprint,
        patch,
        request.state.request_id,
        authorize=authorize,
    )
    return Response(stored.body, status_code=stored.status, headers=stored.headers)


@router.put("/api/v1/team-settings")
def put_team_settings(
    body: TeamPut, request: Request, metadata=Depends(write_metadata)
):
    actor, family = principal(request, admin=True)
    key, fingerprint = metadata

    def authorize(db):
        authorize_settings(db, actor, family, admin=True)

    def put(db):
        row = db.get(TeamSettings, "team")
        if body.base_rev != row.rev:
            raise Problem(409, "rev_conflict", current=team_settings_payload(row))
        row.team_number = body.record.team_number
        row.rev += 1
        row.updated_at = utcnow()
        db.flush()
        payload = team_settings_payload(row)
        publish(db, "global", "teamSettings", payload, actor_id=actor.id, op_id=key)
        return result(payload)

    stored = execute_write(
        request.app.state.sessions,
        actor.id,
        key,
        fingerprint,
        put,
        request.state.request_id,
        authorize=authorize,
    )
    return Response(stored.body, status_code=stored.status, headers=stored.headers)
