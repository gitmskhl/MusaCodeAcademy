from sqlalchemy import Boolean, CheckConstraint, Integer, false
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base


class SiteSettings(Base):
    __tablename__ = "site_settings"
    __table_args__ = (CheckConstraint("id = 1", name="ck_site_settings_singleton"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    snow_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
