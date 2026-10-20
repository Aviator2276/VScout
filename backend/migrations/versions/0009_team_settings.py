"""team_settings"""

import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "team_settings",
        sa.Column("id", sa.String(length=4), nullable=False),
        sa.Column("team_number", sa.Integer(), nullable=True),
        sa.Column("rev", sa.Integer(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("id = 'team'", name=op.f("ck_team_settings_singleton")),
        sa.CheckConstraint("rev >= 1", name=op.f("ck_team_settings_positive_rev")),
        sa.CheckConstraint(
            "team_number IS NULL OR team_number BETWEEN 1 AND 99999",
            name=op.f("ck_team_settings_valid_team_number"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_team_settings")),
    )

    op.execute(
        "INSERT INTO team_settings (id, team_number, rev) VALUES ('team', NULL, 1)"
    )


def downgrade():
    op.drop_table("team_settings")
