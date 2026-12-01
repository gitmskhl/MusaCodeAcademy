import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutoHomeworkSettings } from '../../app/static/js/admin-auto-homework.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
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
    const state = { settings: initial, failLoad: false, failSave: false, pending: null };
    const requests = [];
    const element = createAutoHomeworkSettings({
        user: { id: 7, first_name: '<b>Иван</b>', last_name: 'Петров' },
        api: async (url, options) => {
            requests.push({ url, options });
            if (!options) {
                await flush();
                if (state.failLoad) throw new Error('Ошибка загрузки');
                return structuredClone(state.settings);
            }
            if (state.pending) await state.pending;
            if (state.failSave) throw new Error('Ошибка сохранения');
            state.settings = JSON.parse(options.body);
            return structuredClone(state.settings);
        },
    });
    const [, status, actions, error] = element.children;
    const [configure, disable, retry] = actions.children;
    return { state, requests, element, status, configure, disable, retry, error, open() {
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
    assert.equal(page.requests.at(-1).options.method, 'PUT');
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
