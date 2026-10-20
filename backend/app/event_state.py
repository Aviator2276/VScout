from app.auth import iso
from app.change_log import lock_clock, publish
from app.models import EventSettings, ReferenceState
from app.security import utcnow


def event_settings_payload(row):
    return {
        **row.data,
        "id": row.event_key,
        "eventKey": row.event_key,
        "rev": row.rev,
        "updatedAt": iso(row.updated_at),
        "guestAccess": {
            "enabled": row.guest_enabled,
            "code": row.guest_code,
            "rotatedAt": iso(row.guest_rotated_at) if row.guest_rotated_at else None,
        },
    }


def ensure_event_settings(db, event_key):
    lock_clock(db)
    row = db.get(EventSettings, event_key)
    if row is None:
        floor = db.get(
            ReferenceState, (f"event:{event_key}", "eventSettings", event_key)
        )
        row = EventSettings(
            event_key=event_key,
            rev=floor.rev + 1 if floor else 1,
            data={"scoutingOpen": True, "followedPicklistId": None},
        )
        db.add(row)
        db.flush()
        publish(db, f"event:{event_key}", "eventSettings", event_settings_payload(row))
    return row


def delete_event_settings(db, event_key, *, actor_id=None, op_id=None):
    lock_clock(db)
    row = db.get(EventSettings, event_key)
    if row is None:
        return
    payload = event_settings_payload(row)
    payload.update(rev=row.rev + 1, updatedAt=iso(utcnow()))
    scope = f"event:{event_key}"
    envelope = publish(
        db,
        scope,
        "eventSettings",
        payload,
        actor_id=actor_id,
        op_id=op_id,
        deleted=True,
    )
    floor = db.get(ReferenceState, (scope, "eventSettings", event_key))
    if floor is None:
        floor = ReferenceState(scope=scope, entity="eventSettings", record_id=event_key)
        db.add(floor)
    floor.rev, floor.content_hash, floor.envelope = payload["rev"], None, envelope
    db.delete(row)
    db.flush()
