import asyncio
from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.enums import SubmissionStatus, UserRole
from app.models import AutoHomeworkSchedule, Homework, Lesson, Notification, Section, Step, StepProgress, Submission, Task, User
from app.schemas.auto_homework import AutoHomeworkMove
from app.services.auto_homework import assign_adjacent_homework
from app.services.auto_homework import generate_due_homework

pytestmark = pytest.mark.asyncio
NOW = datetime(2026, 12, 1, 12, tzinfo=UTC)  # Tuesday


@pytest_asyncio.fixture
async def setup_homework(db, admin_headers, course_factory):
    actor_id = await db.scalar(select(User.id).where(User.role == UserRole.ADMIN))
    student = User(email="auto@example.com", first_name="Иван", last_name="Петров", password_hash="unused")
    course = await course_factory(slug="auto-python", is_published=True)
    # Creation IDs deliberately disagree with teaching order; include gaps,
    # ties and an empty section between sections with lessons.
    later = Section(course_id=course.id, title="Следующий раздел", order=30)
    first = Section(course_id=course.id, title="Первый раздел", order=10)
    empty = Section(course_id=course.id, title="Пустой раздел", order=20)
    db.add_all([student, later, first, empty])
    await db.flush()
    third = Lesson(section_id=first.id, title="Урок 3", order=30)
    fourth = Lesson(section_id=first.id, title="Урок 4", order=30)
    fifth = Lesson(section_id=later.id, title="Первый урок раздела", order=1)
    db.add_all([third, fourth, fifth])
    await db.flush()
    step = Step(lesson_id=third.id, title="Степ", order=1, content={})
    fourth_step = Step(lesson_id=fourth.id, title="Практика 4", order=1, content={})
    last_step = Step(lesson_id=fifth.id, title="Практика 5", order=1, content={})
    previous = Homework(user_id=student.id, assigned_by_id=actor_id, title="ДЗ вручную",
                        url=f"/{course.slug}/lessons/{third.id}/steps", due_date=date(2026, 11, 30),
                        created_at=NOW - timedelta(days=3))
    schedule = AutoHomeworkSchedule(user_id=student.id, assigned_by_id=actor_id, enabled=True,
                                    weekdays=[0, 2], timezone="Europe/Moscow")
    db.add_all([step, fourth_step, last_step, previous, schedule])
    await db.flush()
    tasks = [Task(step_id=item.id) for item in (step, fourth_step, last_step)]
    db.add_all(tasks)
    await db.flush()
    db.add(Submission(user_id=student.id, task_id=tasks[0].id,
                      status=SubmissionStatus.ACCEPTED, source_code="pass"))
    await db.commit()
    return {"user_id": student.id, "actor_id": actor_id, "previous_id": previous.id,
            "third_id": third.id, "fourth_id": fourth.id, "last_id": fifth.id, "step_id": step.id,
            "task_ids": [task.id for task in tasks], "last_step_id": last_step.id, "slug": course.slug}


def settings_url(user_id):
    return f"/api/admin/users/{user_id}/auto-homework"


@pytest.mark.parametrize("method", ["GET", "PUT"])
async def test_admin_only(client, auth_headers, method):
    payload = {"enabled": True, "weekdays": [0, 2]}
    assert (await client.request(method, settings_url(1), json=payload)).status_code == 401
    assert (await client.request(method, settings_url(1), json=payload, headers=auth_headers)).status_code == 403


async def test_settings_default_edit_disable_and_per_student_isolation(client, db, admin_headers):
    students = [User(email=f"settings{i}@example.com", first_name="Иван", last_name="Петров", password_hash="unused")
                for i in range(2)]
    db.add_all(students)
    await db.commit()
    path, other_path = [settings_url(user.id) for user in students]
    defaults = {"enabled": False, "weekdays": [], "timezone": "Europe/Moscow"}
    assert (await client.get(path, headers=admin_headers)).json() == defaults
    payload = {"enabled": True, "weekdays": [4, 0, 4], "timezone": "Europe/Istanbul"}
    result = await client.put(path, json=payload, headers=admin_headers)
    assert result.status_code == 200
    assert result.json() == {**payload, "weekdays": [0, 4]}
    assert (await client.get(other_path, headers=admin_headers)).json() == defaults
    changed = {"enabled": True, "weekdays": [1, 3], "timezone": "Europe/Moscow"}
    assert (await client.put(path, json=changed, headers=admin_headers)).json() == changed
    disabled = {**changed, "enabled": False}
    assert (await client.put(path, json=disabled, headers=admin_headers)).json() == disabled
    assert (await client.get(path, headers=admin_headers)).json() == disabled


@pytest.mark.parametrize("payload", [
    {"enabled": True}, {"enabled": True, "weekdays": []}, {"weekdays": [-1]}, {"weekdays": [7]},
    {"weekdays": [True]}, {"weekdays": ["1"]}, {"weekdays": [0] * 8}, {"weekdays": None},
    {"timezone": "not/a/timezone"}, {"timezone": "/etc/passwd"}, {"user_id": 9},
])
async def test_invalid_settings(client, admin_headers, payload):
    assert (await client.put(settings_url(999), json=payload, headers=admin_headers)).status_code == 422


async def test_missing_student_and_admin_target(client, db, admin_headers):
    actor_id = await db.scalar(select(User.id).where(User.role == UserRole.ADMIN))
    for user_id in (999, actor_id):
        assert (await client.get(settings_url(user_id), headers=admin_headers)).status_code == 404
        assert (await client.put(settings_url(user_id), json={}, headers=admin_headers)).status_code == 404
    actor = await db.get(User, actor_id)
    actor.blocked_at = NOW
    await db.commit()
    assert (await client.put(settings_url(999), json={}, headers=admin_headers)).status_code == 403


@pytest.mark.parametrize("target", ["lesson", "step", "absolute"])
async def test_next_lesson_notification_and_no_duplicates(db, setup_homework, target, monkeypatch):
    data = setup_homework
    previous = await db.get(Homework, data["previous_id"])
    if target == "step":
        previous.url = f'/{data["slug"]}/steps/{data["step_id"]}?x=1#editor'
    if target == "absolute":
        monkeypatch.setattr(settings, "frontend_url", "https://academy.example")
        previous.url = f"https://academy.example{previous.url}"
    await db.commit()
    result = await generate_due_homework(db, user_id=data["user_id"], now=NOW)
    assert result is not None
    assert result.url == f'/{data["slug"]}/lessons/{data["fourth_id"]}/steps'
    assert result.due_date == date(2026, 12, 2)
    assert result.title == "Урок 4" and result.assigned_by_id == data["actor_id"]
    notice = await db.scalar(select(Notification).where(Notification.homework_id == result.id))
    assert notice.user_id == data["user_id"] and notice.title == result.title and notice.read_at is None
    assert await generate_due_homework(db, user_id=data["user_id"], now=NOW) is None
    assert await db.scalar(select(func.count()).select_from(Homework)) == 2
    assert await db.scalar(select(func.count()).select_from(Notification)) == 1


async def test_next_section_then_end_of_course(db, setup_homework):
    data = setup_homework
    previous = await db.get(Homework, data["previous_id"])
    previous.url = f'/{data["slug"]}/lessons/{data["fourth_id"]}/steps'
    await accept(db, data["user_id"], data["task_ids"][1])
    result = await generate_due_homework(db, user_id=data["user_id"], now=NOW)
    assert result.url == f'/{data["slug"]}/lessons/{data["last_id"]}/steps'
    await accept(db, data["user_id"], data["task_ids"][2])
    assert await generate_due_homework(db, user_id=data["user_id"], now=NOW + timedelta(days=8)) is None
    assert await db.scalar(select(func.count()).select_from(Homework)) == 2


@pytest.mark.parametrize("case", ["no_homework", "disabled", "no_deadline", "today", "future", "external", "missing", "unsupported", "no_schedule"])
async def test_ineligible_assignments_do_not_generate(db, setup_homework, case):
    data = setup_homework
    previous = await db.get(Homework, data["previous_id"])
    schedule = await db.get(AutoHomeworkSchedule, data["user_id"])
    if case == "no_homework":
        await db.delete(previous)
    elif case == "no_schedule":
        await db.delete(schedule)
    elif case == "disabled":
        schedule.enabled = False
    elif case == "no_deadline":
        previous.due_date = None
    elif case in {"today", "future"}:
        previous.due_date = NOW.date() + timedelta(days=int(case == "future"))
    elif case == "external":
        previous.url = "https://other.example/python/lessons/1/steps"
    elif case == "missing":
        previous.url = f'/{data["slug"]}/lessons/999999/steps'
    elif case == "unsupported":
        previous.url = "/not-a-lesson"
    await db.commit()
    before = await db.scalar(select(func.count()).select_from(Homework))
    assert await generate_due_homework(db, user_id=data["user_id"], now=NOW) is None
    assert await db.scalar(select(func.count()).select_from(Homework)) == before
    assert await db.scalar(select(func.count()).select_from(Notification)) == 0


async def test_deadline_includes_whole_day_in_schedule_timezone(db, setup_homework):
    data = setup_homework
    previous = await db.get(Homework, data["previous_id"])
    previous.due_date = date(2026, 12, 1)
    schedule = await db.get(AutoHomeworkSchedule, data["user_id"])
    schedule.weekdays = [2]
    await db.commit()
    assert await generate_due_homework(db, user_id=data["user_id"], now=datetime(2026, 12, 1, 20, 59, 59, tzinfo=UTC)) is None
    result = await generate_due_homework(db, user_id=data["user_id"], now=datetime(2026, 12, 1, 21, tzinfo=UTC))
    assert result.due_date == date(2026, 12, 2)  # Today's class in Moscow.


async def test_long_downtime_creates_one_current_assignment(db, setup_homework):
    data = setup_homework
    now = NOW + timedelta(days=14)
    assert (await generate_due_homework(db, user_id=data["user_id"], now=now)).due_date == date(2026, 12, 16)
    assert await generate_due_homework(db, user_id=data["user_id"], now=now) is None
    assert await db.scalar(select(func.count()).select_from(Homework)) == 2


async def test_manual_assignment_becomes_the_new_starting_point(client, db, admin_headers, setup_homework):
    data = setup_homework
    manual = await client.post(f'/api/admin/users/{data["user_id"]}/homework', headers=admin_headers,
                               json={"url": f'/{data["slug"]}/lessons/{data["last_id"]}/steps', "due_date": "2026-11-30"})
    assert manual.status_code == 201
    assert await generate_due_homework(db, user_id=data["user_id"], now=NOW) is None
    assert await db.scalar(select(func.count()).select_from(Homework)) == 2


async def test_concurrent_schedulers_create_only_one_assignment(db, setup_homework):
    data = setup_homework
    async def tick():
        async with AsyncSession(db.bind, expire_on_commit=False) as session:
            return await generate_due_homework(session, user_id=data["user_id"], now=NOW)
    results = await asyncio.gather(tick(), tick(), tick())
    assert sum(result is not None for result in results) == 1
    assert await db.scalar(select(func.count()).select_from(Homework)) == 2
    assert await db.scalar(select(func.count()).select_from(Notification)) == 1


async def test_pending_manual_changes_defer_automatic_assignment(db, setup_homework):
    data = setup_homework
    await db.scalar(select(User.id).where(User.id == data["user_id"]).with_for_update())
    async with AsyncSession(db.bind, expire_on_commit=False) as session:
        assert await generate_due_homework(session, user_id=data["user_id"], now=NOW) is None
    assert await db.scalar(select(func.count()).select_from(Homework)) == 1
    await db.commit()
    assert await generate_due_homework(db, user_id=data["user_id"], now=NOW) is not None


async def test_disable_stops_generation_and_updated_days_apply_after_reenable(client, db, admin_headers, setup_homework):
    data = setup_homework
    path = settings_url(data["user_id"])
    disabled = {"enabled": False, "weekdays": [4], "timezone": "Europe/Moscow"}
    assert (await client.put(path, json=disabled, headers=admin_headers)).status_code == 200
    assert await generate_due_homework(db, user_id=data["user_id"], now=NOW) is None
    assert await db.scalar(select(func.count()).select_from(Homework)) == 1
    previous = await db.get(Homework, data["previous_id"])
    assert previous.due_date == date(2026, 11, 30)
    assert (await client.put(path, json={**disabled, "enabled": True}, headers=admin_headers)).status_code == 200
    result = await generate_due_homework(db, user_id=data["user_id"], now=NOW)
    assert result.due_date == date(2026, 12, 4)  # Friday from the edited schedule.


async def test_failed_commit_rolls_back_assignment_and_notification(db, setup_homework, monkeypatch):
    data = setup_homework
    monkeypatch.setattr(db, "commit", AsyncMock(side_effect=RuntimeError("storage failed")))
    with pytest.raises(RuntimeError, match="storage failed"):
        await generate_due_homework(db, user_id=data["user_id"], now=NOW)
    assert await db.scalar(select(func.count()).select_from(Homework)) == 1
    assert await db.scalar(select(func.count()).select_from(Notification)) == 0
    monkeypatch.undo()


async def test_schedule_deleted_with_student(client, db, admin_headers, setup_homework):
    user_id = setup_homework["user_id"]
    assert (await client.delete(f"/api/admin/users/{user_id}", headers=admin_headers)).status_code == 204
    assert await db.scalar(select(AutoHomeworkSchedule.user_id).where(AutoHomeworkSchedule.user_id == user_id)) is None


async def accept(db, user_id, task_id, status=SubmissionStatus.ACCEPTED):
    db.add(Submission(user_id=user_id, task_id=task_id, status=status, source_code="pass"))
    await db.commit()


@pytest.mark.parametrize("target", ["lesson", "step"])
@pytest.mark.parametrize("status", [None, SubmissionStatus.WRONG_ANSWER, SubmissionStatus.RUNNING, SubmissionStatus.PENDING])
async def test_overdue_incomplete_homework_stays_unchanged(db, setup_homework, target, status):
    data = setup_homework
    previous = await db.get(Homework, data["previous_id"])
    previous.comment = "Дорешать все задачи"
    if target == "step":
        previous.url = f'/{data["slug"]}/steps/{data["step_id"]}?x=1#editor'
    step = Step(lesson_id=data["third_id"], title="Нерешённая задача", order=2, content={})
    db.add(step)
    await db.flush()
    task = Task(step_id=step.id)
    db.add(task)
    await db.flush()
    # Neither a completion mark nor somebody else's accepted solution counts.
    db.add_all([
        StepProgress(user_id=data["user_id"], step_id=step.id),
        Submission(user_id=data["actor_id"], task_id=task.id,
                   status=SubmissionStatus.ACCEPTED, source_code="pass"),
        Notification(user_id=data["user_id"], title=previous.title,
                     text=previous.comment, homework_id=previous.id),
    ])
    if status is not None:
        db.add(Submission(user_id=data["user_id"], task_id=task.id, status=status, source_code="pass"))
    await db.commit()
    tables = (Homework.__table__, AutoHomeworkSchedule.__table__, Notification.__table__)
    before = [(await db.execute(select(table))).mappings().all() for table in tables]
    for days in (0, 1, 14):
        assert await generate_due_homework(db, user_id=data["user_id"], now=NOW + timedelta(days=days)) is None
        assert not db.in_transaction()
        assert [(await db.execute(select(table))).mappings().all() for table in tables] == before


async def test_overdue_homework_without_any_solved_tasks_does_not_advance(db, setup_homework):
    data = setup_homework
    await db.execute(delete(Submission).where(Submission.user_id == data["user_id"]))
    await db.commit()
    assert await generate_due_homework(db, user_id=data["user_id"], now=NOW) is None
    assert await db.scalar(select(func.count()).select_from(Homework)) == 1
    assert await db.scalar(select(func.count()).select_from(Notification)) == 0
    assert (await db.get(Homework, data["previous_id"])).due_date == date(2026, 11, 30)


async def test_automatic_assignment_resumes_after_overdue_homework_is_solved(db, setup_homework):
    data = setup_homework
    step = Step(lesson_id=data["third_id"], title="Последняя задача", order=2, content={})
    theory = Step(lesson_id=data["third_id"], title="Непройденная теория", order=3, content={})
    db.add_all([step, theory])
    await db.flush()
    task = Task(step_id=step.id)
    db.add(task)
    await db.commit()
    task_id = task.id
    assert await generate_due_homework(db, user_id=data["user_id"], now=NOW) is None
    await accept(db, data["user_id"], task_id)
    # A later failure does not revoke a previously accepted solution.
    await accept(db, data["user_id"], data["task_ids"][0], SubmissionStatus.WRONG_ANSWER)
    now = NOW + timedelta(days=3)
    result = await generate_due_homework(db, user_id=data["user_id"], now=now)
    assert result.url == f'/{data["slug"]}/lessons/{data["fourth_id"]}/steps'
    assert result.due_date == date(2026, 12, 7)
    assert (await db.get(Homework, data["previous_id"])).due_date == date(2026, 11, 30)
    assert await generate_due_homework(db, user_id=data["user_id"], now=now) is None
    assert await db.scalar(select(func.count()).select_from(Homework)) == 2
    assert await db.scalar(select(func.count()).select_from(Notification)) == 1


async def test_step_homework_only_requires_tasks_from_its_starting_step(db, setup_homework):
    data = setup_homework
    # Tied positions use IDs; a larger position is later even with a smaller ID.
    earlier = Step(lesson_id=data["third_id"], title="До начала ДЗ", order=1, content={})
    db.add(earlier)
    await db.flush()
    start = Step(lesson_id=data["third_id"], title="Начало ДЗ", order=1, content={})
    db.add(start)
    await db.flush()
    task = Task(step_id=start.id)
    db.add_all([Task(step_id=earlier.id), task])
    original_step = await db.get(Step, data["step_id"])
    original_step.order = 2
    previous = await db.get(Homework, data["previous_id"])
    previous.url = f'/{data["slug"]}/steps/{start.id}'
    await db.commit()
    task_id = task.id
    assert await generate_due_homework(db, user_id=data["user_id"], now=NOW) is None
    await accept(db, data["user_id"], task_id)
    result = await generate_due_homework(db, user_id=data["user_id"], now=NOW)
    assert result.url == f'/{data["slug"]}/lessons/{data["fourth_id"]}/steps'


async def test_current_lesson_without_code_tasks_does_not_block_automatic_assignment(db, setup_homework):
    data = setup_homework
    await db.delete(await db.get(Task, data["task_ids"][0]))
    await db.commit()
    result = await generate_due_homework(db, user_id=data["user_id"], now=NOW)
    assert result.url == f'/{data["slug"]}/lessons/{data["fourth_id"]}/steps'


async def test_skips_solved_lessons_across_sections_and_ignores_later_failures(db, setup_homework):
    data = setup_homework
    await accept(db, data["user_id"], data["task_ids"][1])
    await accept(db, data["user_id"], data["task_ids"][1], SubmissionStatus.WRONG_ANSWER)
    # Neither another pupil's accepted solution nor a step-completion mark
    # counts as this pupil solving the last lesson's task.
    await accept(db, data["actor_id"], data["task_ids"][2])
    db.add(StepProgress(user_id=data["user_id"], step_id=data["last_step_id"]))
    await db.commit()
    result = await generate_due_homework(db, user_id=data["user_id"], now=NOW)
    assert result.url == f'/{data["slug"]}/lessons/{data["last_id"]}/steps'
    assert await db.scalar(select(func.count()).select_from(Homework)) == 2
    assert await db.scalar(select(func.count()).select_from(Notification)) == 1


@pytest.mark.parametrize("status", [SubmissionStatus.WRONG_ANSWER, SubmissionStatus.RUNNING, SubmissionStatus.PENDING])
async def test_partially_solved_lesson_is_still_selected(db, setup_homework, status):
    data = setup_homework
    await accept(db, data["user_id"], data["task_ids"][1])
    step = Step(lesson_id=data["fourth_id"], title="Вторая задача", order=2, content={})
    db.add(step)
    await db.flush()
    task = Task(step_id=step.id)
    db.add(task)
    await db.flush()
    await accept(db, data["user_id"], task.id, status)
    result = await generate_due_homework(db, user_id=data["user_id"], now=NOW)
    assert result.url == f'/{data["slug"]}/lessons/{data["fourth_id"]}/steps'


async def test_lessons_without_tasks_are_skipped(db, setup_homework):
    data = setup_homework
    await db.delete(await db.get(Task, data["task_ids"][1]))
    await db.commit()
    result = await generate_due_homework(db, user_id=data["user_id"], now=NOW)
    assert result.url == f'/{data["slug"]}/lessons/{data["last_id"]}/steps'


async def test_all_remaining_lessons_solved_does_not_assign_or_cross_to_another_course(db, setup_homework, course_factory):
    data = setup_homework
    for task_id in data["task_ids"][1:]:
        await accept(db, data["user_id"], task_id)
    course = await course_factory(slug="other-course", is_published=True)
    section = Section(course_id=course.id, title="Другой курс", order=100)
    db.add(section)
    await db.flush()
    lesson = Lesson(section_id=section.id, title="Не назначать", order=100)
    db.add(lesson)
    await db.flush()
    step = Step(lesson_id=lesson.id, title="Задача другого курса", order=1, content={})
    db.add(step)
    await db.flush()
    db.add(Task(step_id=step.id))
    await db.commit()
    assert await generate_due_homework(db, user_id=data["user_id"], now=NOW) is None
    assert await db.scalar(select(func.count()).select_from(Homework)) == 1
    assert await db.scalar(select(func.count()).select_from(Notification)) == 0


@pytest.mark.parametrize("method,suffix,payload", [
    ("GET", "/navigation", None),
    ("POST", "/move", {"direction": "next", "expected_homework_id": 1}),
])
async def test_navigation_admin_only(client, auth_headers, method, suffix, payload):
    path = settings_url(1) + suffix
    assert (await client.request(method, path, json=payload)).status_code == 401
    assert (await client.request(method, path, json=payload, headers=auth_headers)).status_code == 403


async def test_navigation_preview_and_manual_moves_skip_solved_forward_but_allow_revisiting(client, db, admin_headers, setup_homework):
    data = setup_homework
    await db.execute(delete(Submission).where(Submission.task_id == data["task_ids"][0]))
    await accept(db, data["user_id"], data["task_ids"][1])
    path = settings_url(data["user_id"])
    navigation = (await client.get(path + "/navigation", headers=admin_headers)).json()
    assert navigation["homework"]["id"] == data["previous_id"]
    assert navigation["current_lesson"]["id"] == data["third_id"]
    assert navigation["previous_lesson"] is None
    assert navigation["next_lesson"]["id"] == data["last_id"]
    # Buttons work even before the old deadline and leave old homework intact.
    previous = await db.get(Homework, data["previous_id"])
    previous.due_date = date(2030, 1, 1)
    await db.commit()
    forward = await client.post(path + "/move", headers=admin_headers,
                                json={"direction": "next", "expected_homework_id": data["previous_id"]})
    assert forward.status_code == 201
    assert forward.json()["url"] == navigation["next_lesson"]["url"]
    assert forward.json()["due_date"]
    assert (await db.get(Homework, data["previous_id"])).due_date == date(2030, 1, 1)
    backward = await client.post(path + "/move", headers=admin_headers,
                                 json={"direction": "previous", "expected_homework_id": forward.json()["id"]})
    assert backward.status_code == 201
    assert backward.json()["url"] == f'/{data["slug"]}/lessons/{data["fourth_id"]}/steps'
    assert await db.scalar(select(func.count()).select_from(Homework)) == 3
    assert await db.scalar(select(func.count()).select_from(Notification)) == 2


async def test_move_rejects_stale_or_repeated_request(client, db, admin_headers, setup_homework):
    data = setup_homework
    path = settings_url(data["user_id"]) + "/move"
    payload = {"direction": "next", "expected_homework_id": data["previous_id"]}
    assert (await client.post(path, headers=admin_headers, json=payload)).status_code == 201
    response = await client.post(path, headers=admin_headers, json=payload)
    assert response.status_code == 409
    assert "изменилось" in response.json()["detail"]
    assert await db.scalar(select(func.count()).select_from(Homework)) == 2
    assert await db.scalar(select(func.count()).select_from(Notification)) == 1


@pytest.mark.parametrize("case", ["disabled", "no_homework", "external", "beginning", "all_solved"])
async def test_manual_moves_reject_unavailable_assignments(client, db, admin_headers, setup_homework, case):
    data = setup_homework
    previous = await db.get(Homework, data["previous_id"])
    if case == "disabled":
        (await db.get(AutoHomeworkSchedule, data["user_id"])).enabled = False
    elif case == "no_homework":
        await db.delete(previous)
    elif case == "external":
        previous.url = "https://elsewhere.example/python/lessons/1/steps"
    elif case == "all_solved":
        for task_id in data["task_ids"][1:]:
            await accept(db, data["user_id"], task_id)
    await db.commit()
    before = await db.scalar(select(func.count()).select_from(Homework))
    response = await client.post(settings_url(data["user_id"]) + "/move", headers=admin_headers,
                                 json={"direction": "previous" if case == "beginning" else "next",
                                       "expected_homework_id": data["previous_id"]})
    assert response.status_code == 409
    assert await db.scalar(select(func.count()).select_from(Homework)) == before
    assert await db.scalar(select(func.count()).select_from(Notification)) == 0


@pytest.mark.parametrize("payload", [
    {}, {"direction": "sideways", "expected_homework_id": 1}, {"direction": "next"},
    {"direction": "next", "expected_homework_id": 0},
    {"direction": "next", "expected_homework_id": 1, "user_id": 9},
])
async def test_move_validation(client, admin_headers, payload):
    assert (await client.post(settings_url(1) + "/move", headers=admin_headers, json=payload)).status_code == 422


async def test_concurrent_moves_create_one_assignment(db, setup_homework):
    from fastapi import HTTPException

    data = setup_homework
    payload = AutoHomeworkMove(direction="next", expected_homework_id=data["previous_id"])
    async def click():
        async with AsyncSession(db.bind, expire_on_commit=False) as session:
            try:
                await assign_adjacent_homework(session, user_id=data["user_id"], actor_id=data["actor_id"], data=payload, now=NOW)
                return 201
            except HTTPException as error:
                return error.status_code
    assert sorted(await asyncio.gather(click(), click())) == [201, 409]
    assert await db.scalar(select(func.count()).select_from(Homework)) == 2
    assert await db.scalar(select(func.count()).select_from(Notification)) == 1
