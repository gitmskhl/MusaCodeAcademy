from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.notification import HomeworkRead


class AutoHomeworkSettings(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="forbid")

    enabled: bool = False
    # Python weekday numbering: Monday = 0, Sunday = 6.
    weekdays: list[Annotated[int, Field(strict=True, ge=0, le=6)]] = Field(default_factory=list, max_length=7)
    timezone: str = Field(default="Europe/Moscow", min_length=1, max_length=100)

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Укажите часовой пояс, например Europe/Moscow") from None
        return value

    @model_validator(mode="after")
    def valid_weekdays(self):
        self.weekdays = sorted(set(self.weekdays))
        if self.enabled and not self.weekdays:
            raise ValueError("Выберите хотя бы один день занятий")
        return self


class AutoHomeworkLesson(BaseModel):
    id: int
    title: str
    section_title: str
    url: str


class AutoHomeworkNavigation(BaseModel):
    homework: HomeworkRead | None = None
    current_lesson: AutoHomeworkLesson | None = None
    next_lesson: AutoHomeworkLesson | None = None
    previous_lesson: AutoHomeworkLesson | None = None
    unavailable_reason: str | None = None


class AutoHomeworkMove(BaseModel):
    model_config = ConfigDict(extra="forbid")

    direction: Literal["next", "previous"]
    expected_homework_id: Annotated[int, Field(strict=True, gt=0, le=2_147_483_647)]
