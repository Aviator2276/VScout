from datetime import date, datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class ChangeClock(Base):
    __tablename__ = "change_clock"
    __table_args__ = (
        CheckConstraint("id = 1", name="singleton"),
        CheckConstraint("position >= 0", name="nonnegative_position"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    position: Mapped[int] = mapped_column(BigInteger)


class ChangeRecord(Base):
    __tablename__ = "change_records"
    __table_args__ = (
        CheckConstraint("position >= 1", name="positive_position"),
        Index("ix_change_records_scope_position", "scope", "position"),
    )

    position: Mapped[int] = mapped_column(
        BigInteger, primary_key=True, autoincrement=False
    )
    scope: Mapped[str] = mapped_column(String(128))
    entity: Mapped[str] = mapped_column(String(32))
    envelope: Mapped[dict] = mapped_column(JSON)
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class ReferenceState(Base):
    __tablename__ = "reference_states"
    __table_args__ = (CheckConstraint("rev >= 1", name="positive_rev"),)

    scope: Mapped[str] = mapped_column(String(128), primary_key=True)
    entity: Mapped[str] = mapped_column(String(32), primary_key=True)
    record_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    rev: Mapped[int]
    content_hash: Mapped[str | None] = mapped_column(String(64))
    envelope: Mapped[dict] = mapped_column(JSON)


class SyncSnapshot(Base):
    __tablename__ = "sync_snapshots"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    scope: Mapped[str] = mapped_column(String(128))
    entity: Mapped[str] = mapped_column(String(32))
    watermark: Mapped[int] = mapped_column(BigInteger)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class SyncSnapshotItem(Base):
    __tablename__ = "sync_snapshot_items"
    __table_args__ = (CheckConstraint("ordinal >= 1", name="positive_ordinal"),)

    snapshot_id: Mapped[UUID] = mapped_column(
        ForeignKey("sync_snapshots.id", ondelete="CASCADE"), primary_key=True
    )
    ordinal: Mapped[int] = mapped_column(primary_key=True)
    envelope: Mapped[dict] = mapped_column(JSON)


class ReferenceRevision:
    rev: Mapped[int] = mapped_column(default=1)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Event(ReferenceRevision, Base):
    __tablename__ = "events"
    __table_args__ = (
        CheckConstraint("id ~ '^[0-9]{4}[a-z0-9]+$'", name="valid_event_key"),
        CheckConstraint(
            "year = substring(id from 1 for 4)::integer", name="event_year"
        ),
        CheckConstraint("end_date >= start_date", name="date_order"),
        CheckConstraint("rev >= 1", name="positive_rev"),
    )

    id: Mapped[str] = mapped_column(String(48), primary_key=True)
    name: Mapped[str] = mapped_column(String(256))
    year: Mapped[int] = mapped_column(index=True)
    game_id: Mapped[str] = mapped_column(String(40))
    event_type: Mapped[str] = mapped_column(String(64))
    start_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date] = mapped_column(Date)
    timezone: Mapped[str] = mapped_column(String(128))


class EventSettings(Base):
    __tablename__ = "event_settings"
    __table_args__ = (
        CheckConstraint("rev >= 1", name="positive_rev"),
        CheckConstraint(
            "NOT guest_enabled OR guest_code IS NOT NULL", name="enabled_code"
        ),
        CheckConstraint(
            "guest_code IS NULL OR guest_code ~ '^[2-9A-HJ-NP-Z]{6}$'",
            name="valid_guest_code",
        ),
        Index(
            "uq_event_settings_active_guest_code",
            "guest_code",
            unique=True,
            postgresql_where=text("guest_enabled"),
        ),
    )

    event_key: Mapped[str] = mapped_column(
        ForeignKey("events.id", ondelete="CASCADE"), primary_key=True
    )
    data: Mapped[dict] = mapped_column(JSON, default=dict)
    guest_enabled: Mapped[bool] = mapped_column(default=False)
    guest_code: Mapped[str | None] = mapped_column(String(6))
    guest_rotated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    rev: Mapped[int] = mapped_column(default=1)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Team(ReferenceRevision, Base):
    __tablename__ = "teams"
    __table_args__ = (
        CheckConstraint("number BETWEEN 1 AND 99999", name="valid_team_number"),
        CheckConstraint("rev >= 1", name="positive_rev"),
    )

    number: Mapped[int] = mapped_column(primary_key=True)
    nickname: Mapped[str] = mapped_column(String(256))
    city: Mapped[str | None] = mapped_column(String(256))
    rookie_year: Mapped[int | None]


class EventTeam(ReferenceRevision, Base):
    __tablename__ = "event_teams"
    __table_args__ = (
        CheckConstraint("rank IS NULL OR rank >= 1", name="positive_rank"),
        CheckConstraint("rev >= 1", name="positive_rev"),
    )

    event_key: Mapped[str] = mapped_column(ForeignKey("events.id"), primary_key=True)
    team_number: Mapped[int] = mapped_column(
        ForeignKey("teams.number"), primary_key=True
    )
    rank: Mapped[int | None]
    record: Mapped[dict | None] = mapped_column(JSON)
    ranking_points: Mapped[float | None] = mapped_column(Float)
    pit_location: Mapped[str | None] = mapped_column(String(128))
    stats: Mapped[dict] = mapped_column(JSON, default=dict)
    stats_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Match(ReferenceRevision, Base):
    __tablename__ = "matches"
    __table_args__ = (
        UniqueConstraint("event_key", "comp_level", "set_number", "match_number"),
        CheckConstraint(
            "comp_level IN ('qm', 'ef', 'qf', 'sf', 'f')", name="valid_comp_level"
        ),
        CheckConstraint(
            "set_number >= 1 AND match_number >= 1", name="positive_match_numbers"
        ),
        CheckConstraint(
            "comp_level != 'qm' OR set_number = 1", name="qualification_set"
        ),
        CheckConstraint(
            "id = event_key || '_' || comp_level || "
            "CASE WHEN comp_level = 'qm' THEN match_number::text "
            "ELSE set_number::text || 'm' || match_number::text END",
            name="consistent_match_key",
        ),
        CheckConstraint(
            "winning_alliance IS NULL OR winning_alliance IN ('red', 'blue')",
            name="valid_winner",
        ),
        CheckConstraint("rev >= 1", name="positive_rev"),
    )

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    event_key: Mapped[str] = mapped_column(ForeignKey("events.id"), index=True)
    comp_level: Mapped[str] = mapped_column(String(2))
    set_number: Mapped[int]
    match_number: Mapped[int]
    scheduled_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    predicted_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    predicted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    actual_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    alliances: Mapped[dict] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String(64), default="scheduled")
    winning_alliance: Mapped[str | None] = mapped_column(String(4))
    score_breakdown: Mapped[dict | None] = mapped_column(JSON)
    video_keys: Mapped[list[str]] = mapped_column(JSON, default=list)


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("role IN ('admin', 'scouter', 'guest')", name="valid_role"),
        CheckConstraint("auth_version >= 1", name="positive_auth_version"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    username: Mapped[str] = mapped_column(String(128), unique=True)
    display_name: Mapped[str] = mapped_column(String(128))
    password_hash: Mapped[str | None] = mapped_column(String(512))
    role: Mapped[str] = mapped_column(String(16), default="scouter")
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    rev: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    auth_version: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class UserSettings(Base):
    __tablename__ = "user_settings"

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    data: Mapped[dict] = mapped_column(JSON, default=dict)
    rev: Mapped[int] = mapped_column(default=1)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class TeamSettings(Base):
    __tablename__ = "team_settings"
    __table_args__ = (
        CheckConstraint("id = 'team'", name="singleton"),
        CheckConstraint("rev >= 1", name="positive_rev"),
        CheckConstraint(
            "team_number IS NULL OR team_number BETWEEN 1 AND 99999",
            name="valid_team_number",
        ),
    )

    id: Mapped[str] = mapped_column(String(4), primary_key=True)
    team_number: Mapped[int | None]
    rev: Mapped[int] = mapped_column(default=1)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class IdempotencyRecord(Base):
    __tablename__ = "idempotency_records"

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    key: Mapped[UUID] = mapped_column(primary_key=True)
    request_hash: Mapped[str] = mapped_column(String(64))
    status: Mapped[int]
    body: Mapped[bytes] = mapped_column(LargeBinary)
    encrypted: Mapped[bool] = mapped_column(default=False, server_default="false")
    headers: Mapped[dict[str, str]] = mapped_column(JSON)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class RefreshSession(Base):
    __tablename__ = "refresh_sessions"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), index=True)
    device_id: Mapped[UUID]
    device_name: Mapped[str] = mapped_column(String(80))
    guest_event_key: Mapped[str | None] = mapped_column(
        ForeignKey("events.id", ondelete="CASCADE"), index=True
    )
    auth_version: Mapped[int]
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    revoked: Mapped[bool] = mapped_column(default=False)


class RefreshToken(Base):
    __tablename__ = "refresh_tokens"

    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    session_id: Mapped[UUID] = mapped_column(
        ForeignKey("refresh_sessions.id", ondelete="CASCADE"), index=True
    )
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    replacement: Mapped[str | None] = mapped_column(Text)
