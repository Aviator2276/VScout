"""reference_data"""

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "events",
        sa.Column("id", sa.String(length=48), nullable=False),
        sa.Column("name", sa.String(length=256), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("game_id", sa.String(length=40), nullable=False),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        sa.Column("timezone", sa.String(length=128), nullable=False),
        sa.Column("rev", sa.Integer(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "id ~ '^[0-9]{4}[a-z0-9]+$'", name=op.f("ck_events_valid_event_key")
        ),
        sa.CheckConstraint("end_date >= start_date", name=op.f("ck_events_date_order")),
        sa.CheckConstraint("rev >= 1", name=op.f("ck_events_positive_rev")),
        sa.CheckConstraint(
            "year = substring(id from 1 for 4)::integer",
            name=op.f("ck_events_event_year"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_events")),
    )
    op.create_index(op.f("ix_events_year"), "events", ["year"], unique=False)
    op.create_table(
        "teams",
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("nickname", sa.String(length=256), nullable=False),
        sa.Column("city", sa.String(length=256), nullable=True),
        sa.Column("rookie_year", sa.Integer(), nullable=True),
        sa.Column("rev", sa.Integer(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "number BETWEEN 1 AND 99999", name=op.f("ck_teams_valid_team_number")
        ),
        sa.CheckConstraint("rev >= 1", name=op.f("ck_teams_positive_rev")),
        sa.PrimaryKeyConstraint("number", name=op.f("pk_teams")),
    )
    op.create_table(
        "event_teams",
        sa.Column("event_key", sa.String(length=48), nullable=False),
        sa.Column("team_number", sa.Integer(), nullable=False),
        sa.Column("rank", sa.Integer(), nullable=True),
        sa.Column("record", sa.JSON(), nullable=True),
        sa.Column("ranking_points", sa.Float(), nullable=True),
        sa.Column("pit_location", sa.String(length=128), nullable=True),
        sa.Column("stats", sa.JSON(), nullable=False),
        sa.Column("stats_updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("rev", sa.Integer(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "rank IS NULL OR rank >= 1", name=op.f("ck_event_teams_positive_rank")
        ),
        sa.CheckConstraint("rev >= 1", name=op.f("ck_event_teams_positive_rev")),
        sa.ForeignKeyConstraint(
            ["event_key"], ["events.id"], name=op.f("fk_event_teams_event_key_events")
        ),
        sa.ForeignKeyConstraint(
            ["team_number"],
            ["teams.number"],
            name=op.f("fk_event_teams_team_number_teams"),
        ),
        sa.PrimaryKeyConstraint(
            "event_key", "team_number", name=op.f("pk_event_teams")
        ),
    )
    op.create_table(
        "matches",
        sa.Column("id", sa.String(length=80), nullable=False),
        sa.Column("event_key", sa.String(length=48), nullable=False),
        sa.Column("comp_level", sa.String(length=2), nullable=False),
        sa.Column("set_number", sa.Integer(), nullable=False),
        sa.Column("match_number", sa.Integer(), nullable=False),
        sa.Column("scheduled_time", sa.DateTime(timezone=True), nullable=True),
        sa.Column("predicted_time", sa.DateTime(timezone=True), nullable=True),
        sa.Column("predicted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("actual_time", sa.DateTime(timezone=True), nullable=True),
        sa.Column("alliances", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(length=64), nullable=False),
        sa.Column("winning_alliance", sa.String(length=4), nullable=True),
        sa.Column("score_breakdown", sa.JSON(), nullable=True),
        sa.Column("video_keys", sa.JSON(), nullable=False),
        sa.Column("rev", sa.Integer(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "comp_level != 'qm' OR set_number = 1",
            name=op.f("ck_matches_qualification_set"),
        ),
        sa.CheckConstraint(
            "comp_level IN ('qm', 'ef', 'qf', 'sf', 'f')",
            name=op.f("ck_matches_valid_comp_level"),
        ),
        sa.CheckConstraint(
            "id = event_key || '_' || comp_level || "
            "CASE WHEN comp_level = 'qm' THEN match_number::text "
            "ELSE set_number::text || 'm' || match_number::text END",
            name=op.f("ck_matches_consistent_match_key"),
        ),
        sa.CheckConstraint(
            "winning_alliance IS NULL OR winning_alliance IN ('red', 'blue')",
            name=op.f("ck_matches_valid_winner"),
        ),
        sa.CheckConstraint("rev >= 1", name=op.f("ck_matches_positive_rev")),
        sa.CheckConstraint(
            "set_number >= 1 AND match_number >= 1",
            name=op.f("ck_matches_positive_match_numbers"),
        ),
        sa.ForeignKeyConstraint(
            ["event_key"], ["events.id"], name=op.f("fk_matches_event_key_events")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_matches")),
        sa.UniqueConstraint(
            "event_key",
            "comp_level",
            "set_number",
            "match_number",
            name=op.f("uq_matches_event_key"),
        ),
    )
    op.create_index(
        op.f("ix_matches_event_key"), "matches", ["event_key"], unique=False
    )


def downgrade():
    op.drop_index(op.f("ix_matches_event_key"), table_name="matches")
    op.drop_table("matches")
    op.drop_table("event_teams")
    op.drop_table("teams")
    op.drop_index(op.f("ix_events_year"), table_name="events")
    op.drop_table("events")
