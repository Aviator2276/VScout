from sqlalchemy import select

from app.models import ChangeClock, ChangeRecord
from app.security import utcnow


def lock_clock(db):
    clock = db.scalar(
        select(ChangeClock)
        .where(ChangeClock.id == 1)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if clock is None:
        raise RuntimeError("Change clock is missing; apply migrations")
    return clock


def publish(db, scope, entity, payload, *, actor_id=None, op_id=None, deleted=False):
    clock = lock_clock(db)
    envelope = {
        "v": 1,
        "entity": entity,
        "op": "delete" if deleted else "upsert",
        "id": payload["id"],
        "rev": payload["rev"],
        "eventKey": scope.removeprefix("event:")
        if scope.startswith("event:")
        else None,
        "ts": payload["updatedAt"],
    }
    if not deleted:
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
            recorded_at=utcnow(),
        )
    )
    db.flush()
    return envelope
