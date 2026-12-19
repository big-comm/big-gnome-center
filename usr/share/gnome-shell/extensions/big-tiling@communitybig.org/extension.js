// SPDX-License-Identifier: GPL-3.0-or-later
//
// Big Tiling: on-demand keyboard tiling for Big GNOME.
// Super+T tiles the current workspace (and releases it again). On a tiled
// workspace, Super+arrows move the focus, Super+Shift+arrows swap windows and
// Super+Alt+arrows resize; Super+= / Super+- make the focused window wider
// or narrower, with Shift taller or shorter. Elsewhere the arrow keys keep
// GNOME's behavior and +/- resize the focused window around its center.
// Super+W closes the focused window anywhere, and the app shortcuts chosen
// in the Center open apps. Dragging a window shows where it lands: its place
// in the layout, or a half, a quarter or the whole screen on a free
// workspace.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {TilingManager, isTileable} from './tiler.js';
import {FocusBorder} from './focusBorder.js';
import {Animator} from './animator.js';
import {AppShortcuts} from './appShortcuts.js';
import {SizeKeeper} from './sizeKeeper.js';
import {DragSnap} from './dragSnap.js';
import {accelKey} from './shortcutRules.js';
import {isMaximized, sameRect, clampInto} from './util.js';

const DIRS = ['left', 'right', 'up', 'down'];
// [setting, axis, sign]
const GROW = [
    ['grow-width', 'width', 1],
    ['shrink-width', 'width', -1],
    ['grow-height', 'height', 1],
    ['shrink-height', 'height', -1],
];
const MEDIA_KEYS = 'org.gnome.settings-daemon.plugins.media-keys';
const STATIC_MEDIA_KEY = 'rotate-video-lock-static';
// gsd-media-keys may still be starting at login: retry its restart.
const MEDIA_KEYS_RETRY_MS = 1500;
const MEDIA_KEYS_TRIES = 3;

// GNOME shortcuts that use the same keys. They are released while the
// extension is on and given back when it is turned off.
const CONFLICTS = [
    ['org.gnome.mutter.keybindings', ['toggle-tiled-left', 'toggle-tiled-right']],
    ['org.gnome.desktop.wm.keybindings', [
        'close', 'maximize', 'unmaximize',
        'move-to-monitor-left', 'move-to-monitor-right', 'move-to-monitor-up', 'move-to-monitor-down',
        'switch-to-workspace-left', 'switch-to-workspace-right',
    ]],
    ['org.gnome.shell.keybindings', ['shift-overview-up', 'shift-overview-down']],
    // Super+O locks the screen rotation in GNOME.
    [MEDIA_KEYS, [STATIC_MEDIA_KEY]],
];
// GNOME's own snapping would show a second preview under ours; it is turned
// off while dragging into place is on, and given back afterwards.
const EDGE_TILING = 'org.gnome.mutter|edge-tiling';

// A schema that is not installed would abort GNOME Shell; null instead.
function settingsFor(schemaId) {
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true);
    return schema ? new Gio.Settings({settings_schema: schema}) : null;
}

const META_DIR = {
    left: Meta.DisplayDirection.LEFT,
    right: Meta.DisplayDirection.RIGHT,
    up: Meta.DisplayDirection.UP,
    down: Meta.DisplayDirection.DOWN,
};

export default class BigTilingExtension extends Extension {
    enable() {
        this.initTranslations();
        this._settings = this.getSettings();
        this._animator = new Animator(this._settings);
        this._animator.enable();
        this._keeper = new SizeKeeper(this._settings, {accepts: isTileable});
        this._keeper.enable();
        this._manager = new TilingManager(this._settings, this._animator, {
            keeper: this._keeper,
            onLayout: () => this._border?.hold(),
            onBlocked: w => this._osd('dialog-information-symbolic', w
                ? this.gettext('%s cannot get any smaller').replace('%s', w.get_title() || w.get_wm_class() || '')
                : this.gettext('No room to resize in this direction')),
        });
        this._border = new FocusBorder(this._settings, w => this._manager.isWindowTiled(w));
        this._manager.enable();
        this._border.enable();
        this._drag = new DragSnap(this._settings, this._manager, this._keeper, this._animator);
        this._drag.enable();
        // Windows placed by Super+Left/Right: their frame before, to go back.
        this._beforeHalf = new WeakMap();
        this._releaseConflicts();
        this._syncEdgeTiling();
        this._settings.connectObject('changed::drag-snap', () => this._syncEdgeTiling(), this);
        // A key changed in the Center may clash with other GNOME keys.
        for (const name of this._bindingNames())
            this._settings.connectObject(`changed::${name}`, () => this._resyncConflicts(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._manager.monitorsChanged(), this);
        this._addBindings();
        this._apps = new AppShortcuts(this._settings, id => this._osd('dialog-warning-symbolic',
            this.gettext('%s is not installed').replace('%s', id.replace(/\.desktop$/, ''))));
        this._apps.enable();
    }

    // The extension also runs on the lock screen ("unlock-dialog" in
    // metadata.json): turning it off there would give GNOME's keys back and
    // restart gnome-settings-daemon's media keys on every lock and unlock,
    // and the tiled layouts would be lost. Its keys work in NORMAL mode only,
    // so nothing of it acts while the screen is locked.
    disable() {
        if (this._mediaKeysRetry)
            GLib.source_remove(this._mediaKeysRetry);
        this._mediaKeysRetry = 0;
        this._apps?.disable();
        this._apps = null;
        this._settings?.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._beforeHalf = null;
        this._removeBindings();
        this._restoreConflicts();
        this._drag?.disable();
        this._border?.disable();
        this._manager?.disable();
        this._keeper?.disable();
        this._animator?.disable();
        this._drag = null;
        this._border = null;
        this._manager = null;
        this._keeper = null;
        this._animator = null;
        this._settings = null;
    }

    // ---- shortcuts ------------------------------------------------------

    _bindingNames() {
        return ['toggle-tiling', 'toggle-center', 'close-window', ...GROW.map(([name]) => name),
            ...DIRS.flatMap(d => [`focus-${d}`, `swap-${d}`, `resize-${d}`])];
    }

    _addBindings() {
        const add = (name, fn) => Main.wm.addKeybinding(name, this._settings,
            Meta.KeyBindingFlags.NONE, Shell.ActionMode.NORMAL, fn);
        add('toggle-tiling', () => this._toggle());
        add('toggle-center', () => this._toggleCenter());
        add('close-window', () => this._closeWindow());
        for (const d of DIRS) {
            add(`focus-${d}`, () => this._manager.focus(d) || this._fallbackFocus(d));
            add(`swap-${d}`, () => this._manager.swap(d) || this._fallbackSwap(d));
            add(`resize-${d}`, () => this._manager.resize(d) || this._fallbackResize(d));
        }
        for (const [name, axis, sign] of GROW)
            add(name, () => this._manager.grow(axis, sign) || this._fallbackGrow(axis, sign));
    }

    _removeBindings() {
        for (const name of this._bindingNames())
            Main.wm.removeKeybinding(name);
    }

    _ourAccels() {
        const set = new Set();
        for (const name of this._bindingNames()) {
            for (const a of this._settings.get_strv(name))
                set.add(accelKey(a));
        }
        return set;
    }

    // A shortcut changed in the Center: give back, take again, and restart
    // the media keys only if the static key they hold changed.
    _resyncConflicts() {
        const before = this._staticMediaKeys();
        this._restoreConflicts(false);
        this._releaseConflicts(false);
        this._syncEdgeTiling();
        if (this._staticMediaKeys() !== before)
            this._restartMediaKeys(() => this._bindCenter());
    }

    _staticMediaKeys() {
        const settings = settingsFor(MEDIA_KEYS);
        return settings?.settings_schema.has_key(STATIC_MEDIA_KEY)
            ? settings.get_strv(STATIC_MEDIA_KEY).join('\n') : '';
    }

    _bindCenter() {
        Main.wm.removeKeybinding('toggle-center');
        Main.wm.addKeybinding('toggle-center', this._settings, Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL, () => this._toggleCenter());
    }

    _releaseConflicts(restart = true) {
        // Keys already released by a session that ended without disable()
        // stay released; only new ones are taken now.
        const saved = this._savedConflicts();
        const ours = this._ourAccels();
        let staticMediaKey = false;
        for (const [schema, keys] of CONFLICTS) {
            const settings = settingsFor(schema);
            for (const key of keys) {
                if (!settings?.settings_schema.has_key(key))
                    continue;
                const current = settings.get_strv(key);
                const taken = current.filter(a => ours.has(accelKey(a)));
                if (!taken.length)
                    continue;
                const id = `${schema}|${key}`;
                const before = Array.isArray(saved[id]) ? saved[id] : [];
                saved[id] = [...new Set([...before, ...taken])];
                // Recorded before the key is taken, so it can always come back.
                this._settings.set_string('saved-conflicts', JSON.stringify(saved));
                settings.set_strv(key, current.filter(a => !ours.has(accelKey(a))));
                if (schema === MEDIA_KEYS && key.endsWith('-static'))
                    staticMediaKey = true;
            }
        }
        // gsd-media-keys reads "-static" keys only when it starts, so it
        // keeps the key grabbed until restarted. Restart it once, then take
        // the key.
        if (staticMediaKey && restart)
            this._restartMediaKeys(() => this._bindCenter());
    }

    _savedConflicts() {
        try {
            const saved = JSON.parse(this._settings.get_string('saved-conflicts') || '{}');
            return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
        } catch {
            return {};
        }
    }

    _restoreConflicts(restart = true) {
        let staticMediaKey = false;
        // Only keys this extension takes are given back: the stored text is
        // not trusted to name a schema or a key that exists.
        const known = new Set([EDGE_TILING,
            ...CONFLICTS.flatMap(([schema, keys]) => keys.map(key => `${schema}|${key}`))]);
        for (const [id, taken] of Object.entries(this._savedConflicts())) {
            if (!known.has(id))
                continue;
            const [schema, key] = id.split('|');
            const settings = settingsFor(schema);
            if (!settings?.settings_schema.has_key(key))
                continue;
            if (id === EDGE_TILING) {
                if (typeof taken === 'boolean')
                    settings.set_boolean(key, taken);
                continue;
            }
            if (!Array.isArray(taken))
                continue;
            const current = settings.get_strv(key);
            settings.set_strv(key, [...current,
                ...taken.filter(a => typeof a === 'string' && !current.includes(a))]);
            if (schema === MEDIA_KEYS && key.endsWith('-static'))
                staticMediaKey = true;
        }
        this._settings.set_string('saved-conflicts', '');
        if (staticMediaKey && restart)
            this._restartMediaKeys(null);
    }

    // Takes GNOME's edge snapping while dragging into place is on. The
    // login can switch it back on (the distro loads its settings then), so
    // it is turned off again every time; the first value is what comes back.
    _syncEdgeTiling() {
        const [schema, key] = EDGE_TILING.split('|');
        const mutter = settingsFor(schema);
        if (!mutter?.settings_schema.has_key(key))
            return;
        const saved = this._savedConflicts();
        const held = EDGE_TILING in saved;
        if (this._settings.get_boolean('drag-snap')) {
            if (!held) {
                saved[EDGE_TILING] = mutter.get_boolean(key);
                this._settings.set_string('saved-conflicts', JSON.stringify(saved));
            }
            if (mutter.get_boolean(key))
                mutter.set_boolean(key, false);
        } else if (held) {
            if (typeof saved[EDGE_TILING] === 'boolean')
                mutter.set_boolean(key, saved[EDGE_TILING]);
            delete saved[EDGE_TILING];
            this._settings.set_string('saved-conflicts', JSON.stringify(saved));
        }
    }

    _restartMediaKeys(done, attempt = 0) {
        if (!this._settings)
            return;
        // A newer restart replaces a pending retry.
        if (this._mediaKeysRetry)
            GLib.source_remove(this._mediaKeysRetry);
        this._mediaKeysRetry = 0;
        // At login gsd-media-keys may still be starting and refuse a
        // restart; try again a few times.
        const retry = () => {
            if (attempt >= MEDIA_KEYS_TRIES || !this._settings)
                return;
            this._mediaKeysRetry = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MEDIA_KEYS_RETRY_MS, () => {
                this._mediaKeysRetry = 0;
                this._restartMediaKeys(done, attempt + 1);
                return GLib.SOURCE_REMOVE;
            });
        };
        try {
            const proc = Gio.Subprocess.new(
                // The service refuses a manual restart (RefuseManualStart in
                // gnome-settings-daemon 50); its target restarts it.
                ['systemctl', '--user', 'restart', 'org.gnome.SettingsDaemon.MediaKeys.target'],
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.wait_check_async(null, (p, res) => {
                try {
                    p.wait_check_finish(res);
                } catch (e) {
                    console.warn(`Big Tiling: media keys restart failed (attempt ${attempt + 1}): ${e.message}`);
                    retry();
                    return;
                }
                if (done && this._settings)
                    done();
            });
        } catch (e) {
            console.warn(`Big Tiling: could not restart media keys: ${e.message}`);
        }
    }

    // ---- actions --------------------------------------------------------

    /** Public entry point for other extensions. */
    toggleTiling() {
        // The extension object outlives disable(); then there is nothing to do.
        if (this._manager)
            this._toggle();
    }

    _toggle() {
        const tiled = this._manager.toggle();
        this._osd(tiled ? 'view-grid-symbolic' : 'window-restore-symbolic',
            tiled ? this.gettext('Windows organized') : this.gettext('Windows released'));
        this._border.update();
    }

    _toggleCenter() {
        const centered = this._manager.toggleCenter();
        if (centered === null) {
            this._osd('dialog-information-symbolic', this.gettext('Organize the workspace first (Super+T)'));
            return;
        }
        this._osd(centered ? 'zoom-fit-best-symbolic' : 'view-dual-symbolic',
            centered ? this.gettext('Window in focus mode') : this.gettext('Window back in the layout'));
        this._border.update();
    }

    _closeWindow() {
        // The desktop icons are a window too; they stay.
        const w = global.display.focus_window;
        if (w && w.can_close() && w.get_window_type() !== Meta.WindowType.DESKTOP)
            w.delete(global.get_current_time());
    }

    _osd(iconName, label) {
        Main.osdWindowManager.showOne(global.display.get_current_monitor(),
            Gio.ThemedIcon.new(iconName), label);
    }

    // Outside a tiled workspace the keys keep GNOME's usual behavior.

    _fallbackFocus(dir) {
        const w = global.display.focus_window;
        if (!w || w.get_window_type() !== Meta.WindowType.NORMAL)
            return;
        if (dir === 'up') {
            if (w.can_maximize())
                w.maximize();
        } else if (dir === 'down') {
            if (isMaximized(w))
                w.unmaximize();
        } else {
            this._halfTile(w, dir);
        }
    }

    _halfTile(w, side) {
        const area = w.get_work_area_current_monitor();
        const half = Math.round(area.width / 2);
        const target = {x: side === 'left' ? area.x : area.x + half, y: area.y,
            width: side === 'left' ? half : area.width - half, height: area.height};
        const r = w.get_frame_rect();
        if (isMaximized(w))
            w.unmaximize();
        const already = sameRect(r, target);
        const before = this._beforeHalf.get(w);
        if (already && before) {
            // The same key again: back to the frame before the first half.
            this._beforeHalf.delete(w);
            this._drag.noteReleased(w);
            w.move_resize_frame(false, before.x, before.y, before.width, before.height);
            return;
        }
        // From one half to the other, the frame to go back to stays the first.
        if (!before)
            this._beforeHalf.set(w, {x: r.x, y: r.y, width: r.width, height: r.height});
        this._drag.noteSnapped(w, target);
        w.move_resize_frame(false, target.x, target.y, target.width, target.height);
    }

    _fallbackSwap(dir) {
        const w = global.display.focus_window;
        if (!w)
            return;
        const target = global.display.get_monitor_neighbor_index(w.get_monitor(), META_DIR[dir]);
        if (target >= 0)
            w.move_to_monitor(target);
    }

    // A free window grows or shrinks around its center, inside the screen.
    _fallbackGrow(axis, sign) {
        const w = global.display.focus_window;
        if (!w || w.get_window_type() !== Meta.WindowType.NORMAL || !w.allows_resize())
            return;
        const a = w.get_work_area_current_monitor();
        const maximized = isMaximized(w);
        if (maximized && sign > 0)
            return;
        const r = maximized ? {x: a.x, y: a.y, width: a.width, height: a.height} : w.get_frame_rect();
        if (maximized)
            w.unmaximize();
        const step = this._settings.get_double('resize-step') * sign;
        const width = axis === 'width'
            ? Math.max(1, Math.min(a.width, Math.round(r.width + a.width * step))) : r.width;
        const height = axis === 'height'
            ? Math.max(1, Math.min(a.height, Math.round(r.height + a.height * step))) : r.height;
        const x = clampInto(Math.round(r.x - (width - r.width) / 2), width, a.x, a.width);
        const y = clampInto(Math.round(r.y - (height - r.height) / 2), height, a.y, a.height);
        w.move_resize_frame(true, x, y, width, height);
    }

    _fallbackResize(dir) {
        if (dir !== 'left' && dir !== 'right')
            return;
        const active = global.workspace_manager.get_active_workspace();
        const next = active.get_neighbor(dir === 'left' ? Meta.MotionDirection.LEFT : Meta.MotionDirection.RIGHT);
        if (next && next !== active)
            next.activate(global.get_current_time());
    }
}
