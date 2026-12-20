// SPDX-License-Identifier: GPL-3.0-or-later
//
// Window move/resize animation. It follows GNOME Shell's own size-change
// animation (a frozen snapshot of the old frame fades out while the real
// window scales into place), with a tunable duration and curve, and without
// touching Mutter's size-change accounting.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SAFETY_TIME = 600;
const MODE = Clutter.AnimationMode.EASE_OUT_EXPO;

export class Animator {
    constructor(settings) {
        this._settings = settings;
        this._pending = new Map(); // actor -> {window, clone, before, timeoutId, frozen}
    }

    enable() {
        global.window_manager.connectObject('size-changed', (_wm, actor) => this._onSizeChanged(actor), this);
    }

    disable() {
        global.window_manager.disconnectObject(this);
        for (const actor of [...this._pending.keys()])
            this._finish(actor);
    }

    /** True while this window is animating or waiting for its new size. */
    isBusy(w) {
        const actor = w.get_compositor_private();
        if (!actor)
            return false;
        return this._pending.has(actor) || actor.get_transition('translation-x') !== null ||
            actor.get_transition('scale-x') !== null;
    }

    get duration() {
        return this._settings.get_int('animation-time');
    }

    /** Moves and resizes a window, animating from its current frame. */
    moveResize(w, r) {
        const actor = w.get_compositor_private();
        const before = w.get_frame_rect();
        if (before.x === r.x && before.y === r.y && before.width === r.width && before.height === r.height)
            return;
        const animate = this._settings.get_boolean('animate') && this.duration > 0 && actor &&
            actor.visible && !Main.overview.visible &&
            w.get_workspace() === global.workspace_manager.get_active_workspace();
        if (!animate) {
            w.move_resize_frame(false, r.x, r.y, r.width, r.height);
            return;
        }

        this._finish(actor);
        actor.remove_all_transitions();

        if (before.width === r.width && before.height === r.height) {
            // A pure move needs no snapshot: slide the window itself.
            w.move_frame(false, r.x, r.y);
            actor.translation_x = before.x - r.x;
            actor.translation_y = before.y - r.y;
            actor.ease({translation_x: 0, translation_y: 0, duration: this.duration, mode: MODE});
            return;
        }

        const clone = new St.Widget({content: actor.paint_to_content(before)});
        clone.set_offscreen_redirect(Clutter.OffscreenRedirect.ALWAYS);
        clone.set_position(before.x, before.y);
        clone.set_size(before.width, before.height);
        actor.freeze();
        const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAFETY_TIME, () => {
            // The client never committed the new size: give up quietly.
            const info = this._pending.get(actor);
            if (info)
                info.timeoutId = 0;
            this._finish(actor);
            return GLib.SOURCE_REMOVE;
        });
        this._pending.set(actor, {window: w, clone, before: before.copy(), timeoutId, frozen: true});
        // Let go before GNOME closes the window: thawing it, or ending its
        // closing animation, destroys the actor.
        w.connectObject('unmanaging', () => this._finish(actor), this);
        w.move_resize_frame(false, r.x, r.y, r.width, r.height);
    }

    _onSizeChanged(actor) {
        const info = this._pending.get(actor);
        if (!info || info.running)
            return;
        info.running = true;
        if (info.timeoutId) {
            GLib.source_remove(info.timeoutId);
            info.timeoutId = 0;
        }
        const target = actor.meta_window.get_frame_rect();
        const src = info.before;
        const sx = target.width / src.width;
        const sy = target.height / src.height;

        global.window_group.add_child(info.clone);
        global.window_group.set_child_above_sibling(info.clone, actor);
        info.clone.ease({
            x: target.x,
            y: target.y,
            scale_x: sx,
            scale_y: sy,
            opacity: 0,
            duration: this.duration,
            mode: MODE,
        });

        actor.translation_x = src.x - target.x;
        actor.translation_y = src.y - target.y;
        actor.scale_x = 1 / sx;
        actor.scale_y = 1 / sy;
        actor.ease({
            scale_x: 1,
            scale_y: 1,
            translation_x: 0,
            translation_y: 0,
            duration: this.duration,
            mode: MODE,
            onStopped: () => this._finish(actor),
        });
        // When animations are off, ease() finishes at once and _finish()
        // already thawed the actor. Thawing twice aborts the compositor.
        if (this._pending.get(actor) !== info)
            return;
        // Unfreeze now so the window shows its new size while it scales.
        this._thaw(actor, info);
    }

    _thaw(actor, info) {
        if (!info.frozen)
            return;
        info.frozen = false;
        actor.thaw();
    }

    _finish(actor) {
        const info = this._pending.get(actor);
        if (!info)
            return;
        this._pending.delete(actor);
        if (info.timeoutId)
            GLib.source_remove(info.timeoutId);
        info.clone.destroy();
        info.window.disconnectObject(this);
        this._thaw(actor, info);
        actor.remove_all_transitions();
        actor.scale_x = 1;
        actor.scale_y = 1;
        actor.translation_x = 0;
        actor.translation_y = 0;
    }
}
