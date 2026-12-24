export async function initSiteSettings() {
    const button = document.querySelector('[data-snow-toggle]');
    const status = document.querySelector('[data-snow-status]');
    if (!button || !status) return;
    let enabled = null;
    let busy = false;

    function render() {
        button.disabled = busy;
        button.textContent = enabled === null ? 'Повторить загрузку'
            : enabled ? 'Выключить украшения' : 'Включить украшения';
        if (enabled !== null) button.setAttribute('aria-pressed', String(enabled));
    }

    async function request(save = false) {
        if (busy) return;
        busy = true;
        button.disabled = true;
        status.textContent = save ? 'Сохраняем…' : 'Загружаем настройки…';
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 10000);
        try {
            const options = { cache: 'no-store', signal: controller.signal };
            if (save) Object.assign(options, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${localStorage.getItem('musa_code_academy_token') || ''}`,
                },
                body: JSON.stringify({ snow_enabled: !enabled }),
            });
            const response = await fetch(save ? '/api/admin/site-settings' : '/api/site-settings', options);
            if (!response.ok) throw new Error('Settings request failed');
            const data = await response.json();
            if (typeof data.snow_enabled !== 'boolean') throw new Error('Invalid site settings');
            enabled = data.snow_enabled;
            status.textContent = enabled
                ? 'Снегопад и гирлянда включены на всём сайте.' : 'Снегопад и гирлянда выключены на всём сайте.';
            if (save) document.dispatchEvent(new CustomEvent('site-settings-changed', { detail: data }));
        } catch {
            status.textContent = save
                ? 'Не удалось сохранить настройку. Проверьте подключение и права доступа, затем попробуйте снова.'
                : 'Не удалось загрузить настройку. Нажмите «Повторить загрузку».';
        } finally {
            window.clearTimeout(timeout);
            busy = false;
            render();
        }
    }

    button.addEventListener('click', () => request(enabled !== null));
    await request();
}
