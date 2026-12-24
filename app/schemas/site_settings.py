from pydantic import BaseModel, ConfigDict, StrictBool


class SiteSettingsRead(BaseModel):
    snow_enabled: bool


class SiteSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    snow_enabled: StrictBool
