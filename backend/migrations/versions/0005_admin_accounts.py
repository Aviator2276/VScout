"""admin account metadata and encrypted response replay"""

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "users", sa.Column("rev", sa.Integer(), server_default="1", nullable=False)
    )
    op.add_column(
        "idempotency_records",
        sa.Column("encrypted", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.create_table(
        "user_settings",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column("rev", sa.Integer(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_user_settings_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_user_settings")),
    )


def downgrade():
    op.drop_table("user_settings")
    op.execute("DELETE FROM idempotency_records WHERE encrypted")
    op.drop_column("idempotency_records", "encrypted")
    op.drop_column("users", "rev")
