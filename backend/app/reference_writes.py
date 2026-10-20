import hashlib
import json
from datetime import UTC, datetime

from sqlalchemy.orm import Session

from app.change_log import lock_clock
from app.event_state import delete_event_settings, ensure_event_settings
from app.models import (
    ChangeRecord,
    Event,
    EventTeam,
    Match,
    ReferenceState,
    Team,
)
from app.reference import event_payload, event_team_payload, match_payload, team_payload
from app.security import utcnow

SPECS = {
    "event": (Event, event_payload, ("id",)),
    "team": (Team, team_payload, ("number",)),
    "eventTeam": (EventTeam, event_team_payload, ("event_key", "team_number")),
    "match": (Match, match_payload, ("id",)),
}


def content_hash(payload):
    content = {
        key: value for key, value in payload.items() if key not in ("rev", "updatedAt")
    }
    return hashlib.sha256(
        json.dumps(
            content, sort_keys=True, separators=(",", ":"), allow_nan=False
        ).encode()
    ).hexdigest()


def normalize(model, values):
    columns = {
        column.key: column
        for column in model.__table__.columns
        if column.key not in ("rev", "updated_at")
    }
    if values.keys() - columns.keys():
        raise ValueError("Unexpected reference fields")
    result = {}
    for key, column in columns.items():
        if key in values:
            value = values[key]
        elif column.default is not None:
            value = (
                column.default.arg(None)
                if column.default.is_callable
                else column.default.arg
            )
        elif column.nullable:
            value = None
        else:
            raise ValueError(f"Missing reference field: {key}")
        if isinstance(value, datetime):
            if value.tzinfo is None or value.utcoffset() is None:
                raise ValueError("Reference timestamps must be timezone-aware")
            value = value.astimezone(UTC)
        result[key] = value
    return result


def identity(entity, values):
    if entity == "team":
        return "global", str(values["number"])
    if entity == "event":
        return "global", values["id"]
    event_key = values["event_key"]
    record_id = (
        f"{event_key}_{values['team_number']}"
        if entity == "eventTeam"
        else values["id"]
    )
    return f"event:{event_key}", record_id


def append_change(
    db, clock, state, scope, entity, record_id, rev, digest, payload, actor_id, op_id
):
    now = utcnow()
    envelope = {
        "v": 1,
        "entity": entity,
        "op": "upsert" if payload is not None else "delete",
        "id": record_id,
        "rev": rev,
        "eventKey": scope.removeprefix("event:")
        if scope.startswith("event:")
        else None,
        "ts": payload["updatedAt"]
        if payload is not None
        else now.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
    }
    if payload is not None:
        envelope["data"] = payload
    if actor_id is not None:
        envelope["actorId"] = str(actor_id)
    if op_id is not None:
        envelope["opId"] = str(op_id)
    clock.position += 1
    db.add(
        ChangeRecord(
            position=clock.position,
            scope=scope,
            entity=entity,
            envelope=envelope,
            recorded_at=now,
        )
    )
    if state is None:
        state = ReferenceState(scope=scope, entity=entity, record_id=record_id)
        db.add(state)
    state.rev, state.content_hash, state.envelope = rev, digest, envelope
    db.flush()
    return envelope


def upsert_reference(
    db: Session, entity: str, values: dict, *, actor_id=None, op_id=None
):
    with db.begin_nested():
        model, serialize, keys = SPECS[entity]
        values = normalize(model, values)
        scope, record_id = identity(entity, values)
        candidate = model(**values, rev=1, updated_at=utcnow())
        digest = content_hash(serialize(candidate))
        clock = lock_clock(db)
        row = db.get(model, tuple(values[key] for key in keys), populate_existing=True)
        state = db.get(
            ReferenceState, (scope, entity, record_id), populate_existing=True
        )
        if row is not None:
            if entity == "event":
                ensure_event_settings(db, row.id)
            existing_hash = content_hash(serialize(row))
            if state is not None and (
                state.content_hash != existing_hash or state.rev != row.rev
            ):
                raise ValueError(
                    "Reference data changed outside the change-log transaction"
                )
            if existing_hash == digest:
                if state is not None:
                    return None
                return append_change(
                    db,
                    clock,
                    None,
                    scope,
                    entity,
                    record_id,
                    row.rev,
                    digest,
                    serialize(row),
                    actor_id,
                    op_id,
                )
            row.rev += 1
            row.updated_at = utcnow()
            for key, value in values.items():
                setattr(row, key, value)
        else:
            if state is not None and state.content_hash is not None:
                raise ValueError(
                    "Reference data deleted outside the change-log transaction"
                )
            row = candidate
            row.rev = state.rev + 1 if state is not None else 1
            row.updated_at = utcnow()
            db.add(row)
        db.flush()
        change = append_change(
            db,
            clock,
            state,
            scope,
            entity,
            record_id,
            row.rev,
            digest,
            serialize(row),
            actor_id,
            op_id,
        )
        if entity == "event":
            ensure_event_settings(db, row.id)
        return change


def delete_reference(
    db: Session, entity: str, identity_values: dict, *, actor_id=None, op_id=None
):
    with db.begin_nested():
        model, serialize, keys = SPECS[entity]
        scope, record_id = identity(entity, identity_values)
        clock = lock_clock(db)
        row = db.get(
            model, tuple(identity_values[key] for key in keys), populate_existing=True
        )
        state = db.get(
            ReferenceState, (scope, entity, record_id), populate_existing=True
        )
        if row is None:
            if state is not None and state.content_hash is not None:
                raise ValueError(
                    "Reference data deleted outside the change-log transaction"
                )
            return None
        if state is not None and (
            state.content_hash != content_hash(serialize(row)) or state.rev != row.rev
        ):
            raise ValueError(
                "Reference data changed outside the change-log transaction"
            )
        if (
            entity in ("match", "eventTeam")
            and row.event_key != identity_values["event_key"]
        ):
            raise ValueError("Reference scope does not match the record")
        rev = row.rev + 1
        if entity == "event":
            delete_event_settings(db, row.id, actor_id=actor_id, op_id=op_id)
        db.delete(row)
        db.flush()
        return append_change(
            db, clock, state, scope, entity, record_id, rev, None, None, actor_id, op_id
        )
