import { getStepBlocks } from './step-renderer/layout-renderers.js';
import { registerImageSource } from './step-renderer/image-sources.js';
import { renderStep } from './step-renderer/step-renderer.js';
import {
    clearTaskViewer,
    renderTaskError,
    renderTaskViewer,
} from './task-viewer/task-viewer.js';
import { authFetch, requireToken } from './course-auth.js';

const locales = Object.freeze({
    ru: {
        documentTitle: 'Материал урока',
        stepDocumentTitle: '{title} — Материал урока',
        backToLesson: '← К списку уроков',
        stepTitle: 'Загружаем урок…',
        progress: 'Шаг {current} из {total}',
        contentLoading: 'Загружаем материал…',
        contentEmpty: 'В этом шаге пока нет материалов.',
        contentLoadError: 'Не удалось загрузить материал шага.',
        accessDeniedTitle: 'Доступ закрыт',
        accessDeniedMessage: 'Запишись на курс, чтобы открыть материалы урока.',
        navigationLabel: 'Навигация по шагам',
        previousStep: '← Предыдущий шаг',
        nextStep: 'Следующий шаг →',
    },
});

const getLocale = () => {
    const language = document.documentElement.lang.split('-', 1)[0];
    return locales[language] ?? locales.ru;
};

const format = (template, values) =>
    Object.entries(values).reduce(
        (result, [key, value]) =>
            result.replaceAll(`{${key}}`, String(value)),
        template
    );

const messages = getLocale();
const adminPreview = new URLSearchParams(window.location.search).get('preview') === '1';

class AccessDeniedError extends Error {
    constructor() {
        super('access-denied');
    }
}

const elements = {
    root: document.querySelector('[data-step-viewer]'),
    title: document.querySelector('[data-step-title]'),
    progress: document.querySelector('[data-step-progress]'),
    completeToggle: document.querySelector('[data-step-complete-toggle]'),
    content: document.querySelector('[data-step-content]'),
    taskViewer: document.querySelector('[data-task-viewer]'),
    placeholder: document.querySelector('[data-content-placeholder]'),
    backToLesson: document.querySelector('[data-back-to-lesson]'),
    navigation: document.querySelector('[data-step-navigation]'),
    previousStep: document.querySelector('[data-previous-step]'),
    nextStep: document.querySelector('[data-next-step]'),
    drawer: document.querySelector('[data-step-drawer]'),
    drawerToggle: document.querySelector('[data-step-drawer-toggle]'),
    drawerBackdrop: document.querySelector('[data-step-drawer-backdrop]'),
    drawerTitle: document.querySelector('[data-step-drawer-title]'),
    drawerList: document.querySelector('[data-step-drawer-list]'),
    drawerMessage: document.querySelector('[data-step-drawer-message]'),
    drawerClose: document.querySelector('[data-step-drawer-close]'),
    lessonProgressLabel: document.querySelector('[data-lesson-progress-label]'),
    lessonProgress: document.querySelector('[data-lesson-progress]'),
    lessonProgressBar: document.querySelector('[data-lesson-progress-bar]'),
    progressError: document.querySelector('[data-step-progress-error]'),
};

const state = {
    currentStepId: null,
    lesson: null,
    progress: null,
    hasTask: false,
    isProgressSaving: false,
};

const desktopDrawer = window.matchMedia('(min-width: 1100px)');
const DRAWER_PREFERENCE_KEY = 'musa_code_academy_lesson_sidebar';
let desktopDrawerOpen = true;
try {
    desktopDrawerOpen = localStorage.getItem(DRAWER_PREFERENCE_KEY) !== 'closed';
} catch {
    // Keep navigation available when browser storage is disabled.
}

const setDrawerOpen = (isOpen, { focus = true, remember = false } = {}) => {
    const mobileOpen = isOpen && !desktopDrawer.matches;
    const visible = isOpen;
    if (desktopDrawer.matches && remember) {
        desktopDrawerOpen = visible;
        try {
            localStorage.setItem(DRAWER_PREFERENCE_KEY, visible ? 'open' : 'closed');
        } catch {
            // The panel still works when the preference cannot be persisted.
        }
    }
    document.body.classList.toggle('is-step-drawer-open', mobileOpen);
    document.body.classList.toggle('is-desktop-drawer-collapsed', desktopDrawer.matches && !visible);
    elements.drawerToggle.setAttribute('aria-expanded', String(visible));
    elements.drawerToggle.setAttribute('aria-label', visible ? 'Закрыть навигацию по шагам' : 'Открыть навигацию по шагам');
    elements.drawer.setAttribute('aria-hidden', String(!visible));
    elements.drawer.inert = !visible;
    elements.drawerClose.setAttribute('aria-label', desktopDrawer.matches ? 'Скрыть панель шагов' : 'Закрыть навигацию по шагам');
    elements.drawerClose.title = desktopDrawer.matches ? 'Скрыть панель шагов' : 'Закрыть';
    if (mobileOpen) {
        elements.drawer.setAttribute('role', 'dialog');
        elements.drawer.setAttribute('aria-modal', 'true');
    } else {
        elements.drawer.removeAttribute('role');
        elements.drawer.removeAttribute('aria-modal');
    }
    [document.querySelector('.app-header'), elements.root, document.querySelector('.app-footer'), elements.drawerToggle].forEach((element) => {
        if (element) element.inert = mobileOpen;
    });
    if (focus && visible) elements.drawerClose.focus();
};

const initDrawer = () => {
    if (!elements.drawer || !elements.drawerToggle || !elements.drawerBackdrop) return;
    const close = () => {
        setDrawerOpen(false, { remember: true });
        elements.drawerToggle.focus();
    };
    elements.drawerToggle.addEventListener('click', () => setDrawerOpen(true, { remember: true }));
    elements.drawerClose.addEventListener('click', close);
    elements.drawerBackdrop.addEventListener('click', close);
    document.addEventListener('keydown', (event) => {
        if (desktopDrawer.matches && event.key === 'Escape' && elements.drawer.contains(document.activeElement)) {
            close();
            return;
        }
        if (!document.body.classList.contains('is-step-drawer-open')) return;
        if (event.key === 'Escape') close();
        if (event.key === 'Tab') {
            const items = [...elements.drawer.querySelectorAll('button, a[href]')].filter((item) => !item.hidden && !item.disabled);
            const first = items[0];
            const last = items.at(-1);
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }
    });
    desktopDrawer.addEventListener('change', () => {
        const drawerHadFocus = elements.drawer.contains(document.activeElement);
        const toggleHadFocus = document.activeElement === elements.drawerToggle;
        setDrawerOpen(desktopDrawer.matches && desktopDrawerOpen, { focus: false });
        if (drawerHadFocus && elements.drawer.inert) elements.drawerToggle.focus();
        if (toggleHadFocus && desktopDrawer.matches && desktopDrawerOpen) elements.drawerClose.focus();
    });
    setDrawerOpen(desktopDrawer.matches && desktopDrawerOpen, { focus: false });
};

const showDrawerMessage = (message, { error = false } = {}) => {
    elements.drawerList.replaceChildren();
    elements.drawerMessage.textContent = message;
    elements.drawerMessage.hidden = false;
    elements.drawerMessage.classList.toggle(
        'step-drawer__message--error',
        error
    );
};

const getStepUrl = (stepId) => {
    const courseSlug = elements.root.dataset.courseSlug.trim();
    return `/${encodeURIComponent(courseSlug)}/steps/${encodeURIComponent(stepId)}${adminPreview ? '?preview=1' : ''}`;
};

const setLessonListLink = (sectionId) => {
    const courseSlug = elements.root.dataset.courseSlug.trim();
    elements.backToLesson.href =
        `/${encodeURIComponent(courseSlug)}/sections/` +
        `${encodeURIComponent(sectionId)}/lessons`;
    elements.backToLesson.removeAttribute('aria-disabled');
};

const getCompletedStepIds = () =>
    new Set(
        Array.isArray(state.progress?.completed_step_ids)
            ? state.progress.completed_step_ids
            : []
    );

const renderDrawerSteps = (steps, currentStepId) => {
    elements.drawerList.replaceChildren();
    elements.drawerMessage.hidden = true;
    elements.drawerMessage.classList.remove('step-drawer__message--error');

    if (steps.length === 0) {
        showDrawerMessage('В этом уроке пока нет шагов.');
        return;
    }

    const fragment = document.createDocumentFragment();
    const completedStepIds = getCompletedStepIds();
    steps.forEach((step) => {
        const isCurrent = step.id === currentStepId;
        const isCompleted = completedStepIds.has(step.id);
        const item = document.createElement('li');
        const link = document.createElement('a');
        const status = document.createElement('span');
        const title = document.createElement('span');

        item.className = 'step-drawer__item';
        link.className = 'step-drawer__link';
        link.href = getStepUrl(step.id);
        link.dataset.drawerStepId = String(step.id);
        link.classList.toggle('is-completed', isCompleted);
        if (isCurrent) {
            link.setAttribute('aria-current', 'step');
        }

        status.className = 'step-drawer__status';
        status.setAttribute('aria-hidden', 'true');
        title.textContent = step.title;
        status.textContent = isCompleted ? '✓' : isCurrent ? '●' : '○';

        link.append(status, title);
        item.append(link);
        fragment.append(item);
    });
    elements.drawerList.append(fragment);
};

const renderDrawer = (lesson, currentStepId) => {
    setLessonListLink(lesson.section_id);
    elements.drawerTitle.textContent = lesson.title;
    document.querySelector('[data-step-lesson-name]').textContent = lesson.title;
    document.querySelector('[data-step-course-link]').href = `/${encodeURIComponent(elements.root.dataset.courseSlug)}/sections`;
    renderDrawerSteps(
        Array.isArray(lesson.steps) ? lesson.steps : [],
        currentStepId
    );
};

const renderProgressState = () => {
    if (!elements.completeToggle || state.currentStepId === null) {
        return;
    }

    const isCompleted = getCompletedStepIds().has(state.currentStepId);

    elements.completeToggle.hidden = state.hasTask || adminPreview || !state.progress;
    elements.completeToggle.disabled = state.isProgressSaving;
    elements.completeToggle.classList.toggle('is-completed', isCompleted);
    elements.completeToggle.textContent = isCompleted ? 'Шаг пройден ✓' : 'Отметить шаг как пройденный';
    elements.completeToggle.setAttribute('aria-pressed', String(isCompleted));
    if (state.progress) {
        const percent = Math.max(0, Math.min(100, Number(state.progress.percent) || 0));
        elements.lessonProgressLabel.textContent = `Пройдено ${state.progress.completed_count} из ${state.progress.total_count} шагов`;
        elements.lessonProgress.setAttribute('aria-valuenow', String(percent));
        elements.lessonProgressBar.style.width = `${percent}%`;
    } else {
        elements.lessonProgressLabel.textContent = adminPreview ? 'Просмотр урока' : 'Прогресс временно недоступен';
    }
    elements.lessonProgress.hidden = adminPreview || !state.progress;

    if (state.lesson) {
        renderDrawer(state.lesson, state.currentStepId);
    }
};

const loadLessonProgress = async (lessonId) => {
    try {
        const response = await authFetch(
            `/api/progress/lessons/${encodeURIComponent(lessonId)}`
        );
        if (response.status === 403) {
            throw new AccessDeniedError();
        }
        return response.ok ? await response.json() : null;
    } catch (error) {
        if (error instanceof AccessDeniedError || error.message === 'authentication-required') {
            throw error;
        }
        // Progress is optional once the viewer API has confirmed lesson access.
        return null;
    }
};

const updateLocalProgress = (stepId, isCompleted) => {
    const completedIds = getCompletedStepIds();
    if (isCompleted) {
        completedIds.add(stepId);
    } else {
        completedIds.delete(stepId);
    }

    const orderedStepIds = Array.isArray(state.lesson?.steps)
        ? state.lesson.steps.map((step) => step.id)
        : [...completedIds];
    const completedStepIds = orderedStepIds.filter((id) => completedIds.has(id));
    const totalCount = Number(state.progress?.total_count) || orderedStepIds.length;

    state.progress = {
        lesson_id: state.lesson?.id,
        completed_step_ids: completedStepIds,
        completed_count: completedStepIds.length,
        total_count: totalCount,
        percent: totalCount
            ? Math.round((completedStepIds.length / totalCount) * 100)
            : 0,
    };
};

const toggleCurrentStepProgress = async () => {
    if (state.currentStepId === null || state.isProgressSaving) {
        return;
    }

    const isCompleted = getCompletedStepIds().has(state.currentStepId);
    state.isProgressSaving = true;
    elements.progressError.hidden = true;
    renderProgressState();

    try {
        const response = await authFetch(
            `/api/progress/steps/${encodeURIComponent(state.currentStepId)}`,
            { method: isCompleted ? 'DELETE' : 'POST' }
        );
        if (!response.ok) {
            throw new Error('progress-request-failed');
        }

        updateLocalProgress(state.currentStepId, !isCompleted);
    } catch (error) {
        if (error.message !== 'authentication-required') {
            elements.progressError.textContent = 'Не удалось сохранить прогресс. Попробуй ещё раз.';
            elements.progressError.hidden = false;
        }
    } finally {
        state.isProgressSaving = false;
        renderProgressState();
    }
};

const completeCurrentStep = async () => {
    if (
        state.currentStepId === null ||
        state.isProgressSaving ||
        getCompletedStepIds().has(state.currentStepId)
    ) {
        return;
    }

    state.isProgressSaving = true;
    elements.progressError.hidden = true;
    renderProgressState();

    try {
        const response = await authFetch(
            `/api/progress/steps/${encodeURIComponent(state.currentStepId)}`,
            { method: 'POST' }
        );
        if (!response.ok) {
            throw new Error('progress-request-failed');
        }

        updateLocalProgress(state.currentStepId, true);
    } catch (error) {
        if (error.message !== 'authentication-required') {
            elements.progressError.textContent = 'Не удалось сохранить прогресс. Обнови страницу, чтобы попробовать снова.';
            elements.progressError.hidden = false;
        }
    } finally {
        state.isProgressSaving = false;
        renderProgressState();
    }
};

const handleDrawerNavigation = (event) => {
    const link = event.target.closest('[data-drawer-step-id]');
    if (!link) {
        return;
    }

    event.preventDefault();
    elements.drawerList
        .querySelectorAll('[aria-current="step"]')
        .forEach((currentLink) => {
            currentLink.removeAttribute('aria-current');
            currentLink.querySelector('.step-drawer__status').textContent = '○';
        });
    link.setAttribute('aria-current', 'step');
    link.querySelector('.step-drawer__status').textContent = '●';
    if (!desktopDrawer.matches) setDrawerOpen(false);
    window.location.assign(link.href);
};

const renderStepNavigation = (navigation) => {
    const previousStepId = navigation.previous_step_id;
    const nextStepId = navigation.next_step_id;

    elements.navigation.hidden = !previousStepId && !nextStepId;

    elements.previousStep.hidden = !previousStepId;
    elements.previousStep.disabled = !previousStepId;
    elements.previousStep.dataset.stepId = previousStepId
        ? String(previousStepId)
        : '';

    elements.nextStep.hidden = !nextStepId;
    elements.nextStep.disabled = !nextStepId;
    elements.nextStep.dataset.stepId = nextStepId ? String(nextStepId) : '';
};

const handleStepNavigation = (event) => {
    const button = event.target.closest('[data-previous-step], [data-next-step]');
    if (!button || button.disabled || button.hidden) {
        return;
    }

    const stepId = Number(button.dataset.stepId);
    if (!Number.isInteger(stepId) || stepId <= 0) {
        return;
    }

    button.disabled = true;
    window.location.assign(getStepUrl(stepId));
};

const localizePage = () => {
    document.title = messages.documentTitle;
    elements.backToLesson.textContent = messages.backToLesson;
    elements.title.textContent = messages.stepTitle;
    elements.progress.textContent = format(
        messages.progress,
        { current: 1, total: 12 }
    );
    elements.placeholder.textContent = messages.contentLoading;
    elements.navigation.setAttribute(
        'aria-label',
        messages.navigationLabel
    );
    elements.previousStep.textContent = messages.previousStep;
    elements.nextStep.textContent = messages.nextStep;
};

const createStatus = (message, { error = false, accessDenied = false, retry = false } = {}) => {
    const status = document.createElement('div');
    status.className = 'step-viewer__placeholder';
    status.classList.toggle('step-viewer__placeholder--error', error);
    status.classList.toggle('step-viewer__placeholder--access-denied', accessDenied);
    status.textContent = message;
    if (retry) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'step-viewer__navigation-button';
        button.textContent = 'Попробовать снова';
        button.addEventListener('click', () => window.location.reload());
        status.append(document.createElement('br'), button);
    }
    return status;
};

const renderAccessDenied = () => {
    document.title = messages.accessDeniedTitle;
    elements.title.textContent = messages.accessDeniedTitle;
    elements.progress.textContent = '';
    elements.completeToggle.hidden = true;
    elements.navigation.hidden = true;
    if (elements.taskViewer) {
        clearTaskViewer(elements.taskViewer);
    }
    showDrawerMessage(messages.accessDeniedMessage, { error: true });
    elements.content.replaceChildren(
        createStatus(messages.accessDeniedMessage, {
            error: true,
            accessDenied: true,
        })
    );
};

const getImageFileIds = (content) => [
    ...new Set(
        getStepBlocks(content)
            .filter((block) => block.type === 'image')
            .map((block) => block.data.file_id)
    ),
];

const loadImageSources = async (content) => {
    const fileIds = getImageFileIds(content);
    if (fileIds.length === 0) {
        return;
    }

    const params = new URLSearchParams();
    fileIds.forEach((fileId) => params.append('ids', String(fileId)));

    const response = await authFetch(`/api/files?${params}`);
    if (!response.ok) {
        return;
    }

    const files = await response.json();
    files.forEach((file) => registerImageSource(file.id, file.url));
};

const loadTask = async (stepId) => {
    if (!elements.taskViewer) {
        state.hasTask = false;
        return;
    }

    try {
        const response = await authFetch(
            adminPreview ? `/api/tasks/admin/by-step/${encodeURIComponent(stepId)}`
                : `/api/steps/${encodeURIComponent(stepId)}/task`
        );

        if (response.status === 403) {
            renderTaskError(
                elements.taskViewer,
                messages.accessDeniedMessage
            );
            return;
        }

        if (response.status === 404) {
            state.hasTask = false;
            clearTaskViewer(elements.taskViewer);
            return;
        }

        if (!response.ok) {
            renderTaskError(
                elements.taskViewer,
                'Не удалось загрузить практическое задание.'
            );
            return;
        }

        state.hasTask = true;
        renderTaskViewer(elements.taskViewer, await response.json(), {
            onAccepted: completeCurrentStep,
            preview: adminPreview,
        });
    } catch {
        renderTaskError(
            elements.taskViewer,
            'Не удалось загрузить практическое задание.'
        );
    }
};

const loadStep = async () => {
    const stepId = Number(elements.root?.dataset.stepId);
    if (!Number.isInteger(stepId) || stepId <= 0) {
        throw new Error('invalid-step-id');
    }

    const courseSlug = elements.root?.dataset.courseSlug?.trim();
    if (!courseSlug) {
        throw new Error('invalid-course-slug');
    }

    const params = new URLSearchParams({
        course_slug: courseSlug,
    });
    const response = await authFetch(
        `/api/steps/${encodeURIComponent(stepId)}/viewer${adminPreview ? '/admin' : ''}?${params}`
    );
    if (response.status === 403) {
        throw new AccessDeniedError();
    }
    if (!response.ok) {
        throw new Error('step-request-failed');
    }

    const viewer = await response.json();
    const { step, navigation, lesson } = viewer;
    state.currentStepId = step.id;
    state.lesson = lesson;
    state.progress = adminPreview ? null : await loadLessonProgress(lesson.id);
    try {
        await loadImageSources(step.content);
    } catch {
        // The remaining blocks can still be displayed without resolved images.
    }

    elements.title.textContent = step.title;
    elements.progress.textContent = format(messages.progress, {
        current: navigation.position,
        total: navigation.total,
    });
    renderStepNavigation(navigation);
    document.title = format(messages.stepDocumentTitle, {
        title: step.title,
    });
    renderStep(elements.content, step.content, {
        renderEmpty: () => createStatus(messages.contentEmpty),
    });
    await loadTask(step.id);
    renderDrawer(lesson, step.id);
    renderProgressState();
};

const init = async () => {
    if (!elements.root) {
        return;
    }

    initDrawer();
    elements.drawerList.addEventListener('click', handleDrawerNavigation);
    elements.navigation.addEventListener('click', handleStepNavigation);
    elements.completeToggle?.addEventListener('click', toggleCurrentStepProgress);
    localizePage();
    try {
        requireToken();
        await loadStep();
    } catch (error) {
        if (error.message === 'authentication-required') {
            return;
        }
        if (error instanceof AccessDeniedError) {
            renderAccessDenied();
        } else {
            showDrawerMessage('Не удалось загрузить шаги урока.', { error: true });
            elements.content.replaceChildren(
                createStatus(messages.contentLoadError, { error: true, retry: true })
            );
        }
    } finally {
        elements.content.setAttribute('aria-busy', 'false');
    }
};

init();
