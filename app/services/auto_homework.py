import asyncio
import logging
from datetime import UTC, date, datetime, timedelta
from urllib.parse import quote
from zoneinfo import ZoneInfo

from sqlalchemy import select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import AsyncSessionLocal
from app.enums import UserRole
from app.models import AutoHomeworkSchedule, Course, Homework, Lesson, Section, Step, User
from app.schemas.auto_homework import AutoHomeworkSettings
from app.schemas.notification import HomeworkCreate
from app.services.homework_links import homework_target
from app.services.notification import create_homework_records, require_student

logger = logging.getLogger(__name__)
CHECK_INTERVAL_SECONDS = 60


async def get_settings(db: AsyncSession, *, user_id: int):
    await require_student(db, user_id)
    return await db.get(AutoHomeworkSchedule, user_id) or AutoHomeworkSettings()


async def set_settings(db: AsyncSession, *, user_id: int, actor_id: int, data: AutoHomeworkSettings):
    try:
        # The same user lock serializes manual assignment/deletion, settings
        # changes and automatic assignment, including the first settings save.
        await require_student(db, user_id, lock=True)
        schedule = await db.get(AutoHomeworkSchedule, user_id, populate_existing=True)
        if schedule is None:
            schedule = AutoHomeworkSchedule(user_id=user_id)
            db.add(schedule)
        for key, value in data.model_dump().items():
            setattr(schedule, key, value)
        schedule.assigned_by_id = actor_id
        await db.commit()
        return schedule
    except BaseException:
        await db.rollback()
        raise


def next_class_date(today: date, weekdays: list[int]) -> date:
    # Today's class is still upcoming: homework dates include the whole day.
    return today + timedelta(days=min((day - today.weekday()) % 7 for day in weekdays))


async def next_lesson(db: AsyncSession, url: str):
    target = homework_target(url)
    if target is None:
        return None
    slug, kind, record_id = target
    query = (select(Lesson.id, Lesson.order, Section.id.label("section_id"),
                    Section.order.label("section_order"), Course.id.label("course_id"))
             .join(Section, Section.id == Lesson.section_id)
             .join(Course, Course.id == Section.course_id).where(Course.slug == slug))
    if kind == "steps":
        query = query.join(Step, Step.lesson_id == Lesson.id).where(Step.id == record_id)
    else:
        query = query.where(Lesson.id == record_id)
    previous = (await db.execute(query)).one_or_none()
    if previous is None:
        return None
    # IDs break ties in content order; gaps and empty sections are allowed.
    return (await db.execute(
        select(Lesson.id, Lesson.title, Course.slug)
        .join(Section, Section.id == Lesson.section_id)
        .join(Course, Course.id == Section.course_id)
        .where(Course.id == previous.course_id,
               tuple_(Section.order, Section.id, Lesson.order, Lesson.id) > tuple_(
                   previous.section_order, previous.section_id, previous.order, previous.id))
        .order_by(Section.order, Section.id, Lesson.order, Lesson.id).limit(1)
    )).one_or_none()


async def generate_due_homework(db: AsyncSession, *, user_id: int, now: datetime | None = None) -> Homework | None:
    now = now or datetime.now(UTC)
    try:
        # Multiple app processes can run the scheduler. A busy student is
        # retried on the next tick, without waiting or issuing duplicates.
        user = await db.scalar(select(User.id).where(User.id == user_id, User.role == UserRole.STUDENT)
                               .with_for_update(skip_locked=True))
        if user is None:
            return None
        schedule = await db.get(AutoHomeworkSchedule, user_id, populate_existing=True)
        if schedule is None or not schedule.enabled or not schedule.weekdays:
            return None
        today = now.astimezone(ZoneInfo(schedule.timezone)).date()
        previous = await db.scalar(select(Homework).where(Homework.user_id == user_id)
                                   .order_by(Homework.created_at.desc(), Homework.id.desc())
                                   .limit(1).execution_options(populate_existing=True))
        if previous is None or previous.due_date is None or previous.due_date >= today:
            return None
        lesson = await next_lesson(db, previous.url)
        if lesson is None:
            return None
        homework = await create_homework_records(
            db, user_id=user_id, actor_id=schedule.assigned_by_id, created_at=now,
            data=HomeworkCreate(
                title=lesson.title,
                url=f"/{quote(lesson.slug, safe='')}/lessons/{lesson.id}/steps",
                due_date=next_class_date(today, schedule.weekdays),
            ),
        )
        await db.commit()
        return homework
    except BaseException:
        await db.rollback()
        raise
    finally:
        # Release locks on no-op ticks as well as successful assignments.
        if db.in_transaction():
            await db.rollback()


async def run_auto_homework():
    """Run at startup and every minute, independently of browser requests."""
    while True:
        try:
            async with AsyncSessionLocal() as db:
                user_ids = (await db.scalars(select(AutoHomeworkSchedule.user_id)
                                            .where(AutoHomeworkSchedule.enabled.is_(True)))).all()
            for user_id in user_ids:
                try:
                    async with AsyncSessionLocal() as db:
                        await generate_due_homework(db, user_id=user_id)
                except Exception:
                    logger.exception("Automatic homework failed for student %s", user_id)
        except Exception:
            logger.exception("Automatic homework schedule check failed")
        await asyncio.sleep(CHECK_INTERVAL_SECONDS)
