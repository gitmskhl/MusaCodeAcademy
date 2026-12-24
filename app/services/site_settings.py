from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import SiteSettings
from app.schemas.site_settings import SiteSettingsUpdate


async def get_settings(db: AsyncSession) -> dict[str, bool]:
    enabled = await db.scalar(select(SiteSettings.snow_enabled).where(SiteSettings.id == 1))
    return {"snow_enabled": bool(enabled)}


async def update_settings(db: AsyncSession, data: SiteSettingsUpdate) -> dict[str, bool]:
    # Atomic upsert also handles simultaneous first saves from different admins.
    await db.execute(
        insert(SiteSettings).values(id=1, snow_enabled=data.snow_enabled)
        .on_conflict_do_update(index_elements=[SiteSettings.id], set_={"snow_enabled": data.snow_enabled})
    )
    await db.commit()
    return {"snow_enabled": data.snow_enabled}
