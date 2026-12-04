import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const slug = 'python-basics-practice';
const descendants = node => [node, ...node.children.flatMap(descendants)];

class Element {
    constructor(tag = 'div') {
        this.tag = tag;
        this.children = [];
        this.handlers = {};
        this.dataset = {};
        this.style = {};
        this.hidden = false;
        this.classList = { toggle() {}, remove() {}, contains() { return false; } };
    }
    append(...nodes) {
        for (const node of nodes) {
            if (node.tag === 'fragment') this.append(...node.children);
            else { node.parentElement = this; this.children.push(node); }
        }
    }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    setAttribute(name, value) { this[name] = value; }
    getAttribute(name) { return this[name]; }
    removeAttribute(name) { delete this[name]; }
    addEventListener(type, handler) { this.handlers[type] = handler; }
    contains() { return false; }
    querySelectorAll(selector) {
        return descendants(this).filter(node => node.className === selector.slice(1));
    }
}

const response = data => ({ ok: true, status: 200, json: async () => data });
const viewer = {
    step: { id: 522, title: 'Возвращаем числа, списки и bool', content: {} },
    lesson: { id: 91, section_id: 15, title: 'Логические значения', steps: [{ id: 522, title: 'Напоминание' }] },
    navigation: { position: 1, total: 1, previous_step_id: null, next_step_id: null },
};
const progress = { completed_step_ids: [522], total_count: 1, completed_count: 1, percent: 100 };
const course = {
    id: 4, slug, title: 'Основы Python', is_enrolled: true,
    sections: [{ id: 15, title: 'Функции', order: 0, lessons: [{ id: 91, title: 'Логические значения' }] }],
};

async function openPage(filename, { progressFailure, primaryStatus, authenticationRequired = false } = {}) {
    const nodes = new Map();
    const node = selector => {
        if (!nodes.has(selector)) nodes.set(selector, new Element());
        return nodes.get(selector);
    };
    node('[data-step-viewer]').dataset = { stepId: '522', courseSlug: slug };
    node('[data-course-page]').dataset = { courseSlug: slug };
    node('[data-course-progress-bar]').parentElement = new Element();
    const listeners = {};
    const requests = [];
    let reloads = 0;
    const context = {
        document: {
            documentElement: { lang: 'ru' }, body: new Element('body'),
            querySelector: node,
            createElement: tag => new Element(tag),
            createDocumentFragment: () => new Element('fragment'),
            addEventListener(type, handler) { listeners[type] = handler; },
        },
        window: {
            location: { search: '', pathname: `/${slug}/steps/522`, reload() { reloads++; } },
            matchMedia: () => ({ matches: false, addEventListener() {} }),
        },
        localStorage: { getItem: () => null }, URLSearchParams,
        requireToken() { if (authenticationRequired) throw new Error('authentication-required'); },
        authFetch: async path => {
            requests.push(path);
            if (path.startsWith('/api/progress/')) {
                if (progressFailure === 'network') throw new TypeError('Failed to fetch');
                if (progressFailure === 'json') return { ...response(null), json: async () => { throw new SyntaxError('Invalid JSON'); } };
                if (progressFailure === 401) throw new Error('authentication-required');
                if (typeof progressFailure === 'number') return { ok: false, status: progressFailure };
                return response(path.includes('/courses/') ? { sections: [{ section_id: 15, percent: 100, completed_step_count: 1, total_step_count: 1 }] } : progress);
            }
            if (path.endsWith('/task')) return { ok: false, status: 404 };
            if (primaryStatus === 401) throw new Error('authentication-required');
            if (primaryStatus) return { ok: false, status: primaryStatus };
            return response(path.startsWith('/api/courses/') ? course : viewer);
        },
        getStepBlocks: () => [], registerImageSource() {},
        renderStep: holder => holder.replaceChildren(Object.assign(new Element('p'), { textContent: 'Материал урока' })),
        clearTaskViewer() {}, renderTaskError() {}, renderTaskViewer() {}, confirmUnenrollment() {},
    };
    const source = readFileSync(new URL(`../../app/static/js/${filename}`, import.meta.url), 'utf8')
        .replace(/^import[\s\S]*?from ['"][^'"]+['"];\n/gm, '');
    vm.runInNewContext(source, context);
    listeners.DOMContentLoaded?.();
    for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
    return { node, requests, reloads: () => reloads };
}

for (const failure of ['network', 'json', 503]) {
    test(`lesson materials remain available when progress fails: ${failure}`, async () => {
        const page = await openPage('step-viewer.js', { progressFailure: failure });
        assert.equal(page.node('[data-step-content]').children[0].textContent, 'Материал урока');
        assert.equal(page.node('[data-step-title]').textContent, viewer.step.title);
        assert.equal(page.node('[data-lesson-progress-label]').textContent, 'Прогресс временно недоступен');
        assert.equal(page.node('[data-step-complete-toggle]').hidden, true);
        assert.equal(page.node('[data-lesson-progress]').hidden, true);
        assert.equal(page.node('[data-back-to-lesson]').href, `/${slug}/sections/15/lessons`);
    });

    test(`course and its section links remain available when progress fails: ${failure}`, async () => {
        const page = await openPage('student_course_sections.js', { progressFailure: failure });
        assert.equal(page.node('[data-course-error]').hidden, true);
        assert.equal(page.node('[data-course-content]').hidden, false);
        assert.equal(page.node('[data-course-title]').textContent, course.title);
        assert.equal(page.node('[data-course-progress-count]').textContent, 'Прогресс временно недоступен');
        const sectionNodes = descendants(page.node('[data-sections]'));
        assert.ok(sectionNodes.some(node => node.href === `/${slug}/sections/15/lessons`));
        assert.ok(sectionNodes.filter(node => node.className === 'course-section-card__progress').every(node => node.hidden));
    });
}

test('completed lesson progress is displayed normally after a successful request', async () => {
    const page = await openPage('step-viewer.js');
    assert.equal(page.node('[data-step-complete-toggle]').hidden, false);
    assert.equal(page.node('[data-step-complete-toggle]').getAttribute('aria-pressed'), 'true');
    assert.equal(page.node('[data-lesson-progress]').getAttribute('aria-valuenow'), '100');
});

test('course progress is displayed normally after a successful request', async () => {
    const page = await openPage('student_course_sections.js');
    assert.equal(page.node('[data-course-progress-percent]').hidden, false);
    assert.equal(page.node('[data-course-progress-percent]').textContent, '100%');
});

for (const options of [{ primaryStatus: 403 }, { progressFailure: 403 }]) {
    test(`a confirmed enrollment denial still hides lesson materials: ${JSON.stringify(options)}`, async () => {
        const page = await openPage('step-viewer.js', options);
        assert.equal(page.node('[data-step-title]').textContent, 'Доступ закрыт');
        assert.equal(page.node('[data-step-content]').children[0].textContent, 'Запишись на курс, чтобы открыть материалы урока.');
    });
}

for (const filename of ['step-viewer.js', 'student_course_sections.js']) {
    test(`${filename} stops loading materials when the progress request requires login`, async () => {
        const page = await openPage(filename, { progressFailure: 401 });
        assert.ok(!page.node('[data-step-content]').children.some(node => node.textContent === 'Материал урока'));
        if (filename === 'student_course_sections.js') {
            assert.equal(page.node('[data-course-content]').hidden, true);
        }
    });
}

test('a missing session does not issue lesson API requests or flash a loading error', async () => {
    const page = await openPage('step-viewer.js', { authenticationRequired: true });
    assert.deepEqual(page.requests, []);
    assert.equal(page.node('[data-step-content]').children.length, 0);
});

test('a failed primary lesson request offers a retry at the same URL', async () => {
    const page = await openPage('step-viewer.js', { primaryStatus: 503 });
    const status = page.node('[data-step-content]').children[0];
    assert.equal(status.textContent, 'Не удалось загрузить материал шага.');
    const retry = status.children.find(node => node.tag === 'button');
    assert.equal(retry.textContent, 'Попробовать снова');
    retry.handlers.click();
    assert.equal(page.reloads(), 1);
});
