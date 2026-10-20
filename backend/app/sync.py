import json
from datetime import timedelta
from typing import Annotated
from uuid import UUID

from cryptography.fernet import InvalidToken
from fastapi import APIRouter, Query, Request
from sqlalchemy import and_, delete, insert, or_, select

from app.account_sync import (
    directory_payload,
    ensure_settings,
    settings_payload,
    team_settings_payload,
)
from app.auth import identity, iso, tokens_for
from app.errors import Problem
from app.event_state import ensure_event_settings, event_settings_payload
from app.models import (
    ChangeClock,
    ChangeRecord,
    Event,
    EventSettings,
    SyncSnapshot,
    SyncSnapshotItem,
    TeamSettings,
    User,
    UserSettings,
)
from app.reference_writes import SPECS as REFERENCE_SPECS
from app.reference_writes import lock_clock
from app.security import utcnow

router = APIRouter()
ENTITIES = {
    "global": {"event", "team", "user", "teamSettings"},
    "user": {"userSettings"},
    "event": {"eventTeam", "match", "eventSettings"},
}
SPECS = {
    **REFERENCE_SPECS,
    "user": (User, directory_payload, ("id",)),
    "userSettings": (UserSettings, settings_payload, ("user_id",)),
    "teamSettings": (TeamSettings, team_settings_payload, ("id",)),
    "eventSettings": (EventSettings, event_settings_payload, ("event_key",)),
}


def invalid_cursor():
    return Problem(
        422,
        "validation_failed",
        errors=[
            {
                "path": "query.cursors",
                "code": "invalid_cursor",
                "message": "Cursors must match the caller, scope, and requested entity",
            }
        ],
    )


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def parse_cursors(raw, entities):
    try:
        values = json.loads(raw, object_pairs_hook=unique_object) if raw else {}
        if not isinstance(values, dict) or values.keys() - set(entities):
            raise ValueError
        if any(
            not isinstance(value, str) or len(value) > 4096 for value in values.values()
        ):
            raise ValueError
        return values
    except (ValueError, TypeError, RecursionError):
        raise invalid_cursor() from None


def encode_cursor(cipher, user_id, scope, entity, state):
    payload = {
        **state,
        "purpose": "sync-v1",
        "user": str(user_id),
        "scope": scope,
        "entity": entity,
    }
    return cipher.encrypt(json.dumps(payload, separators=(",", ":")).encode()).decode()


def decode_cursor(cipher, token, user_id, scope, entity):
    try:
        value = json.loads(cipher.decrypt(token.encode()))
        if not isinstance(value, dict):
            raise ValueError
        if (
            value.get("purpose") != "sync-v1"
            or value.get("user") != str(user_id)
            or value.get("scope") != scope
            or value.get("entity") != entity
            or value.get("kind") not in ("snapshot", "delta")
            or type(value.get("position")) is not int
            or value["position"] < 0
            or type(value.get("expires")) is not int
        ):
            raise ValueError
        if value["kind"] == "snapshot":
            UUID(value["snapshot"])
            if type(value.get("offset")) is not int or value["offset"] < 0:
                raise ValueError
        if value["expires"] <= int(utcnow().timestamp()):
            raise Problem(410, "cursor_expired")
        return value
    except (InvalidToken, ValueError, TypeError, KeyError, RecursionError):
        raise invalid_cursor() from None


def delta_state(position):
    return {
        "kind": "delta",
        "position": position,
        "expires": int((utcnow() + timedelta(days=30)).timestamp()),
    }


def create_snapshot(db, user_id, scope, entity, watermark):
    model, serialize, keys = SPECS[entity]
    statement = select(model)
    if entity == "user":
        statement = statement.where(User.role != "guest")
    if scope.startswith("user:"):
        statement = statement.where(UserSettings.user_id == user_id)
    if scope.startswith("event:"):
        statement = statement.where(model.event_key == scope.removeprefix("event:"))
    rows = db.scalars(statement.order_by(*(getattr(model, key) for key in keys)))
    snapshot = SyncSnapshot(
        user_id=user_id,
        scope=scope,
        entity=entity,
        watermark=watermark,
        expires_at=utcnow() + timedelta(days=1),
    )
    db.add(snapshot)
    db.flush()
    items = []
    for ordinal, row in enumerate(rows, 1):
        payload = serialize(row)
        items.append(
            {
                "snapshot_id": snapshot.id,
                "ordinal": ordinal,
                "envelope": {
                    "v": 1,
                    "entity": entity,
                    "op": "upsert",
                    "id": payload["id"],
                    "rev": payload["rev"],
                    "ts": payload["updatedAt"],
                    "eventKey": scope.removeprefix("event:")
                    if scope.startswith("event:")
                    else None,
                    "data": payload,
                },
            }
        )
    if items:
        db.execute(insert(SyncSnapshotItem), items)
    return {
        "kind": "snapshot",
        "snapshot": str(snapshot.id),
        "offset": 0,
        "position": watermark,
        "expires": int(snapshot.expires_at.timestamp()),
    }


def snapshot_page(db, user_id, scope, entity, state, limit):
    snapshot = db.scalar(
        select(SyncSnapshot)
        .where(SyncSnapshot.id == UUID(state["snapshot"]))
        .with_for_update(read=True)
    )
    if snapshot is None or snapshot.expires_at <= utcnow():
        raise Problem(410, "cursor_expired")
    if (
        snapshot.user_id != user_id
        or snapshot.scope != scope
        or snapshot.entity != entity
        or snapshot.watermark != state["position"]
    ):
        raise invalid_cursor()
    rows = db.scalars(
        select(SyncSnapshotItem)
        .where(
            SyncSnapshotItem.snapshot_id == snapshot.id,
            SyncSnapshotItem.ordinal > state["offset"],
        )
        .order_by(SyncSnapshotItem.ordinal)
        .limit(limit + 1)
    ).all()
    taken = rows[:limit]
    if len(rows) > limit:
        next_state = {
            **state,
            "offset": taken[-1].ordinal if taken else state["offset"],
        }
    else:
        next_state = delta_state(snapshot.watermark)
    return [row.envelope for row in taken], next_state


def delta_query(scope, states, watermark):
    conditions = [
        and_(ChangeRecord.entity == entity, ChangeRecord.position > state["position"])
        for entity, state in states.items()
        if state["kind"] == "delta"
    ]
    if not conditions:
        return None
    return (
        select(ChangeRecord)
        .where(
            ChangeRecord.scope == scope,
            ChangeRecord.position <= watermark,
            or_(*conditions),
        )
        .order_by(ChangeRecord.position)
    )


def pull_changes(db, user_id, scope, entities, cursors, cipher, limit):
    states = {
        entity: decode_cursor(cipher, token, user_id, scope, entity)
        for entity, token in cursors.items()
        if token
    }
    missing = set(entities) - states.keys()
    if missing:
        lock_clock(db)
        if scope.startswith("user:"):
            ensure_settings(db, user_id)
        if "eventSettings" in missing:
            event_key = scope.removeprefix("event:")
            if db.get(Event, event_key) is not None:
                ensure_event_settings(db, event_key)
        watermark = lock_clock(db).position
        for entity in sorted(missing):
            states[entity] = create_snapshot(db, user_id, scope, entity, watermark)
    watermark = db.scalar(select(ChangeClock.position).where(ChangeClock.id == 1))
    if any(state["position"] > watermark for state in states.values()):
        raise Problem(410, "cursor_expired")
    changes = []
    if any(state["kind"] == "snapshot" for state in states.values()):
        for entity in sorted(entities):
            if states[entity]["kind"] == "snapshot":
                items, states[entity] = snapshot_page(
                    db, user_id, scope, entity, states[entity], limit - len(changes)
                )
                changes.extend(items)
        has_more = any(state["kind"] == "snapshot" for state in states.values())
        statement = delta_query(scope, states, watermark)
        if statement is not None:
            has_more = has_more or db.scalar(statement.limit(1)) is not None
    else:
        rows = db.scalars(delta_query(scope, states, watermark).limit(limit + 1)).all()
        has_more = len(rows) > limit
        selected = rows[:limit]
        cutoff = selected[-1].position if has_more else watermark
        changes = [row.envelope for row in selected]
        states = {
            entity: delta_state(max(state["position"], cutoff))
            for entity, state in states.items()
        }
    return {
        "changes": changes,
        "cursors": {
            entity: encode_cursor(cipher, user_id, scope, entity, states[entity])
            for entity in entities
        },
        "hasMore": has_more,
        "serverTime": iso(utcnow()),
    }


@router.get("/api/v1/sync/changes")
def changes(
    request: Request,
    scope: Annotated[
        str, Query(pattern=r"^(global|user|event:[0-9]{4}[a-z0-9]+)$", max_length=54)
    ],
    entities: Annotated[str, Query(min_length=1, max_length=256)],
    cursors: Annotated[str, Query(max_length=16384)] = "",
    limit: Annotated[int, Query(ge=1, le=2000)] = 500,
):
    user, _ = identity(request)
    if user.role not in ("admin", "scouter"):
        raise Problem(403, "role_required")
    selected = entities.split(",")
    supported = ENTITIES.get("event" if scope.startswith("event:") else scope, set())
    if len(set(selected)) != len(selected) or not set(selected) <= supported:
        raise Problem(
            422,
            "validation_failed",
            errors=[
                {
                    "path": "query.entities",
                    "code": "unsupported_entities",
                    "message": "Requested entities are not implemented for this scope",
                }
            ],
        )
    supplied = parse_cursors(cursors, selected)
    if scope == "user":
        scope = f"user:{user.id}"
    with request.app.state.sessions.begin() as db:
        if (
            scope.startswith("event:")
            and db.get(Event, scope.removeprefix("event:")) is None
            and db.scalar(
                select(ChangeRecord.position)
                .where(ChangeRecord.scope == scope)
                .limit(1)
            )
            is None
        ):
            raise Problem(404, "not_found")
        return pull_changes(
            db, user.id, scope, selected, supplied, tokens_for(request).cipher, limit
        )


def prune_snapshots(db):
    return db.execute(
        delete(SyncSnapshot).where(SyncSnapshot.expires_at <= utcnow())
    ).rowcount
