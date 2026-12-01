import asyncio
import logging
from datetime import UTC, date, datetime, timedelta
from urllib.parse import quote
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.database import AsyncSessionLocal
from app.enums import SubmissionStatus, UserRole
from app.models import AutoHomeworkSchedule, Course, Homework, Lesson, Section, Step, Submission, Task, User
from app.schemas.auto_homework import AutoHomeworkMove, AutoHomeworkSettings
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


def _lessons():
    return (select(Lesson.id, Lesson.title, Lesson.order, Section.id.label("section_id"),
                   Section.title.label("section_title"), Section.order.label("section_order"),
                   Course.id.label("course_id"), Course.slug)
            .join(Section, Section.id == Lesson.section_id)
            .join(Course, Course.id == Section.course_id))


async def _current_lesson(db: AsyncSession, url: str):
    target = homework_target(url)
    if target is None:
        return None
    slug, kind, record_id = target
    query = _lessons().where(Course.slug == slug)
    if kind == "steps":
        query = query.join(Step, Step.lesson_id == Lesson.id).where(Step.id == record_id)
    else:
        query = query.where(Lesson.id == record_id)
    return (await db.execute(query)).one_or_none()


def _unsolved_tasks(*, user_id: int):
    accepted = (select(Submission.id).where(
        Submission.task_id == Task.id, Submission.user_id == user_id,
        Submission.status == SubmissionStatus.ACCEPTED,
    ).correlate(Task).exists())
    return select(Task.id).join(Step, Step.id == Task.step_id).where(~accepted)


async def _adjacent_lesson(db: AsyncSession, current, *, user_id: int, direction: str):
    if current is None:
        return None
    order = (Section.order, Section.id, Lesson.order, Lesson.id)
    position = tuple_(current.section_order, current.section_id, current.order, current.id)
    query = _lessons().where(Course.id == current.course_id)
    if direction == "next":
        unsolved_task = (_unsolved_tasks(user_id=user_id).where(Step.lesson_id == Lesson.id)
                        .correlate(Lesson).exists())
        # Select the first eligible lesson in one query. Lessons with no tasks
        # and lessons fully solved by this pupil do not create assignments.
        query = query.where(tuple_(*order) > position, unsolved_task).order_by(*order)
    else:
        # Explicitly going back also allows revisiting a solved/theory lesson.
        query = query.where(tuple_(*order) < position).order_by(*(column.desc() for column in order))
    return (await db.execute(query.limit(1))).one_or_none()


async def _latest_homework(db: AsyncSession, user_id: int):
    return await db.scalar(select(Homework).where(Homework.user_id == user_id)
                           .order_by(Homework.created_at.desc(), Homework.id.desc())
                           .limit(1).execution_options(populate_existing=True))


def _lesson_option(lesson):
    if lesson is None:
        return None
    return {"id": lesson.id, "title": lesson.title, "section_title": lesson.section_title,
            "url": f"/{quote(lesson.slug, safe='')}/lessons/{lesson.id}/steps"}


async def get_navigation(db: AsyncSession, *, user_id: int):
    await require_student(db, user_id)
    homework = await _latest_homework(db, user_id)
    if homework is None:
        return {"unavailable_reason": "Сначала назначьте ученику первое ДЗ вручную."}
    current = await _current_lesson(db, homework.url)
    if current is None:
        return {"homework": homework, "unavailable_reason": "В последнем ДЗ нужна ссылка на существующий урок или степ этой платформы."}
    return {
        "homework": homework, "current_lesson": _lesson_option(current),
        "next_lesson": _lesson_option(await _adjacent_lesson(db, current, user_id=user_id, direction="next")),
        "previous_lesson": _lesson_option(await _adjacent_lesson(db, current, user_id=user_id, direction="previous")),
    }


async def _create_assignment(db: AsyncSession, *, user_id: int, actor_id: int | None, lesson,
                             schedule: AutoHomeworkSchedule, now: datetime):
    today = now.astimezone(ZoneInfo(schedule.timezone)).date()
    return await create_homework_records(
        db, user_id=user_id, actor_id=actor_id, created_at=now,
        data=HomeworkCreate(title=lesson.title, url=_lesson_option(lesson)["url"],
                            due_date=next_class_date(today, schedule.weekdays)),
    )


async def assign_adjacent_homework(db: AsyncSession, *, user_id: int, actor_id: int,
                                   data: AutoHomeworkMove, now: datetime | None = None):
    await require_student(db, user_id, lock=True)
    try:
        schedule = await db.get(AutoHomeworkSchedule, user_id, populate_existing=True)
        if schedule is None or not schedule.enabled or not schedule.weekdays:
            raise HTTPException(409, "Сначала включите автоДЗ и настройте дни занятий.")
        previous = await _latest_homework(db, user_id)
        if previous is None or previous.id != data.expected_homework_id:
            raise HTTPException(409, "Последнее ДЗ изменилось. Проверьте обновлённые уроки и повторите действие.")
        current = await _current_lesson(db, previous.url)
        if current is None:
            raise HTTPException(409, "В последнем ДЗ нужна ссылка на существующий урок или степ этой платформы.")
        lesson = await _adjacent_lesson(db, current, user_id=user_id, direction=data.direction)
        if lesson is None:
            message = ("Дальше нет уроков с нерешёнными задачами." if data.direction == "next"
                       else "Это первый урок курса. Предыдущего урока нет.")
            raise HTTPException(409, message)
        homework = await _create_assignment(db, user_id=user_id, actor_id=actor_id, lesson=lesson,
                                             schedule=schedule, now=now or datetime.now(UTC))
        await db.commit()
        return homework
    except BaseException:
        await db.rollback()
        raise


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
        previous = await _latest_homework(db, user_id)
        if previous is None or previous.due_date is None or previous.due_date >= today:
            return None
        current = await _current_lesson(db, previous.url)
        if current is None:
            return None
        unsolved_tasks = _unsolved_tasks(user_id=user_id).where(Step.lesson_id == current.id)
        _, kind, record_id = homework_target(previous.url)
        if kind == "steps":
            # A step link assigns that step and the rest of its lesson.
            start = aliased(Step)
            unsolved_tasks = (unsolved_tasks.join(start, start.id == record_id)
                              .where(tuple_(Step.order, Step.id) >= tuple_(start.order, start.id)))
        if await db.scalar(select(unsolved_tasks.exists())):
            return None
        lesson = await _adjacent_lesson(db, current, user_id=user_id, direction="next")
        if lesson is None:
            return None
        homework = await _create_assignment(db, user_id=user_id, actor_id=schedule.assigned_by_id,
                                             lesson=lesson, schedule=schedule, now=now)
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
