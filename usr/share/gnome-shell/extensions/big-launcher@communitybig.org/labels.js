// SPDX-License-Identifier: GPL-3.0-or-later
//
// Text shown in Big Launcher's lines: shortcut labels, the matched letters
// in color, and the accelerator that opens the launcher. Pure: no GNOME
// imports, testable with node.

const MODIFIER_NAMES = {super: 'Super', control: 'Ctrl', primary: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift'};
const MODIFIER_ORDER = ['Super', 'Ctrl', 'Alt', 'Shift'];

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// "<Super><Shift>b" -> {names: ['Super', 'Shift'], key: 'b'}: GTK writes
// every modifier in front of the key.
function splitAccel(accel) {
    const text = String(accel ?? '');
    const names = [];
    let i = 0;
    while (text[i] === '<') {
        const close = text.indexOf('>', i);
        if (close < 0)
            break;
        names.push(text.slice(i + 1, close));
        i = close + 1;
    }
    return {names, key: text.slice(i)};
}

/** "<Super><Shift>b" -> "Super+Shift+B", as the Center shows it. */
export function accelLabel(accel) {
    const split = splitAccel(accel);
    const mods = split.names.map(name => MODIFIER_NAMES[name.toLowerCase()] ?? name);
    mods.sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
    let key = split.key;
    key = key.length === 1 ? key.toUpperCase() : ({Return: 'Enter', space: 'Space'}[key] ?? key);
    return [...new Set(mods), key].join('+');
}

/**
 * "<Super>space" -> {mods: ['super'], key: 'space'}; null when there is no key.
 * Modifier names are lowercased; "primary" and "control" become "ctrl".
 */
export function parseAccel(accel) {
    const {names, key} = splitAccel(accel);
    const mods = names.map(m => {
        const name = m.toLowerCase();
        return name === 'control' || name === 'primary' ? 'ctrl' : name;
    });
    return key ? {mods: [...new Set(mods)].sort(byCodeUnit), key} : null;
}

const ESCAPES = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
const escape = text => text.replace(/[&<>"']/g, ch => ESCAPES[ch]);

/**
 * Pango markup of name with the letters at highlight (UTF-16 indexes, as
 * matcher.positions() gives them) in color. Every character is escaped; a
 * character outside the Basic Multilingual Plane (an emoji) stays whole.
 */
export function highlightMarkup(name, highlight, color) {
    const set = new Set(highlight);
    const text = String(name ?? '');
    let out = '';
    for (let i = 0; i < text.length;) {
        const width = text.codePointAt(i) > 0xffff ? 2 : 1;
        const safe = escape(text.slice(i, i + width));
        out += set.has(i) ? `<span foreground="${escape(String(color))}" weight="bold">${safe}</span>` : safe;
        i += width;
    }
    return out;
}

/**
 * A GNOME shortcut's list with the keys taken from it back. It is the list
 * from before, in its order, unless it was changed meanwhile; then the keys
 * go to the end.
 *
 * @param {string[]} current the list now
 * @param {{taken: string[], order: string[]}} saved the keys taken and the
 *   list before that (stored text: checked here)
 * @returns {string[]}
 */
export function giveBack(current, saved) {
    const texts = list => (Array.isArray(list) ? list.filter(a => typeof a === 'string') : []);
    // A bare list holds the keys taken, without their order.
    const taken = texts(Array.isArray(saved) ? saved : saved?.taken);
    const order = texts(saved?.order);
    const left = order.filter(a => !taken.includes(a));
    const untouched = order.length > 0 && left.length === current.length &&
        left.every((a, i) => a === current[i]);
    return untouched ? order : [...current, ...taken.filter(a => !current.includes(a))];
}
