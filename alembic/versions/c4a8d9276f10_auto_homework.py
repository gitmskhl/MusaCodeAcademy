"""Add per-student automatic homework schedules."""
from alembic import op
import sqlalchemy as sa

revision = "c4a8d9276f10"
down_revision = "b39d7e6a820e"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "auto_homework_schedules",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("assigned_by_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("enabled", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("weekdays", sa.JSON(), server_default="[]", nullable=False),
        sa.Column("timezone", sa.String(100), server_default="Europe/Moscow", nullable=False),
    )


def downgrade() -> None:
    op.drop_table("auto_homework_schedules")
