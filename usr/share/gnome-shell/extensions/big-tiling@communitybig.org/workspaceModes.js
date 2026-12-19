// SPDX-License-Identifier: GPL-3.0-or-later
//
// Which workspaces are tiled, kept by position (workspace 1, 2, 3...). Pure
// functions, no GNOME imports, so Node can test them.
//
// Every workspace follows the default mode ('free' or 'tiled') unless the
// user pressed Super+T there; only those choices are stored, as they were
// when the user made the last one.

export const MODES = ['free', 'tiled'];

/**
 * Reads the stored setting (an a{is} unpacked by GJS: keys are strings).
 *
 * @param {object} raw position -> mode
 * @returns {Map<number, string>} only valid, non-negative positions
 */
export function parseModes(raw) {
    const modes = new Map();
    for (const [key, mode] of Object.entries(raw ?? {})) {
        const index = Number(key);
        if (Number.isInteger(index) && index >= 0 && MODES.includes(mode))
            modes.set(index, mode);
    }
    return modes;
}

/** The plain object to store, with positions in order. */
export function serializeModes(modes) {
    const out = {};
    for (const index of [...modes.keys()].sort((a, b) => a - b))
        out[index] = modes.get(index);
    return out;
}

/** The mode of the workspace at `index`. */
export function modeAt(modes, index, defaultMode) {
    return modes.get(index) ?? defaultMode;
}

/**
 * Splits stored choices into the ones for workspaces that exist now and the
 * ones still waiting for their workspace (GNOME starts with few of them).
 *
 * @param {Map<number, string>} modes
 * @param {number} count workspaces that exist
 * @returns {{live: Map<number, string>, pending: Map<number, string>}}
 */
export function splitByCount(modes, count) {
    const live = new Map();
    const pending = new Map();
    for (const [i, mode] of modes)
        (i < count ? live : pending).set(i, mode);
    return {live, pending};
}

/** True when two maps hold the same choices. */
export function sameModes(a, b) {
    if (a.size !== b.size)
        return false;
    for (const [i, mode] of a) {
        if (b.get(i) !== mode)
            return false;
    }
    return true;
}
