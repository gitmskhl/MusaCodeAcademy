import secrets
from datetime import UTC, datetime, timedelta

import jwt
import pytest

from app.core.config import Settings, settings
from app.core.exceptions import InvalidTokenError
from app.core.security import (
    create_access_token,
    hash_password,
    verify_access_token,
    verify_password,
)

def test_hash_password():
    password = secrets.token_hex(10)
    hashed = hash_password(password)
    
    assert hashed != password
    assert verify_password(password, hashed)
    assert not verify_password(password + "1", hashed)


@pytest.mark.parametrize("elapsed_days", [8, 364, 366])
def test_access_token_lasts_one_year_by_default(monkeypatch, elapsed_days):
    monkeypatch.delenv("ACCESS_TOKEN_EXPIRE_MINUTES", raising=False)
    configured = Settings(
        _env_file=None,
        **settings.model_dump(exclude={"access_token_expire_minutes"}),
    )
    monkeypatch.setattr(settings, "access_token_expire_minutes", configured.access_token_expire_minutes)
    before = datetime.now(UTC)
    token = create_access_token(42)
    after = datetime.now(UTC)
    payload = jwt.decode(
        token,
        settings.secret_key.get_secret_value(),
        algorithms=[settings.algorithm],
    )
    lifetime = timedelta(days=365)
    assert int((before + lifetime).timestamp()) <= payload["exp"] <= int((after + lifetime).timestamp())

    class FutureDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return (after + timedelta(days=elapsed_days)).astimezone(tz)

    monkeypatch.setattr(jwt.api_jwt, "datetime", FutureDateTime)
    if elapsed_days < 365:
        assert verify_access_token(token) == 42
    else:
        with pytest.raises(InvalidTokenError):
            verify_access_token(token)
