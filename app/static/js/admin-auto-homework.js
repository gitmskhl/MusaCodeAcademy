import { el } from './notifications.js';

const weekdays = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
const shortDays = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

export function createAutoHomeworkSettings({ user, api }) {
    const element = el('div', null, 'auto-homework');
    const status = el('p', 'Загружаем настройки автоДЗ…', 'monitoring-muted');
    status.setAttribute('role', 'status');
    const error = el('p', '', 'field-error');
    error.setAttribute('role', 'alert');
    const actions = el('div', null, 'monitoring-actions');
    const configure = el('button', 'Настроить автоДЗ', 'button button--ghost');
    const disable = el('button', 'Выключить автоДЗ', 'button button--ghost');
    const retry = el('button', 'Повторить загрузку настроек', 'button button--ghost');
    for (const button of [configure, disable, retry]) button.type = 'button';
    configure.disabled = true;
    disable.hidden = retry.hidden = true;
    actions.append(configure, disable, retry);
    element.append(el('h3', 'Автоматическое назначение ДЗ'), status, actions, error);
    const path = `/api/admin/users/${user.id}/auto-homework`;
    let settings;
    let saving = false;
    let opened = false;
    const render = () => {
        configure.disabled = disable.disabled = saving || !settings;
        configure.textContent = settings?.enabled ? 'Изменить расписание' : 'Настроить автоДЗ';
        disable.hidden = !settings?.enabled;
        if (settings) status.textContent = settings.enabled
            ? `АвтоДЗ включено · Занятия: ${settings.weekdays.map(day => shortDays[day]).join(', ')} · ${settings.timezone}`
            : 'АвтоДЗ выключено.';
    };
    const saveSettings = async data => {
        settings = await api(path, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
        });
    };
    const load = async () => {
        retry.hidden = true;
        error.textContent = '';
        try { settings = await api(path); }
        catch (failure) {
            status.textContent = 'Настройки автоДЗ не загружены.';
            error.textContent = failure.message;
            retry.hidden = false;
        }
        render();
    };
    retry.addEventListener('click', () => void load());
    disable.addEventListener('click', async () => {
        if (saving || !settings) return;
        saving = true;
        error.textContent = '';
        render();
        try { await saveSettings({ ...settings, enabled: false }); }
        catch (failure) { error.textContent = failure.message; }
        finally { saving = false; render(); }
    });
    configure.addEventListener('click', () => {
        if (opened || saving || !settings) return;
        opened = true;
        error.textContent = '';
        const dialog = el('dialog', null, 'block-dialog auto-homework-dialog');
        dialog.setAttribute('aria-label', 'Настройки автоматического ДЗ');
        const form = el('form', null, 'admin-form');
        const enabled = el('input');
        enabled.type = 'checkbox';
        enabled.checked = true;
        const enabledLabel = el('label', null, 'monitoring-ai-toggle');
        enabledLabel.append(enabled, el('span', 'Включить автоДЗ'));
        const days = el('fieldset', null, 'auto-homework-days');
        days.append(el('legend', 'Дни занятий'));
        const checkboxes = weekdays.map((name, day) => {
            const label = el('label');
            const input = el('input');
            input.type = 'checkbox';
            input.checked = settings.weekdays.includes(day);
            label.append(input, el('span', name));
            days.append(label);
            return input;
        });
        const timezoneLabel = el('label', 'Часовой пояс', 'field');
        const timezone = el('select');
        const zones = new Map([
            ['Europe/Moscow', 'Москва (UTC+3)'],
            ['UTC', 'Всемирное время (UTC)'],
        ]);
        const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (localZone && !zones.has(localZone)) zones.set(localZone, `${localZone} (часовой пояс браузера)`);
        if (!zones.has(settings.timezone)) zones.set(settings.timezone, settings.timezone);
        for (const [value, caption] of zones) {
            const option = el('option', caption);
            option.value = value;
            timezone.append(option);
        }
        timezone.value = settings.timezone;
        timezoneLabel.append(timezone);
        const message = el('p', '', 'field-error');
        message.setAttribute('role', 'alert');
        const save = el('button', 'Сохранить', 'button button--primary');
        save.type = 'submit';
        const cancel = el('button', 'Отмена', 'button button--ghost');
        cancel.type = 'button';
        const buttons = el('div', null, 'form-actions');
        buttons.append(save, cancel);
        form.append(el('h2', 'Автоматическое ДЗ'),
            el('p', `${user.first_name} ${user.last_name}`), enabledLabel, days, timezoneLabel,
            el('p', 'После окончания срока последнего ДЗ будет назначен следующий урок со сроком на ближайший день занятий, включая сегодняшний. Дата сдачи действует до конца дня в выбранном часовом поясе.', 'monitoring-muted'),
            el('p', 'Для начала назначьте ДЗ вручную со ссылкой на урок или степ и датой сдачи. Без предыдущего ДЗ, без срока или после последнего урока новое ДЗ не создаётся. Изменение расписания применяется к следующим назначениям.', 'monitoring-muted'),
            message, buttons);
        dialog.append(form);
        cancel.addEventListener('click', () => dialog.close());
        dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
        dialog.addEventListener('close', () => {
            opened = false;
            dialog.remove();
            configure.focus();
        });
        form.addEventListener('submit', async event => {
            event.preventDefault();
            if (saving) return;
            const selected = checkboxes.flatMap((input, day) => input.checked ? [day] : []);
            if (enabled.checked && !selected.length) {
                message.textContent = 'Выберите хотя бы один день занятий.';
                return;
            }
            saving = true;
            message.textContent = '';
            const controls = [enabled, ...checkboxes, timezone, save, cancel];
            controls.forEach(control => { control.disabled = true; });
            render();
            try {
                await saveSettings({ enabled: enabled.checked, weekdays: selected, timezone: timezone.value });
                saving = false;
                render();
                dialog.close();
            } catch (failure) { message.textContent = failure.message; }
            finally {
                saving = false;
                controls.forEach(control => { control.disabled = false; });
                render();
            }
        });
        document.body.append(dialog);
        dialog.showModal();
    });
    void load();
    return element;
}
