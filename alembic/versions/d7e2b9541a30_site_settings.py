"""Add persistent site-wide snowfall setting, disabled by default."""
from alembic import op
import sqlalchemy as sa

revision = "d7e2b9541a30"
down_revision = "c4a8d9276f10"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "site_settings",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("snow_enabled", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.CheckConstraint("id = 1", name="ck_site_settings_singleton"),
    )


def downgrade() -> None:
    op.drop_table("site_settings")
