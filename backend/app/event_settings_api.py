import json
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Request, Response
from pydantic import ConfigDict, Field, field_validator, model_validator
from sqlalchemy import select, update

from app.account_sync import authorize_settings
from app.auth import WireModel, write_metadata
from app.change_log import publish
from app.errors import Problem
from app.event_state import ensure_event_settings, event_settings_payload
from app.idempotency import execute_write
from app.models import Event, EventSettings, RefreshSession, User
from app.security import utcnow
from app.settings_api import principal, result

router = APIRouter()


class GuestAccess(WireModel):
    model_config = ConfigDict(extra="ignore", strict=True)

    enabled: bool
    code: str | None = Field(
        default=None, min_length=6, max_length=6, pattern=r"^[2-9A-HJ-NP-Z]{6}$"
    )

    @field_validator("code", mode="before")
    @classmethod
    def uppercase(cls, value):
        if isinstance(value, str) and not value.isascii():
            raise ValueError("Guest codes must use ASCII letters and digits")
        return value.upper() if isinstance(value, str) else value

    @model_validator(mode="after")
    def enabled_code(self):
        if self.enabled and self.code is None:
            raise ValueError("Enabled guest access requires a code")
        return self


class RecommenderWeights(WireModel):
    model_config = ConfigDict(extra="allow", strict=True)

    segment_gap: float = 100
    last_chance: float = 60
    team_deficit: float = 10
    duplicate: float = -80
    soonness: float = -4
    our_match: float = 15
    watched: float = 5


class Recommender(WireModel):
    model_config = ConfigDict(extra="allow", strict=True)

    segments: int = Field(default=3, ge=1, le=5)
    target_per_segment: int = Field(default=1, ge=0, le=5)
    target_scouters_per_slot: int = Field(default=1, ge=1, le=4)
    max_scouters_per_slot: int = Field(default=2, ge=1, le=6)
    horizon_matches: int = Field(default=6, ge=1, le=20)
    spread_band: float = Field(default=10, ge=0, le=100)
    weights: RecommenderWeights = Field(default_factory=RecommenderWeights)


class PostScouting(WireModel):
    model_config = ConfigDict(extra="allow", strict=True)

    open_early: bool = False


class EventDocument(WireModel):
    model_config = ConfigDict(extra="allow", strict=True)

    followed_picklist_id: Annotated[str, Field(min_length=1, max_length=64)] | None = (
        None
    )
    scouting_open: bool = True
    guest_access: GuestAccess | None = None
    metric_weights: dict[str, float] | None = None
    recommender: Recommender | None = None
    game_overrides: Any = None
    post_scouting: PostScouting | None = None
    assignment_plan_id: Annotated[str, Field(min_length=1, max_length=64)] | None = None
    notes: str | None = None


class EventPut(WireModel):
    model_config = ConfigDict(extra="forbid")

    base_rev: int = Field(ge=1, strict=True)
    record: dict

    @field_validator("record")
    @classmethod
    def validate_record(cls, value):
        nonnullable = {
            "scoutingOpen",
            "guestAccess",
            "metricWeights",
            "recommender",
            "postScouting",
            "notes",
        }
        if any(key in value and value[key] is None for key in nonnullable):
            raise ValueError("Event configuration fields cannot be null")
        EventDocument.model_validate(value)
        json.dumps(value, allow_nan=False)
        return value


@router.put("/api/v1/events/{event_key}/settings")
def put_event_settings(
    event_key: Annotated[str, Path(pattern=r"^[0-9]{4}[a-z0-9]+$", max_length=48)],
    body: EventPut,
    request: Request,
    metadata=Depends(write_metadata),
):
    actor, family = principal(request, admin=True)
    key, fingerprint = metadata

    def authorize(db):
        authorize_settings(db, actor, family, admin=True)
        if db.get(Event, event_key) is not None:
            ensure_event_settings(db, event_key)

    def put(db):
        row = db.get(EventSettings, event_key)
        if row is None:
            raise Problem(404, "not_found", current=None)
        if row.rev != body.base_rev:
            raise Problem(409, "rev_conflict", current=event_settings_payload(row))
        updated = {
            **row.data,
            **{
                name: value
                for name, value in body.record.items()
                if name not in {"id", "eventKey", "rev", "updatedAt", "guestAccess"}
            },
        }
        if len(json.dumps(updated, allow_nan=False).encode()) > 131072:
            raise Problem(413, "payload_too_large")
        if "guestAccess" in body.record:
            guest = GuestAccess.model_validate(body.record["guestAccess"])
            if (
                guest.enabled
                and db.scalar(
                    select(EventSettings.event_key)
                    .where(
                        EventSettings.event_key != event_key,
                        EventSettings.guest_enabled.is_(True),
                        EventSettings.guest_code == guest.code,
                    )
                    .limit(1)
                )
                is not None
            ):
                raise Problem(
                    409, "guest_code_taken", current=event_settings_payload(row)
                )
            rotated = guest.code != row.guest_code
            if rotated or (row.guest_enabled and not guest.enabled):
                db.execute(
                    update(RefreshSession)
                    .where(
                        RefreshSession.guest_event_key == event_key,
                        RefreshSession.user_id.in_(
                            select(User.id).where(User.role == "guest")
                        ),
                    )
                    .values(revoked=True)
                )
            if rotated:
                row.guest_rotated_at = utcnow()
            row.guest_enabled, row.guest_code = guest.enabled, guest.code
        row.data = updated
        row.rev += 1
        row.updated_at = utcnow()
        db.flush()
        payload = event_settings_payload(row)
        publish(
            db,
            f"event:{event_key}",
            "eventSettings",
            payload,
            actor_id=actor.id,
            op_id=key,
        )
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
