from sqlalchemy import select

from app.auth import iso
from app.change_log import lock_clock, publish
from app.errors import Problem
from app.models import RefreshSession, User, UserSettings
from app.security import utcnow


def directory_payload(user):
    return {
        "id": str(user.id),
        "username": user.username,
        "displayName": user.display_name,
        "role": user.role,
        "active": user.active,
        "rev": user.rev,
        "updatedAt": iso(user.updated_at),
    }


def settings_payload(row):
    return {
        **row.data,
        "id": str(row.user_id),
        "userId": str(row.user_id),
        "rev": row.rev,
        "updatedAt": iso(row.updated_at),
    }


def team_settings_payload(row):
    return {
        "id": row.id,
        "teamNumber": row.team_number,
        "rev": row.rev,
        "updatedAt": iso(row.updated_at),
    }


def ensure_settings(db, user_id, *, actor_id=None, op_id=None):
    lock_clock(db)
    row = db.get(UserSettings, user_id)
    if row is None:
        row = UserSettings(user_id=user_id, data={"v": 1, "scouterLevel": "new"})
        db.add(row)
        db.flush()
        publish(
            db,
            f"user:{user_id}",
            "userSettings",
            settings_payload(row),
            actor_id=actor_id,
            op_id=op_id,
        )
    return row


def authorize_settings(db, actor, family, admin=False):
    lock_clock(db)
    current = db.scalar(select(User).where(User.id == actor.id).with_for_update())
    session = db.scalar(
        select(RefreshSession).where(RefreshSession.id == family.id).with_for_update()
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
    if current.role not in (("admin",) if admin else ("admin", "scouter")):
        raise Problem(403, "role_required")
    return current
