// SPDX-License-Identifier: GPL-3.0-or-later
//
// Apps save their window size when they close. A window closed while tiled
// or snapped to half of the screen comes back at that size the next time,
// even on a free workspace: a calculator as a thin full-height column. The
// same happens when the session ends with the windows laid out.
// This remembers each app's own size and gives it back. Pure: no GNOME
// imports, testable with node.

import {STRETCHED} from './util.js';

// Without a size of its own, a stretched side shrinks to this share of the
// screen: about what GNOME gives a new window.
const DEFAULT_WIDTH = 0.6;
const DEFAULT_HEIGHT = 0.7;

// Sizes within this many pixels are the same size.
const SAME = 4;
// Apps remembered, the oldest forgotten first.
const LIMIT = 64;

const valid = s => Array.isArray(s) && s.length === 2 && s.every(n => Number.isInteger(n) && n > 0);

function sizes(source) {
    const out = new Map();
    if (source && typeof source === 'object' && !Array.isArray(source)) {
        for (const [app, size] of Object.entries(source)) {
            if (valid(size))
                out.set(app, size);
        }
    }
    return out;
}

function trim(collection) {
    while (collection.size > LIMIT)
        collection.delete(collection.keys().next().value);
}

export class SizeMemory {
    /** @param {string} json what serialize() wrote; anything else starts empty */
    constructor(json = '') {
        let data = {};
        try {
            data = JSON.parse(json || '{}') ?? {};
        } catch {
            data = {};
        }
        // app id -> [width, height]
        this._natural = sizes(data.natural);
        // Apps whose saved size may be a layout's, not their own.
        this._marked = new Set(Array.isArray(data.marked)
            ? data.marked.filter(a => typeof a === 'string' && a) : []);
    }

    serialize() {
        if (!this._natural.size && !this._marked.size)
            return '';
        return JSON.stringify({
            natural: Object.fromEntries(this._natural),
            marked: [...this._marked],
        });
    }

    /** The size the app chose itself, before any layout touched it. */
    natural(app, width, height) {
        if (!app || !valid([width, height]))
            return false;
        const old = this._natural.get(app);
        if (old && old[0] === width && old[1] === height)
            return false;
        this._natural.delete(app);
        this._natural.set(app, [width, height]);
        trim(this._natural);
        return true;
    }

    /**
     * A window of the app is laid out. Marked from then on, not only when it
     * closes: when the session ends the app saves its size and Big Tiling
     * may not hear of it.
     */
    mark(app) {
        if (!app || this._marked.has(app))
            return false;
        this._marked.add(app);
        trim(this._marked);
        return true;
    }

    /** The app's windows are back at a size of their own. */
    unmark(app) {
        return this._marked.delete(app);
    }

    /**
     * A window of this app opened at width x height inside area. Returns the
     * size it should have, or null to leave it. Each mark fixes one opening.
     */
    fix(app, width, height, area) {
        // The app does not always open at the exact size it saved (it rounds
        // to its own steps), so the mark is what counts.
        if (!this._marked.delete(app))
            return null;
        const nat = this._natural.get(app);
        if (nat) {
            if (Math.abs(nat[0] - width) <= SAME && Math.abs(nat[1] - height) <= SAME)
                return null;
            return {
                width: Math.min(nat[0], area.width),
                height: Math.min(nat[1], area.height),
            };
        }
        // Never seen at its own size: undo only what the layout stretched.
        const wide = width >= area.width * STRETCHED;
        const tall = height >= area.height * STRETCHED;
        if (!wide && !tall)
            return null;
        return {
            width: wide ? Math.round(area.width * DEFAULT_WIDTH) : width,
            height: tall ? Math.round(area.height * DEFAULT_HEIGHT) : height,
        };
    }
}
