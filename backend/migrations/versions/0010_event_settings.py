"""event_settings"""

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "event_settings",
        sa.Column("event_key", sa.String(length=48), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column("guest_enabled", sa.Boolean(), nullable=False),
        sa.Column("guest_code", sa.String(length=6), nullable=True),
        sa.Column("guest_rotated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("rev", sa.Integer(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "guest_code IS NULL OR guest_code ~ '^[2-9A-HJ-NP-Z]{6}$'",
            name=op.f("ck_event_settings_valid_guest_code"),
        ),
        sa.CheckConstraint(
            "NOT guest_enabled OR guest_code IS NOT NULL",
            name=op.f("ck_event_settings_enabled_code"),
        ),
        sa.CheckConstraint("rev >= 1", name=op.f("ck_event_settings_positive_rev")),
        sa.ForeignKeyConstraint(
            ["event_key"],
            ["events.id"],
            name=op.f("fk_event_settings_event_key_events"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("event_key", name=op.f("pk_event_settings")),
    )
    op.create_index(
        "uq_event_settings_active_guest_code",
        "event_settings",
        ["guest_code"],
        unique=True,
        postgresql_where=sa.text("guest_enabled"),
    )
    op.add_column(
        "refresh_sessions",
        sa.Column("guest_event_key", sa.String(length=48), nullable=True),
    )
    op.create_index(
        op.f("ix_refresh_sessions_guest_event_key"),
        "refresh_sessions",
        ["guest_event_key"],
        unique=False,
    )
    op.create_foreign_key(
        op.f("fk_refresh_sessions_guest_event_key_events"),
        "refresh_sessions",
        "events",
        ["guest_event_key"],
        ["id"],
        ondelete="CASCADE",
    )


def downgrade():
    op.execute(
        "UPDATE refresh_sessions SET revoked = true WHERE guest_event_key IS NOT NULL"
    )
    op.drop_constraint(
        op.f("fk_refresh_sessions_guest_event_key_events"),
        "refresh_sessions",
        type_="foreignkey",
    )
    op.drop_index(
        op.f("ix_refresh_sessions_guest_event_key"), table_name="refresh_sessions"
    )
    op.drop_column("refresh_sessions", "guest_event_key")
    op.drop_index(
        "uq_event_settings_active_guest_code",
        table_name="event_settings",
        postgresql_where=sa.text("guest_enabled"),
    )
    op.drop_table("event_settings")
