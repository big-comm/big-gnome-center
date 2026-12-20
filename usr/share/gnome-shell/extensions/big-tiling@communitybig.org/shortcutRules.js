// SPDX-License-Identifier: GPL-3.0-or-later
//
// App shortcuts: which entries are valid and what a key press does; and how
// GNOME's own shortcuts are given back. Pure functions, no GNOME imports, so
// Node can test them.

const MODIFIER = /<(super|control|primary|ctrl|alt|meta|hyper)>/i;

/** Lowercase form used to compare accelerators ("<Primary>" is Control). */
export function accelKey(accel) {
    return String(accel).toLowerCase().replaceAll('<primary>', '<control>').replaceAll('<ctrl>', '<control>');
}

/**
 * The stored shortcuts that can be grabbed: an app id ending in .desktop
 * and an accelerator with a real modifier (Shift alone would steal typing).
 * When two apps share a key, the first one in id order keeps it.
 *
 * @param {object} raw app id -> accelerator (an a{ss} unpacked by GJS)
 * @returns {Array<[string, string]>} [app id, accelerator] pairs
 */
export function validShortcuts(raw) {
    const out = [];
    const used = new Set();
    for (const id of Object.keys(raw ?? {}).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
        const accel = String(raw[id] ?? '').trim();
        if (!id.endsWith('.desktop') || !MODIFIER.test(accel) || !/>[^<>]+$/.test(accel))
            continue;
        const key = accelKey(accel);
        if (used.has(key))
            continue;
        used.add(key);
        out.push([id, accel]);
    }
    return out;
}

/**
 * What a key press does for one app.
 *
 * @param {object} s
 * @param {boolean} s.starting the app is starting: wait, it is coming
 * @param {number} s.windows windows the app has anywhere
 * @param {boolean} s.focused the focused window is one of them
 * @param {boolean} s.here one of them is on the current workspace
 * @param {boolean} s.canOpenNew the app can open another window
 * @returns {'wait'|'launch'|'focus'|'new'|'activate'|'none'}
 */
export function chooseAction({starting, windows, focused, here, canOpenNew}) {
    if (starting)
        return 'wait';
    if (!windows)
        return 'launch';
    if (focused)
        return canOpenNew ? 'new' : 'none';
    if (here)
        return 'focus';
    // Its windows are all on other workspaces: a new one here keeps the
    // user where they are; an app with a single window is shown where it is.
    return canOpenNew ? 'new' : 'activate';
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
