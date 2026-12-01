import { el } from './notifications.js';

const weekdays = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
const shortDays = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

export function createAutoHomeworkSettings({ user, api, onAssigned = () => {} }) {
    const element = el('div', null, 'auto-homework');
    const header = el('div', null, 'auto-homework__header');
    const icon = el('span', '↻', 'auto-homework__icon');
    icon.setAttribute('aria-hidden', 'true');
    const heading = el('div', null, 'auto-homework__heading');
    heading.append(el('span', 'УЧЕБНЫЙ РИТМ', 'auto-homework__eyebrow'), el('h3', 'Автоматическое ДЗ'));
    const badge = el('span', 'Загрузка', 'auto-homework__badge');
    header.append(icon, heading, badge);
    const status = el('p', 'Загружаем настройки автоДЗ…', 'auto-homework__status');
    status.setAttribute('role', 'status');
    const daysStrip = el('div', null, 'auto-homework__week');
    const dayChips = shortDays.map((caption, day) => {
        const chip = el('span', caption);
        chip.title = weekdays[day];
        daysStrip.append(chip);
        return chip;
    });
    const error = el('p', '', 'field-error');
    error.setAttribute('role', 'alert');
    const feedback = el('p', '', 'auto-homework__feedback');
    feedback.setAttribute('role', 'status');
    const navigation = el('div', null, 'auto-homework__navigation');
    navigation.hidden = true;
    const current = el('div', null, 'auto-homework__current');
    const currentTitle = el('strong');
    const refresh = el('button', 'Обновить уроки', 'auto-homework__refresh');
    refresh.type = 'button';
    const currentText = el('div');
    currentText.append(el('span', 'СЕЙЧАС НАЗНАЧЕНО', 'auto-homework__eyebrow'), currentTitle);
    current.append(currentText, refresh);
    const navStatus = el('p', '', 'auto-homework__hint');
    const moves = el('div', null, 'auto-homework__moves');
    function moveButton(direction, caption, arrow) {
        const button = el('button', null, `auto-homework__move auto-homework__move--${direction}`);
        button.type = 'button';
        button.setAttribute('aria-label', `Назначить ${direction === 'next' ? 'следующий' : 'предыдущий'} урок`);
        const top = el('span', null, 'auto-homework__move-top');
        const glyph = el('span', arrow, 'auto-homework__arrow');
        glyph.setAttribute('aria-hidden', 'true');
        top.append(el('span', caption), glyph);
        const title = el('strong', 'Загружаем урок…');
        const description = el('small');
        button.append(top, title, description);
        button.addEventListener('click', () => void move(direction));
        moves.append(button);
        return { button, title, description };
    }
    const previous = moveButton('previous', 'Предыдущий урок', '←');
    const next = moveButton('next', 'Следующее ДЗ', '→');
    navigation.append(current, moves, navStatus);
    const actions = el('div', null, 'auto-homework__actions');
    const configure = el('button', 'Настроить автоДЗ', 'button button--ghost');
    const disable = el('button', 'Выключить автоДЗ', 'button auto-homework__disable');
    const retry = el('button', 'Повторить загрузку настроек', 'button button--ghost');
    for (const button of [configure, disable, retry]) button.type = 'button';
    configure.disabled = true;
    disable.hidden = retry.hidden = true;
    actions.append(configure, disable, retry);
    element.append(header, status, daysStrip,
        el('p', 'Следующий урок с нерешёнными задачами — автоматически, по расписанию ученика.', 'auto-homework__description'),
        navigation, actions, feedback, error);
    const path = `/api/admin/users/${user.id}/auto-homework`;
    let settings;
    let saving = false;
    let opened = false;
    let navData;
    let loadingNavigation = false;
    let navRequest = 0;
    const render = () => {
        element.setAttribute('data-enabled', String(Boolean(settings?.enabled)));
        badge.setAttribute('data-enabled', String(Boolean(settings?.enabled)));
        badge.textContent = !settings ? 'Загрузка' : settings.enabled ? 'Включено' : 'Выключено';
        configure.disabled = disable.disabled = saving || !settings;
        configure.textContent = settings?.enabled ? 'Изменить расписание' : 'Настроить автоДЗ';
        disable.hidden = !settings?.enabled;
        if (settings) status.textContent = settings.enabled
            ? `АвтоДЗ включено · Занятия: ${settings.weekdays.map(day => shortDays[day]).join(', ')} · ${settings.timezone === 'Europe/Moscow' ? 'Москва, UTC+3' : settings.timezone}`
            : 'АвтоДЗ выключено.';
        dayChips.forEach((chip, day) => chip.setAttribute('data-active', String(Boolean(settings?.weekdays.includes(day)))));
        navigation.hidden = !settings?.enabled;
        refresh.disabled = saving || loadingNavigation;
        currentTitle.textContent = loadingNavigation ? 'Обновляем уроки…' : navData?.current_lesson?.title || 'Пока нет урока';
        for (const [direction, view] of [['previous', previous], ['next', next]]) {
            const lesson = navData?.[`${direction}_lesson`];
            view.button.disabled = saving || loadingNavigation || !lesson || !navData?.homework;
            view.title.textContent = loadingNavigation ? 'Загружаем урок…' : lesson?.title
                || (!navData ? 'Уроки не загружены' : navData.unavailable_reason ? 'Переход недоступен' : '')
                || (direction === 'next' ? 'Нет нерешённых уроков впереди' : 'Начало курса');
            view.description.textContent = lesson?.section_title || (!navData ? 'Нажмите «Обновить уроки»'
                : navData.unavailable_reason ? 'Проверьте последнее домашнее задание' : '') || (direction === 'next'
                ? 'Все задачи решены или курс закончился' : 'Предыдущего урока нет');
        }
        navStatus.textContent = navData?.unavailable_reason || 'Вперёд — с пропуском решённых уроков. Назад — на один урок, для повторения. Ученик получит новое ДЗ и уведомление.';
    };
    const loadNavigation = async () => {
        const version = ++navRequest;
        if (!settings?.enabled) { navData = null; loadingNavigation = false; render(); return; }
        loadingNavigation = true;
        render();
        try {
            const data = await api(`${path}/navigation`);
            if (version === navRequest) navData = data;
        } catch (failure) {
            if (version === navRequest) { navData = null; error.textContent = failure.message; }
        } finally {
            if (version === navRequest) { loadingNavigation = false; render(); }
        }
    };
    element.reloadNavigation = loadNavigation;
    refresh.addEventListener('click', () => { error.textContent = ''; void loadNavigation(); });
    async function move(direction) {
        if (saving || loadingNavigation || !settings?.enabled || !navData?.homework || !navData[`${direction}_lesson`]) return;
        const expectedId = navData.homework.id;
        saving = true;
        error.textContent = feedback.textContent = '';
        render();
        let assigned;
        try {
            assigned = await api(`${path}/move`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ direction, expected_homework_id: expectedId }),
            });
            feedback.textContent = `Назначено ДЗ «${assigned.title}». Уведомление отправлено ученику.`;
            await onAssigned(assigned);
        } catch (failure) {
            error.textContent = assigned ? `ДЗ назначено. Не удалось обновить страницу: ${failure.message}` : failure.message;
        } finally {
            await loadNavigation();
            saving = false;
            render();
        }
    }
    const saveSettings = async data => {
        settings = await api(path, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
        });
        await loadNavigation();
    };
    const load = async () => {
        retry.hidden = true;
        error.textContent = '';
        try { settings = await api(path); await loadNavigation(); }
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
        const enabledLabel = el('label', null, 'auto-homework-toggle');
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
        const buttons = el('div', null, 'form-actions auto-homework-dialog__actions');
        buttons.append(save, cancel);
        const info = el('div', null, 'auto-homework-dialog__info');
        info.append(el('strong', 'Готовые уроки пропускаются'),
            el('p', 'После окончания срока ДЗ выберем ближайший урок с нерешёнными задачами, если все задачи с кодом в текущем ДЗ решены. Иначе ДЗ и его срок останутся без изменений. Срок нового ДЗ — ближайший день занятий, включая сегодняшний, до конца дня.'));
        form.append(el('h2', 'Расписание автоДЗ'),
            el('p', `${user.first_name} ${user.last_name}`, 'auto-homework-dialog__student'), enabledLabel, days, timezoneLabel,
            info,
            el('p', 'Для старта нужно первое ДЗ со ссылкой на урок или степ и датой сдачи. Изменения расписания применяются к новым назначениям.', 'auto-homework-dialog__note'),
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
