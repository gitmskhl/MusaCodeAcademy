import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../app/static/js/admin-site-settings.js', import.meta.url), 'utf8')
    .replace('export async function', 'async function');
const response = enabled => ({ ok: true, json: async () => ({ snow_enabled: enabled }) });

function setup(fetchResponse) {
    let click;
    const button = { disabled: true, attrs: {}, setAttribute(name, value) { this.attrs[name] = value; },
        addEventListener: (_, handler) => { click = handler; } };
    const status = { textContent: '' };
    const requests = [];
    const events = [];
    const timeouts = new Map();
    const context = vm.createContext({
        document: {
            querySelector: selector => selector === '[data-snow-toggle]' ? button : status,
            dispatchEvent: event => events.push(event),
        },
        localStorage: { getItem: () => 'admin-token' },
        fetch: async (...args) => { requests.push(args); return fetchResponse(...args); },
        window: {
            setTimeout: (fn, ms) => { timeouts.set(fn, ms); return fn; },
            clearTimeout: fn => timeouts.delete(fn),
        },
        AbortController, Error,
        CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    });
    const ready = vm.runInContext(`${source}\ninitSiteSettings();`, context);
    return { ready, button, status, requests, events, timeouts, click: () => click() };
}

test('loads the current value and saves a global toggle using admin credentials', async () => {
    const page = setup(url => response(url === '/api/admin/site-settings'));
    await page.ready;
    assert.equal(page.button.disabled, false);
    assert.equal(page.button.attrs['aria-pressed'], 'false');
    assert.equal(page.button.textContent, 'Включить украшения');
    await page.click();
    const [url, options] = page.requests[1];
    assert.equal(url, '/api/admin/site-settings');
    assert.equal(options.method, 'PUT');
    assert.equal(options.headers.Authorization, 'Bearer admin-token');
    assert.deepEqual(JSON.parse(options.body), { snow_enabled: true });
    assert.equal(page.button.attrs['aria-pressed'], 'true');
    assert.equal(page.button.textContent, 'Выключить украшения');
    assert.match(page.status.textContent, /Снегопад и гирлянда включены на всём сайте/);
    assert.equal(page.events[0].type, 'site-settings-changed');
    assert.equal(page.events[0].detail.snow_enabled, true);
    assert.equal(page.timeouts.size, 0);
});

test('loading failure offers a read retry before allowing a save', async () => {
    let fail = true;
    const page = setup(() => fail ? { ok: false } : response(true));
    await page.ready;
    assert.equal(page.button.textContent, 'Повторить загрузку');
    fail = false;
    await page.click();
    assert.equal(page.requests[1][0], '/api/site-settings');
    assert.equal(page.requests[1][1].method, undefined);
    assert.equal(page.button.attrs['aria-pressed'], 'true');
    assert.equal(page.events.length, 0);
});

test('failed saves preserve the displayed value and can be retried', async () => {
    let fail = true;
    const page = setup(url => url === '/api/site-settings' ? response(true)
        : fail ? { ok: false } : response(false));
    await page.ready;
    await page.click();
    assert.equal(page.button.attrs['aria-pressed'], 'true');
    assert.match(page.status.textContent, /Не удалось сохранить/);
    assert.equal(page.events.length, 0);
    fail = false;
    await page.click();
    assert.equal(page.button.attrs['aria-pressed'], 'false');
    assert.equal(page.events[0].detail.snow_enabled, false);
});

test('blocks repeated clicks until a save finishes', async () => {
    let finish;
    const page = setup(url => url === '/api/site-settings' ? response(false)
        : new Promise(resolve => { finish = resolve; }));
    await page.ready;
    const first = page.click();
    assert.equal(page.button.disabled, true);
    await page.click();
    assert.equal(page.requests.length, 2);
    finish(response(true));
    await first;
    assert.equal(page.button.disabled, false);
    assert.equal(page.events.length, 1);
});
