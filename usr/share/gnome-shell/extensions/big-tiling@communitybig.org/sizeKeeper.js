// SPDX-License-Identifier: GPL-3.0-or-later
//
// Gives apps back their own window size after they were closed while tiled
// or snapped, or the session ended so (see sizeMemory.js). The tiler and the
// snaps say when a window is laid out; the next window of that app opens at
// the size it had before.

import {SizeMemory} from './sizeMemory.js';
import {isMaximized, looksStretched, sameRect} from './util.js';

// A window closed within this many pixels of its layout's place closed laid out.
const SAME_PLACE = 4;

const appOf = w => w.get_gtk_application_id?.() || w.get_wm_class() || '';

export class SizeKeeper {
    /**
     * @param {Gio.Settings} settings
     * @param {object} options
     * @param {(w: Meta.Window) => boolean} [options.accepts] the windows whose
     *   size is fixed when they open (main windows: not dialogs or splashes)
     */
    constructor(settings, {accepts} = {}) {
        this._settings = settings;
        this._accepts = accepts ?? (() => true);
        this._memory = new SizeMemory(settings.get_string('arranged-sizes'));
        // Meta.Window -> {app, natural, target: rect|null, owners: Set}
        this._windows = new Map();
        // Windows laid out before: their size is no longer their own.
        this._seen = new WeakSet();
        // New windows waiting to be shown: Meta.Window -> "shown" handler id.
        this._waiting = new Map();
        this._enabled = false;
    }

    enable() {
        this._enabled = true;
        global.display.connectObject('window-created', (_d, w) => this._onCreated(w), this);
    }

    disable() {
        this._enabled = false;
        global.display.disconnectObject(this);
        for (const w of this._windows.keys())
            this._disconnect(w);
        this._windows.clear();
        for (const [w, id] of this._waiting) {
            try {
                w.disconnect(id);
            } catch {
                // the window is already gone
            }
        }
        this._waiting.clear();
    }

    isArranged(w) {
        return this._windows.has(w);
    }

    /** Size the window had before it was laid out. */
    naturalOf(w) {
        return this._windows.get(w)?.natural ?? null;
    }

    /**
     * The window is about to be laid out by owner ('tiler' or 'snap'); rect
     * is its frame now. It stays laid out until every owner lets it go.
     */
    arranged(w, rect, owner = 'tiler') {
        const info = this._windows.get(w);
        if (info) {
            info.owners.add(owner);
            return;
        }
        const app = appOf(w);
        const natural = {width: rect.width, height: rect.height};
        this._windows.set(w, {app, natural, target: null, owners: new Set([owner])});
        // Only a size no layout touched is the app's own: not a window laid
        // out before in this session, nor one that opened stretched.
        const own = !this._seen.has(w) &&
            !looksStretched(natural, w.get_work_area_current_monitor());
        this._seen.add(w);
        const known = own && this._memory.natural(app, natural.width, natural.height);
        if (this._memory.mark(app) || known)
            this._save();
        w.connectObject('unmanaging', () => this._onClosing(w), this);
    }

    /** The layout sent the window to rect. */
    placed(w, rect) {
        const info = this._windows.get(w);
        if (info)
            info.target = rect;
    }

    /** The window is back at a size of its own. */
    released(w, owner = 'tiler') {
        const info = this._windows.get(w);
        if (!info)
            return;
        info.owners.delete(owner);
        if (info.owners.size)
            return;
        this._windows.delete(w);
        this._disconnect(w);
        if (!this._appArranged(info.app) && this._memory.unmark(info.app))
            this._save();
    }

    _appArranged(app) {
        for (const info of this._windows.values()) {
            if (info.app === app)
                return true;
        }
        return false;
    }

    _onClosing(w) {
        const info = this._windows.get(w);
        this._windows.delete(w);
        this._disconnect(w);
        if (!info)
            return;
        const f = w.get_frame_rect();
        // Closed at the layout's size: the app saved that size. Closed at a
        // size the user gave it: nothing to fix next time.
        let changed;
        if (info.target && !isMaximized(w) && sameRect(f, info.target, SAME_PLACE))
            changed = this._memory.mark(info.app);
        else
            changed = !this._appArranged(info.app) && this._memory.unmark(info.app);
        if (changed)
            this._save();
    }

    _onCreated(w) {
        const fix = () => {
            // A dialog or a splash screen must not use up the main window's fix.
            if (!this._enabled || !this._accepts(w))
                return;
            const app = appOf(w);
            const f = w.get_frame_rect();
            if (!app || isMaximized(w) || w.is_fullscreen())
                return;
            const area = w.get_work_area_current_monitor();
            const size = this._memory.fix(app, f.width, f.height, area);
            // Another window of the app is still laid out: it will save
            // that size again.
            if (this._appArranged(app))
                this._memory.mark(app);
            this._save();
            if (!size || !w.allows_resize())
                return;
            const x = area.x + Math.round((area.width - size.width) / 2);
            const y = area.y + Math.round((area.height - size.height) / 2);
            w.move_resize_frame(false, x, y, size.width, size.height);
        };
        // The size is known once the window is shown, before it is painted.
        const id = w.connect('shown', () => {
            w.disconnect(id);
            this._waiting.delete(w);
            fix();
        });
        this._waiting.set(w, id);
    }

    _disconnect(w) {
        try {
            w.disconnectObject(this);
        } catch {
            // the window is already gone
        }
    }

    _save() {
        if (!this._enabled)
            return;
        const json = this._memory.serialize();
        if (this._settings.get_string('arranged-sizes') !== json)
            this._settings.set_string('arranged-sizes', json);
    }
}
