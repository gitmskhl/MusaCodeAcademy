import test from 'node:test';
import assert from 'node:assert/strict';
import { initSnowfall } from '../../app/static/js/snowfall.js';

const flush = () => new Promise(resolve => setImmediate(resolve));

function events(target = {}) {
    const listeners = new Map();
    return Object.assign(target, {
        addEventListener: (name, handler) => listeners.set(name, handler),
        removeEventListener: name => listeners.delete(name),
        emit: (name, event) => listeners.get(name)?.(event),
    });
}

function element() {
    return {
        children: [], attrs: {}, style: { setProperty() {} },
        setAttribute(name, value) { this.attrs[name] = value; },
        appendChild(child) { this.children.push(child); child.parent = this; },
        remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
    };
}

function setup({ reducedMotion = false, width = 1200, fetchResponse } = {}) {
    const motion = events({ matches: reducedMotion });
    const document = events({ body: element(), hidden: false, createElement: element });
    const intervals = new Map();
    const timeouts = new Map();
    const window = events({
        innerWidth: width, matchMedia: () => motion,
        setInterval: (fn, ms) => { intervals.set(fn, ms); return fn; },
        clearInterval: fn => intervals.delete(fn),
        setTimeout: (fn, ms) => { timeouts.set(fn, ms); return fn; },
        clearTimeout: fn => timeouts.delete(fn),
    });
    let enabled = false;
    const requests = [];
    const app = initSnowfall({ document, window, fetch: async (...args) => {
        requests.push(args);
        return fetchResponse ? fetchResponse() : { ok: true, json: async () => ({ snow_enabled: enabled }) };
    } });
    return { app, document, window, motion, requests, intervals, timeouts,
        change: value => { enabled = value; },
        saved: value => document.emit('site-settings-changed', { detail: { snow_enabled: value } }),
    };
}

test('polls public settings without login and removes snow when disabled', async () => {
    const page = setup();
    await flush();
    assert.equal(page.document.body.children.length, 0);
    assert.equal(page.requests[0][0], '/api/site-settings');
    assert.equal(page.requests[0][1].cache, 'no-store');
    assert.equal([...page.intervals.values()][0], 30000);
    page.change(true);
    await page.app.refresh();
    const layer = page.document.body.children[0];
    assert.equal(layer.attrs['aria-hidden'], 'true');
    const flakes = layer.children.filter(child => child.className === 'site-snowfall__flake');
    assert.ok(flakes.length >= 18 && flakes.length <= 42);
    const garland = layer.children.find(child => child.className === 'site-garland');
    assert.ok(garland.children.length >= 8);
    await page.app.refresh();
    assert.equal(page.document.body.children.length, 1);
    page.change(false);
    await page.app.refresh();
    assert.equal(page.document.body.children.length, 0);
    page.app.destroy();
    assert.equal(page.intervals.size, 0);
    assert.equal(page.timeouts.size, 0);
});

test('honors reduced motion and stops rendering and fetching in hidden tabs', async () => {
    const page = setup({ reducedMotion: true, width: 375 });
    await flush();
    page.change(true);
    await page.app.refresh();
    assert.equal(page.document.body.children.length, 0);
    page.motion.matches = false;
    page.motion.emit('change');
    const children = page.document.body.children[0].children;
    assert.equal(children.filter(child => child.className === 'site-snowfall__flake').length, 18);
    assert.equal(children.filter(child => child.className === 'site-garland').length, 1);
    page.document.hidden = true;
    page.document.emit('visibilitychange');
    assert.equal(page.document.body.children.length, 0);
    const before = page.requests.length;
    await page.app.refresh();
    assert.equal(page.requests.length, before);
    page.change(false);
    page.document.hidden = false;
    page.document.emit('visibilitychange');
    await flush();
    assert.equal(page.document.body.children.length, 0);
    page.app.destroy();
});

test('admin saves apply immediately and stale public reads cannot undo them', async () => {
    let resolve;
    const page = setup({ fetchResponse: () => new Promise(done => { resolve = done; }) });
    page.saved(true);
    assert.equal(page.document.body.children.length, 1);
    resolve({ ok: true, json: async () => ({ snow_enabled: false }) });
    await flush();
    assert.equal(page.document.body.children.length, 1);
    page.saved(false);
    assert.equal(page.document.body.children.length, 0);
    page.app.destroy();
});

test('network errors remove snow and a later request recovers', async () => {
    let fail = true;
    const page = setup({ fetchResponse: () => {
        if (fail) throw new Error('offline');
        return { ok: true, json: async () => ({ snow_enabled: true }) };
    } });
    await flush();
    assert.equal(page.document.body.children.length, 0);
    fail = false;
    await page.app.refresh();
    assert.equal(page.document.body.children.length, 1);
    fail = true;
    await page.app.refresh();
    assert.equal(page.document.body.children.length, 0);
    page.app.destroy();
});

test('suspends on pagehide and resumes after back-forward navigation', async () => {
    const page = setup();
    await flush();
    page.change(true);
    await page.app.refresh();
    page.window.emit('pagehide');
    assert.equal(page.document.body.children.length, 0);
    assert.equal(page.intervals.size, 0);
    page.window.emit('pageshow');
    await flush();
    assert.equal(page.document.body.children.length, 1);
    assert.equal(page.intervals.size, 1);
    page.app.destroy();
});
