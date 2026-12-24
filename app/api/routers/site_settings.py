from fastapi import APIRouter, Response

from app.api.dependencies import DBSession
from app.schemas.site_settings import SiteSettingsRead
from app.services.site_settings import get_settings

router = APIRouter()


@router.get("/site-settings", response_model=SiteSettingsRead)
async def public_site_settings(db: DBSession, response: Response):
    response.headers["Cache-Control"] = "no-store"
    return await get_settings(db)
