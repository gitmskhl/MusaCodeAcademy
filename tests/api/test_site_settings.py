from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select

from app.models import SiteSettings, User

pytestmark = pytest.mark.asyncio


async def test_public_settings_default_to_disabled(client, db):
    response = await client.get("/api/site-settings")
    assert response.status_code == 200
    assert response.json() == {"snow_enabled": False}
    assert response.headers["cache-control"] == "no-store"
    # Reads never create settings or require authentication.
    assert await db.scalar(select(func.count()).select_from(SiteSettings)) == 0


async def test_only_admin_can_change_snowfall(client, auth_headers):
    for headers, expected in [({}, 401), (auth_headers, 403)]:
        response = await client.put("/api/admin/site-settings", headers=headers, json={"snow_enabled": True})
        assert response.status_code == expected
    assert (await client.get("/api/site-settings")).json() == {"snow_enabled": False}
    assert (await client.put("/api/site-settings", json={"snow_enabled": True})).status_code == 405


async def test_setting_persists_and_is_shared_with_guests(client, db, admin_headers):
    for enabled in (True, True, False, False, True):
        response = await client.put("/api/admin/site-settings", headers=admin_headers, json={"snow_enabled": enabled})
        assert response.status_code == 200
        assert response.json() == {"snow_enabled": enabled}
        assert response.headers["cache-control"] == "no-store"
        # Expire ORM state to ensure the value is read back from the database.
        db.expire_all()
        assert await db.scalar(select(SiteSettings.snow_enabled)) is enabled
        assert (await client.get("/api/site-settings")).json() == {"snow_enabled": enabled}
    assert await db.scalar(select(func.count()).select_from(SiteSettings)) == 1


@pytest.mark.parametrize("payload", [{}, {"snow_enabled": None}, {"snow_enabled": "false"},
                                    {"snow_enabled": 1}, {"snow_enabled": True, "other": True}])
async def test_invalid_updates_do_not_change_settings(client, admin_headers, payload):
    response = await client.put("/api/admin/site-settings", headers=admin_headers, json=payload)
    assert response.status_code == 422
    assert (await client.get("/api/site-settings")).json() == {"snow_enabled": False}


async def test_blocked_admin_cannot_change_settings(client, db, admin_headers):
    admin = await db.scalar(select(User).where(User.role == "admin"))
    admin.blocked_at = datetime.now(UTC)
    admin.block_reason = "Test"
    await db.commit()
    response = await client.put("/api/admin/site-settings", headers=admin_headers, json={"snow_enabled": True})
    assert response.status_code == 403
    assert (await client.get("/api/site-settings")).json() == {"snow_enabled": False}
