import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutoHomeworkSettings } from '../../app/static/js/admin-auto-homework.js';

const flush = async () => {
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
};
class Element {
    constructor(tag) {
        this.tag = tag;
        this.children = [];
        this.handlers = {};
        this.disabled = this.hidden = this.checked = false;
    }
    append(...children) { children.forEach(child => { child.parent = this; this.children.push(child); }); }
    setAttribute(name, value) { this[name] = value; }
    addEventListener(name, handler) { this.handlers[name] = handler; }
    focus() { this.focused = true; }
    showModal() { this.open = true; }
    close() { this.open = false; this.handlers.close?.(); }
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
}
const descendants = node => [node, ...node.children.flatMap(descendants)];
const submit = form => form.handlers.submit({ preventDefault() {} });

function setup(initial = { enabled: false, weekdays: [], timezone: 'Europe/Moscow' }) {
    globalThis.document = { createElement: tag => new Element(tag), body: new Element('body') };
    const lesson = (id, title) => ({ id, title, section_title: 'Основы Python', url: `/python/lessons/${id}/steps` });
    const state = { settings: initial, failLoad: false, failSave: false, failMove: false, failNavigation: false, pending: null,
        navigation: { homework: { id: 41 }, current_lesson: lesson(3, 'Урок 3'),
            previous_lesson: lesson(2, 'Урок 2'), next_lesson: lesson(5, '<b>Урок 5</b>') } };
    const requests = [];
    const notices = [];
    const element = createAutoHomeworkSettings({
        user: { id: 7, first_name: '<b>Иван</b>', last_name: 'Петров' },
        onAssigned: item => notices.push(item),
        api: async (url, options) => {
            requests.push({ url, options });
            if (!options) {
                await flush();
                if (url.endsWith('/navigation')) {
                    if (state.failNavigation) throw new Error('Ошибка обновления уроков');
                    return structuredClone(state.navigation);
                }
                if (state.failLoad) throw new Error('Ошибка загрузки');
                return structuredClone(state.settings);
            }
            if (state.pending) await state.pending;
            if (url.endsWith('/move')) {
                if (state.failMove) throw new Error('Последнее ДЗ изменилось');
                const { direction, expected_homework_id: expected } = JSON.parse(options.body);
                assert.equal(expected, state.navigation.homework.id);
                const selected = state.navigation[`${direction}_lesson`];
                const item = { id: 42, title: selected.title, url: selected.url };
                state.navigation = { homework: item, current_lesson: selected,
                    previous_lesson: state.navigation.current_lesson, next_lesson: null };
                return item;
            }
            if (state.failSave) throw new Error('Ошибка сохранения');
            state.settings = JSON.parse(options.body);
            return structuredClone(state.settings);
        },
    });
    const nodes = descendants(element);
    const status = nodes.find(node => node.className === 'auto-homework__status');
    const actions = nodes.find(node => node.className === 'auto-homework__actions');
    const error = element.children.find(node => node.className === 'field-error');
    const next = nodes.find(node => node['aria-label'] === 'Назначить следующий урок');
    const previous = nodes.find(node => node['aria-label'] === 'Назначить предыдущий урок');
    const navigation = nodes.find(node => node.className === 'auto-homework__navigation');
    const refresh = nodes.find(node => node.className === 'auto-homework__refresh');
    const feedback = nodes.find(node => node.className === 'auto-homework__feedback');
    const [configure, disable, retry] = actions.children;
    return { state, requests, notices, element, status, configure, disable, retry, error, next, previous, navigation, refresh, feedback, open() {
        configure.handlers.click();
        const dialog = document.body.children.at(-1);
        const form = dialog.children[0];
        const nodes = descendants(form);
        const inputs = nodes.filter(node => node.tag === 'input');
        const buttons = nodes.filter(node => node.tag === 'button');
        return { dialog, form, enabled: inputs[0], days: inputs.slice(1),
            timezone: nodes.find(node => node.tag === 'select'),
            error: nodes.find(node => node.className === 'field-error'), save: buttons[0], cancel: buttons[1] };
    } };
}

test('loads per-student settings and opens a modal without changing them on cancel', async () => {
    const page = setup();
    assert.equal(page.configure.disabled, true);
    await flush();
    assert.equal(page.requests[0].url, '/api/admin/users/7/auto-homework');
    assert.equal(page.status.textContent, 'АвтоДЗ выключено.');
    assert.equal(page.disable.hidden, true);
    const modal = page.open();
    assert.equal(modal.dialog.open, true);
    assert.equal(modal.days.length, 7);
    assert.equal(modal.form.children[1].textContent, '<b>Иван</b> Петров');
    modal.days[0].checked = true;
    modal.cancel.handlers.click();
    assert.equal(page.requests.length, 1);
    assert.equal(document.body.children.length, 0);
    assert.equal(page.configure.focused, true);
});

test('validates days, enables automatic homework and restores the saved schedule on edit', async () => {
    const page = setup();
    await flush();
    const modal = page.open();
    await submit(modal.form);
    assert.match(modal.error.textContent, /Выберите хотя бы один день/);
    assert.equal(page.requests.length, 1);
    modal.days[0].checked = modal.days[2].checked = true;
    await submit(modal.form);
    assert.equal(page.requests.find(item => item.options)?.options.method, 'PUT');
    assert.deepEqual(page.state.settings, { enabled: true, weekdays: [0, 2], timezone: 'Europe/Moscow' });
    assert.match(page.status.textContent, /включено.*пн, ср/);
    assert.equal(page.configure.textContent, 'Изменить расписание');
    assert.equal(page.disable.hidden, false);
    const edit = page.open();
    assert.deepEqual(edit.days.map(input => input.checked), [true, false, true, false, false, false, false]);
    edit.days[0].checked = false;
    edit.days[4].checked = true;
    await submit(edit.form);
    assert.deepEqual(page.state.settings.weekdays, [2, 4]);
});

test('disable preserves schedule and failed disable leaves the saved state visible', async () => {
    const page = setup({ enabled: true, weekdays: [1, 3], timezone: 'UTC' });
    await flush();
    page.state.failSave = true;
    await page.disable.handlers.click();
    assert.equal(page.error.textContent, 'Ошибка сохранения');
    assert.match(page.status.textContent, /включено/);
    assert.equal(page.disable.disabled, false);
    page.state.failSave = false;
    await page.disable.handlers.click();
    assert.deepEqual(page.state.settings, { enabled: false, weekdays: [1, 3], timezone: 'UTC' });
    assert.equal(page.status.textContent, 'АвтоДЗ выключено.');
    const modal = page.open();
    assert.equal(modal.enabled.checked, true);
    assert.equal(modal.days[1].checked, true);
    assert.equal(modal.timezone.value, 'UTC');
});

test('a failed save keeps edits in the dialog for retry', async () => {
    const page = setup();
    await flush();
    const modal = page.open();
    modal.days[6].checked = true;
    page.state.failSave = true;
    await submit(modal.form);
    assert.equal(modal.dialog.open, true);
    assert.equal(modal.days[6].checked, true);
    assert.equal(modal.error.textContent, 'Ошибка сохранения');
    assert.equal(modal.save.disabled, false);
    page.state.failSave = false;
    await submit(modal.form);
    assert.equal(document.body.children.length, 0);
    assert.deepEqual(page.state.settings.weekdays, [6]);
});

test('pending save prevents repeat submission and dismissing the modal', async () => {
    const page = setup();
    await flush();
    const modal = page.open();
    modal.days[0].checked = true;
    let finish;
    page.state.pending = new Promise(resolve => { finish = resolve; });
    const saving = submit(modal.form);
    await submit(modal.form);
    assert.equal(page.requests.length, 2);
    assert.equal(modal.cancel.disabled, true);
    let prevented = false;
    modal.dialog.handlers.cancel({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    finish();
    await saving;
    assert.equal(page.configure.disabled, false);
    assert.equal(page.configure.focused, true);
});

test('loading failure disables edits and offers a retry', async () => {
    const page = setup();
    page.state.failLoad = true;
    await flush();
    assert.equal(page.configure.disabled, true);
    assert.equal(page.retry.hidden, false);
    assert.equal(page.error.textContent, 'Ошибка загрузки');
    page.state.failLoad = false;
    page.retry.handlers.click();
    await flush();
    assert.equal(page.configure.disabled, false);
    assert.equal(page.retry.hidden, true);
    assert.equal(page.error.textContent, '');
});

test('enabled auto homework shows lesson previews and refreshes after a manual assignment', async () => {
    const page = setup({ enabled: true, weekdays: [0, 2], timezone: 'Europe/Moscow' });
    await flush(); await flush();
    assert.equal(page.navigation.hidden, false);
    assert.equal(page.next.disabled, false);
    assert.equal(page.previous.disabled, false);
    assert.equal(page.next.children[1].textContent, '<b>Урок 5</b>');
    page.next.handlers.click();
    await flush(); await flush();
    const move = page.requests.find(item => item.options?.method === 'POST');
    assert.equal(move.url, '/api/admin/users/7/auto-homework/move');
    assert.deepEqual(JSON.parse(move.options.body), { direction: 'next', expected_homework_id: 41 });
    assert.equal(page.notices.length, 1);
    assert.match(page.feedback.textContent, /Назначено ДЗ.*Урок 5/);
    assert.equal(page.next.disabled, true);
    assert.equal(page.previous.children[1].textContent, 'Урок 3');
});

test('previous button uses the previous direction and blocks simultaneous actions', async () => {
    const page = setup({ enabled: true, weekdays: [0], timezone: 'UTC' });
    await flush(); await flush();
    let finish;
    page.state.pending = new Promise(resolve => { finish = resolve; });
    page.previous.handlers.click();
    page.next.handlers.click();
    assert.equal(page.previous.disabled, true);
    assert.equal(page.next.disabled, true);
    assert.equal(page.disable.disabled, true);
    const requests = page.requests.filter(item => item.options?.method === 'POST');
    assert.equal(requests.length, 1);
    assert.deepEqual(JSON.parse(requests[0].options.body), { direction: 'previous', expected_homework_id: 41 });
    finish();
    await flush(); await flush();
    assert.equal(page.notices[0].title, 'Урок 2');
});

test('stale assignment error refreshes previews and allows retry without a false success', async () => {
    const page = setup({ enabled: true, weekdays: [0], timezone: 'UTC' });
    await flush(); await flush();
    page.state.failMove = true;
    page.next.handlers.click();
    await flush(); await flush();
    assert.equal(page.error.textContent, 'Последнее ДЗ изменилось');
    assert.equal(page.notices.length, 0);
    assert.equal(page.feedback.textContent, '');
    assert.equal(page.next.disabled, false);
    assert.equal(page.requests.filter(item => item.url.endsWith('/navigation')).length, 2);
});

test('missing homework and failed navigation do not enable manual assignment', async () => {
    const page = setup({ enabled: true, weekdays: [0], timezone: 'UTC' });
    page.state.navigation = { homework: null, unavailable_reason: 'Назначьте первое ДЗ' };
    await flush(); await flush();
    assert.equal(page.next.disabled, true);
    assert.equal(page.previous.disabled, true);
    page.state.failNavigation = true;
    page.refresh.handlers.click();
    await flush(); await flush();
    assert.equal(page.error.textContent, 'Ошибка обновления уроков');
    assert.equal(page.next.disabled, true);
    page.state.failNavigation = false;
    page.state.navigation = { homework: { id: 41 }, next_lesson: { id: 6, title: 'Урок 6' } };
    page.refresh.handlers.click();
    await flush(); await flush();
    assert.equal(page.next.disabled, false);
});
