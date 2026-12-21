// SPDX-License-Identifier: GPL-3.0-or-later
//
// The glowing ring around the focused tiled window. It is drawn by a GLSL
// effect (glowEffect.js) whose inside is transparent, so it sits just above
// the window without covering it.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {borderColor, unwatchAccent, watchAccent} from './accent.js';
import {GlowEffect} from './glowEffect.js';
import {parseColor} from './util.js';

const RADIUS = 12;
const FADE_TIME = 160;
// After a layout change the ring comes back once the windows got there.
const HOLD_EXTRA_MS = 40;

export class FocusBorder {
    constructor(settings, isTiled) {
        this._settings = settings;
        this._isTiled = isTiled;
        this._win = null;
        this._holdId = 0;
    }

    enable() {
        // A nearly transparent background makes Clutter paint the actor, so
        // the shader runs; the shader then decides every pixel.
        this._widget = new St.Widget({
            reactive: false,
            visible: false,
            opacity: 0,
            style: 'background-color: rgba(0, 0, 0, 0.004);',
        });
        this._effect = new GlowEffect();
        this._widget.add_effect(this._effect);
        global.window_group.add_child(this._widget);

        this._settings.connectObject('changed', () => this.update(), this);
        watchAccent(() => this.update(), this);
        global.display.connectObject(
            'notify::focus-window', () => this.update(),
            'restacked', () => this._sync(),
            this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this.update(), this);
        Main.overview.connectObject(
            'showing', () => this._hide(),
            'hidden', () => this.update(),
            this);
    }

    disable() {
        this._settings.disconnectObject(this);
        unwatchAccent(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._unwatch();
        if (this._holdId)
            GLib.source_remove(this._holdId);
        this._holdId = 0;
        this._widget.destroy();
        this._widget = null;
        this._effect = null;
    }

    /** Hides the ring while windows animate, then fades it back in. */
    hold() {
        if (!this._widget)
            return;
        this._hide(false);
        if (this._holdId)
            GLib.source_remove(this._holdId);
        this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            this._settings.get_int('animation-time') + HOLD_EXTRA_MS, () => {
                this._holdId = 0;
                this.update();
                return GLib.SOURCE_REMOVE;
            });
    }

    update() {
        if (!this._widget)
            return;
        const w = global.display.focus_window;
        const show = this._settings.get_boolean('border-enabled') && w && !Main.overview.visible &&
            this._isTiled(w);
        if (w !== this._win) {
            this._unwatch();
            this._widget.opacity = 0;
        }
        if (!show) {
            this._hide();
            return;
        }
        if (w !== this._win) {
            this._win = w;
            w.connectObject(
                'position-changed', () => this._sync(),
                'size-changed', () => this._sync(),
                'unmanaged', () => this.update(),
                this);
        }
        this._sync();
    }

    _hide(animate = true) {
        if (!this._widget)
            return;
        this._widget.remove_all_transitions();
        if (!animate) {
            this._widget.opacity = 0;
            this._widget.hide();
            return;
        }
        this._widget.ease({
            opacity: 0,
            duration: FADE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => this._widget?.hide(),
        });
    }

    _unwatch() {
        if (!this._win)
            return;
        try {
            this._win.disconnectObject(this);
        } catch {
            // the window is already gone
        }
        this._win = null;
    }

    _sync() {
        if (!this._widget || !this._win || this._holdId)
            return;
        const actor = this._win.get_compositor_private();
        if (!actor || actor.get_parent() !== global.window_group) {
            this._widget.hide();
            return;
        }
        const border = this._settings.get_int('border-width');
        const glow = this._settings.get_int('glow-radius');
        const pad = border + glow + 2;
        const r = this._win.get_frame_rect();
        const width = r.width + 2 * pad;
        const height = r.height + 2 * pad;
        this._widget.set_position(r.x - pad, r.y - pad);
        this._widget.set_size(width, height);
        this._effect.setParams({
            width, height, pad, radius: RADIUS, border, glow,
            rgb: parseColor(borderColor(this._settings)).map(c => c / 255),
            strength: 1,
        });
        global.window_group.set_child_above_sibling(this._widget, actor);
        if (!this._widget.visible || this._widget.opacity < 255) {
            // Stop a pending fade-out first: its end handler hides the actor.
            this._widget.remove_all_transitions();
            this._widget.show();
            this._widget.ease({
                opacity: 255,
                duration: FADE_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }
}
