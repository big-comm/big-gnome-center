// SPDX-License-Identifier: GPL-3.0-or-later
//
// Text shown in Big Launcher's lines: shortcut labels, the matched letters
// in color, and the accelerator that opens the launcher. Pure: no GNOME
// imports, testable with node.

const MODIFIER_NAMES = {super: 'Super', control: 'Ctrl', primary: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift'};
const MODIFIER_ORDER = ['Super', 'Ctrl', 'Alt', 'Shift'];

/** "<Super><Shift>b" -> "Super+Shift+B", as the Center shows it. */
export function accelLabel(accel) {
    const mods = [...String(accel).matchAll(/<([^>]+)>/g)]
        .map(m => MODIFIER_NAMES[m[1].toLowerCase()] ?? m[1]);
    mods.sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
    let key = String(accel).replace(/<[^>]+>/g, '');
    key = key.length === 1 ? key.toUpperCase() : ({Return: 'Enter', space: 'Space'}[key] ?? key);
    return [...new Set(mods), key].join('+');
}

/**
 * "<Super>space" -> {mods: ['super'], key: 'space'}; null when there is no key.
 * Modifier names are lowercased; "primary" and "control" become "ctrl".
 */
export function parseAccel(accel) {
    const text = String(accel ?? '');
    const mods = [...text.matchAll(/<([^>]+)>/g)].map(m => {
        const name = m[1].toLowerCase();
        return name === 'control' || name === 'primary' ? 'ctrl' : name;
    });
    const key = text.replace(/<[^>]+>/g, '');
    return key ? {mods: [...new Set(mods)].sort(), key} : null;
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
        const code = text.charCodeAt(i);
        const width = code >= 0xd800 && code <= 0xdbff && i + 1 < text.length ? 2 : 1;
        const safe = escape(text.slice(i, i + width));
        out += set.has(i) ? `<span foreground="${escape(String(color))}" weight="bold">${safe}</span>` : safe;
        i += width;
    }
    return out;
}
