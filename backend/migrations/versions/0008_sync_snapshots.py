"""sync_snapshots"""

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "sync_snapshots",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("scope", sa.String(length=128), nullable=False),
        sa.Column("entity", sa.String(length=32), nullable=False),
        sa.Column("watermark", sa.BigInteger(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_sync_snapshots_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_sync_snapshots")),
    )
    op.create_index(
        op.f("ix_sync_snapshots_expires_at"),
        "sync_snapshots",
        ["expires_at"],
        unique=False,
    )
    op.create_table(
        "sync_snapshot_items",
        sa.Column("snapshot_id", sa.Uuid(), nullable=False),
        sa.Column("ordinal", sa.Integer(), nullable=False),
        sa.Column("envelope", sa.JSON(), nullable=False),
        sa.CheckConstraint(
            "ordinal >= 1", name=op.f("ck_sync_snapshot_items_positive_ordinal")
        ),
        sa.ForeignKeyConstraint(
            ["snapshot_id"],
            ["sync_snapshots.id"],
            name=op.f("fk_sync_snapshot_items_snapshot_id_sync_snapshots"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "snapshot_id", "ordinal", name=op.f("pk_sync_snapshot_items")
        ),
    )


def downgrade():
    op.drop_table("sync_snapshot_items")
    op.drop_index(op.f("ix_sync_snapshots_expires_at"), table_name="sync_snapshots")
    op.drop_table("sync_snapshots")
