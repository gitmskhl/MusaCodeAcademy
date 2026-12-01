from sqlalchemy import Boolean, ForeignKey, JSON, String, false
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base


class AutoHomeworkSchedule(Base):
    __tablename__ = "auto_homework_schedules"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    assigned_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false(), nullable=False)
    weekdays: Mapped[list[int]] = mapped_column(JSON, default=list, server_default="[]", nullable=False)
    timezone: Mapped[str] = mapped_column(String(100), default="Europe/Moscow", server_default="Europe/Moscow", nullable=False)
