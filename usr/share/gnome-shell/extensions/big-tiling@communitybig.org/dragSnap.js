// SPDX-License-Identifier: GPL-3.0-or-later
//
// Dragging a window with the mouse or the touchpad shows where it will land.
// On an organized workspace: on another window, they swap places (also
// across monitors); on another monitor, the window joins the layout there.
// On a free workspace: against a side it takes half of the screen, in a
// corner a quarter, at the top the whole screen; the workspace stays free.
// Dragging a snapped window away gives it back its own size.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {borderColor, unwatchAccent, watchAccent} from './accent.js';
import {freeZone} from './dropZones.js';
import {isTileable} from './tiler.js';
import {isMaximized, rectOf, clampInto, moveKind, rgba} from './util.js';

const SHOW_MS = 120;
const MOVE_MS = 140;
// After a snap, time for the app to take its new size.
const SETTLE_MS = 450;

export class DragSnap {
    constructor(settings, manager, keeper, animator, {shouldSnapFree} = {}) {
        this._settings = settings;
        this._manager = manager;
        this._keeper = keeper;
        this._animator = animator;
        this._shouldSnapFree = shouldSnapFree ?? (() => true);
        this._window = null;
        this._zone = null;
        this._preview = null;
        // Windows snapped here (not maximized): Meta.Window -> rect. Their
        // "unmanaged" handlers belong to _snapOwner, so following a drag
        // (owned by this) never cuts them.
        this._snapped = new Map();
        this._snapOwner = {};
        this._timeouts = new Set();
    }

    enable() {
        global.display.connectObject(
            'grab-op-begin', (_d, w, op) => this._begin(w, op),
            'grab-op-end', (_d, w) => this._end(w),
            this);
        this._settings.connectObject(
            'changed::border-color', () => this._style(),
            'changed::border-follow-accent', () => this._style(),
            this);
        watchAccent(() => this._style(), this);
    }

    disable() {
        global.display.disconnectObject(this);
        this._settings.disconnectObject(this);
        unwatchAccent(this);
        this._stopFollowing();
        this._preview?.destroy();
        this._preview = null;
        for (const id of this._timeouts)
            GLib.source_remove(id);
        this._timeouts.clear();
        for (const w of this._snapped.keys())
            this._forget(w);
        this._snapped.clear();
    }

    _enabled() {
        return this._settings.get_boolean('drag-snap');
    }

    _begin(w, op) {
        if (!this._enabled() || moveKind(op, Meta.GrabOp) !== 'mouse' || !isTileable(w))
            return;
        this._stopFollowing();
        if (this._snapped.has(w) && !this._manager.isTiled(w.get_workspace()))
            this._unsnap(w);
        this._window = w;
        this._zone = null;
        w.connectObject('position-changed', () => this._follow(), this);
        this._follow();
    }

    _end(w) {
        if (!w || w !== this._window)
            return;
        const zone = this._zone;
        this._stopFollowing();
        // The tiler applies drops on organized workspaces itself.
        if (zone && !this._manager.isTiled(w.get_workspace()))
            this._snap(w, zone);
    }

    _stopFollowing() {
        if (this._window) {
            try {
                this._window.disconnectObject(this);
            } catch {
                // the window is already gone
            }
        }
        this._window = null;
        this._zone = null;
        this._hide();
    }

    _follow() {
        const w = this._window;
        if (!w)
            return;
        const [px, py] = global.get_pointer();
        const ws = w.get_workspace();
        let rect = null;
        if (this._manager.isTiled(ws)) {
            rect = this._manager.dropTarget(w, px, py)?.rect ?? null;
            this._zone = null;
        } else if (this._shouldSnapFree()) {
            const mon = global.display.get_current_monitor();
            const g = global.display.get_monitor_geometry(mon);
            const a = ws.get_work_area_for_monitor(mon);
            this._zone = freeZone({x: g.x, y: g.y, width: g.width, height: g.height},
                {x: a.x, y: a.y, width: a.width, height: a.height}, px, py);
            rect = this._zone?.rect ?? null;
        } else {
            this._zone = null;
            rect = null;
        }
        if (rect)
            this._show(w, rect);
        else
            this._hide();
    }

    // ---- free snaps -----------------------------------------------------

    _snap(w, zone) {
        if (zone.zone === 'maximize') {
            // Mutter keeps the size to go back to, and apps save a
            // maximized window as maximized.
            this.noteReleased(w);
            if (w.can_maximize())
                w.maximize();
            return;
        }
        if (isMaximized(w))
            w.unmaximize();
        this.noteSnapped(w, zone.rect);
        this._animator.moveResize(w, zone.rect);
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._timeouts.delete(id);
            if (this._snapped.get(w) === zone.rect)
                this._keepInside(w, zone.rect);
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(id);
    }

    // A window with a minimum size larger than its zone (a calculator in a
    // quarter) stays at the zone's corner but inside the screen.
    _keepInside(w, zone) {
        const f = w.get_frame_rect();
        const a = w.get_work_area_current_monitor();
        if (f.width <= zone.width && f.height <= zone.height)
            return;
        const x = clampInto(f.x, f.width, a.x, a.width);
        const y = clampInto(f.y, f.height, a.y, a.height);
        if (x !== f.x || y !== f.y)
            w.move_frame(false, x, y);
    }

    // The window leaves its snap: its own size again, under the pointer.
    _unsnap(w) {
        const natural = this._keeper.naturalOf(w);
        this._forget(w);
        this._keeper.released(w, 'snap');
        if (!natural || !w.allows_resize())
            return;
        const f = w.get_frame_rect();
        const [px] = global.get_pointer();
        const share = f.width > 0 ? (px - f.x) / f.width : 0.5;
        const x = Math.round(px - natural.width * Math.max(0, Math.min(1, share)));
        w.move_resize_frame(true, x, f.y, natural.width, natural.height);
    }

    _forget(w) {
        if (!this._snapped.delete(w))
            return;
        try {
            w.disconnectObject(this._snapOwner);
        } catch {
            // the window is already gone
        }
    }

    /** The window is snapped to rect (by a drag, or Super+Left/Right). */
    noteSnapped(w, rect) {
        this._keeper.arranged(w, rectOf(w), 'snap');
        this._keeper.placed(w, rect);
        if (!this._snapped.has(w))
            w.connectObject('unmanaged', () => this._forget(w), this._snapOwner);
        this._snapped.set(w, rect);
    }

    noteReleased(w) {
        this._forget(w);
        this._keeper.released(w, 'snap');
    }

    // ---- preview --------------------------------------------------------

    _style() {
        if (!this._preview)
            return;
        const color = borderColor(this._settings);
        this._preview.set_style(
            `background-color: ${rgba(color, 0.16)};` +
            `border: 2px solid ${rgba(color, 0.9)};` +
            'border-radius: 12px;');
    }

    _show(w, rect) {
        if (!this._preview) {
            this._preview = new St.Widget({reactive: false, visible: false});
            global.window_group.add_child(this._preview);
            this._style();
        }
        const p = this._preview;
        const actor = w.get_compositor_private();
        if (actor && actor.get_parent() === global.window_group)
            global.window_group.set_child_below_sibling(p, actor);
        const same = p.visible && p.x === rect.x && p.y === rect.y &&
            p.width === rect.width && p.height === rect.height;
        if (same && !p.get_transition('opacity'))
            return;
        if (!p.visible || p.opacity === 0) {
            p.remove_all_transitions();
            p.set_position(rect.x, rect.y);
            p.set_size(rect.width, rect.height);
            p.opacity = 0;
            p.show();
            p.ease({opacity: 255, duration: SHOW_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            return;
        }
        p.ease({
            x: rect.x, y: rect.y, width: rect.width, height: rect.height, opacity: 255,
            duration: MOVE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _hide() {
        const p = this._preview;
        if (!p || !p.visible)
            return;
        p.ease({
            opacity: 0, duration: SHOW_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                if (p.opacity === 0)
                    p.hide();
            },
        });
    }
}
