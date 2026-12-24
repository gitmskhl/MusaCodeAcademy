// Snow and a garland share one site-wide setting, independent of login state.
export function initSnowfall({ document = globalThis.document, window = globalThis.window,
    fetch = globalThis.fetch } = {}) {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let enabled = false;
    let layer = null;
    let interval = null;
    let pending = null;
    let revision = 0;
    let destroyed = false;

    function render() {
        if (!enabled || motion.matches || document.hidden || destroyed) {
            layer?.remove();
            layer = null;
            return;
        }
        if (layer) return;
        layer = document.createElement('div');
        layer.className = 'site-snowfall';
        layer.setAttribute('aria-hidden', 'true');
        const garland = document.createElement('div');
        garland.className = 'site-garland';
        // Fixed spacing lets CSS clip extra bulbs on narrow screens after resize.
        const bulbCount = Math.max(8, Math.ceil(window.innerWidth / 52));
        for (let index = 0; index < bulbCount; index += 1) {
            const segment = document.createElement('span');
            segment.className = 'site-garland__segment';
            const bulb = document.createElement('span');
            bulb.className = 'site-garland__bulb';
            bulb.style.setProperty('--bulb-delay', `${-(index % 7) * 0.65}s`);
            segment.appendChild(bulb);
            garland.appendChild(segment);
        }
        layer.appendChild(garland);
        const count = Math.min(42, Math.max(18, Math.round(window.innerWidth / 32)));
        for (let index = 0; index < count; index += 1) {
            const flake = document.createElement('span');
            flake.className = 'site-snowfall__flake';
            flake.textContent = index % 4 === 0 ? '❄' : '•';
            flake.style.setProperty('--snow-x', `${Math.random() * 100}%`);
            flake.style.setProperty('--snow-size', `${5 + Math.random() * 8}px`);
            flake.style.setProperty('--snow-duration', `${12 + Math.random() * 14}s`);
            flake.style.setProperty('--snow-delay', `${-Math.random() * 26}s`);
            flake.style.setProperty('--snow-drift', `${-45 + Math.random() * 90}px`);
            flake.style.setProperty('--snow-opacity', `${0.3 + Math.random() * 0.4}`);
            layer.appendChild(flake);
        }
        document.body.appendChild(layer);
    }

    async function refresh() {
        if (pending || document.hidden || destroyed) return;
        const controller = new AbortController();
        pending = controller;
        const requestedRevision = revision;
        const timeout = window.setTimeout(() => controller.abort(), 8000);
        try {
            const response = await fetch('/api/site-settings', { cache: 'no-store', signal: controller.signal });
            if (!response.ok) throw new Error('Site settings unavailable');
            const data = await response.json();
            if (typeof data.snow_enabled !== 'boolean') throw new Error('Invalid site settings');
            if (!destroyed && requestedRevision === revision) {
                enabled = data.snow_enabled;
                render();
            }
        } catch {
            if (!destroyed && requestedRevision === revision) {
                enabled = false;
                render();
            }
        } finally {
            window.clearTimeout(timeout);
            pending = null;
        }
    }

    function onSettingsChanged(event) {
        if (typeof event.detail?.snow_enabled !== 'boolean') return;
        // Ignore a public read started before this admin saved the new value.
        revision += 1;
        enabled = event.detail.snow_enabled;
        render();
    }

    function onVisibilityChanged() {
        render();
        if (!document.hidden) void refresh();
    }

    function resume() {
        if (interval === null) interval = window.setInterval(() => void refresh(), 30000);
        render();
        void refresh();
    }

    function suspend() {
        window.clearInterval(interval);
        interval = null;
        revision += 1;
        pending?.abort();
        layer?.remove();
        layer = null;
    }

    document.addEventListener('visibilitychange', onVisibilityChanged);
    document.addEventListener('site-settings-changed', onSettingsChanged);
    motion.addEventListener('change', render);
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', resume);
    resume();

    return {
        refresh,
        destroy() {
            destroyed = true;
            suspend();
            document.removeEventListener('visibilitychange', onVisibilityChanged);
            document.removeEventListener('site-settings-changed', onSettingsChanged);
            motion.removeEventListener('change', render);
            window.removeEventListener('pagehide', suspend);
            window.removeEventListener('pageshow', resume);
        },
    };
}

if (typeof document !== 'undefined') initSnowfall();
