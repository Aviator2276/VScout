"""reference_change_log"""

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "change_clock",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("position", sa.BigInteger(), nullable=False),
        sa.CheckConstraint("id = 1", name=op.f("ck_change_clock_singleton")),
        sa.CheckConstraint(
            "position >= 0", name=op.f("ck_change_clock_nonnegative_position")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_change_clock")),
    )
    op.create_table(
        "change_records",
        sa.Column("position", sa.BigInteger(), autoincrement=False, nullable=False),
        sa.Column("scope", sa.String(length=128), nullable=False),
        sa.Column("entity", sa.String(length=32), nullable=False),
        sa.Column("envelope", sa.JSON(), nullable=False),
        sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "position >= 1", name=op.f("ck_change_records_positive_position")
        ),
        sa.PrimaryKeyConstraint("position", name=op.f("pk_change_records")),
    )
    op.create_index(
        op.f("ix_change_records_recorded_at"),
        "change_records",
        ["recorded_at"],
        unique=False,
    )
    op.create_index(
        "ix_change_records_scope_position",
        "change_records",
        ["scope", "position"],
        unique=False,
    )
    op.create_table(
        "reference_states",
        sa.Column("scope", sa.String(length=128), nullable=False),
        sa.Column("entity", sa.String(length=32), nullable=False),
        sa.Column("record_id", sa.String(length=80), nullable=False),
        sa.Column("rev", sa.Integer(), nullable=False),
        sa.Column("content_hash", sa.String(length=64), nullable=True),
        sa.Column("envelope", sa.JSON(), nullable=False),
        sa.CheckConstraint("rev >= 1", name=op.f("ck_reference_states_positive_rev")),
        sa.PrimaryKeyConstraint(
            "scope", "entity", "record_id", name=op.f("pk_reference_states")
        ),
    )

    op.execute("INSERT INTO change_clock (id, position) VALUES (1, 0)")


def downgrade():
    op.drop_table("reference_states")
    op.drop_index("ix_change_records_scope_position", table_name="change_records")
    op.drop_index(op.f("ix_change_records_recorded_at"), table_name="change_records")
    op.drop_table("change_records")
    op.drop_table("change_clock")
