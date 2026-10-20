"""remove database login counters"""

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "9dff688e9dfa"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_index(op.f("ix_login_buckets_resets_at"), table_name="login_buckets")
    op.drop_table("login_buckets")


def downgrade():
    op.create_table(
        "login_buckets",
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("resets_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("key", name=op.f("pk_login_buckets")),
    )
    op.create_index(
        op.f("ix_login_buckets_resets_at"), "login_buckets", ["resets_at"], unique=False
    )
