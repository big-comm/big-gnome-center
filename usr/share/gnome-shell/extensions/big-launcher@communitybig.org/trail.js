// SPDX-License-Identifier: GPL-3.0-or-later
//
// The cursor trail from Ghostty's cursor_warp shader, for the launcher:
// when the selection or the text cursor moves, a smear joins the old place
// to the new one and shrinks into it. Same numbers as the shader: 360 ms,
// ease-out cubic, tail at 0.24 alpha, fading with exponent 0.75.
//
// It paints on a St.DrawingArea behind the rows, only while a trail is
// alive; at rest nothing is redrawn.

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {parseHex} from './palette.js';
import {DURATION, trailShape} from './trailMath.js';

export class Trail {
    constructor() {
        this.actor = new St.DrawingArea({x_expand: true, y_expand: true, reactive: false});
        this.actor.connect('repaint', area => this._paint(area));
        this._trails = [];
        this._colors = {tail: [168, 132, 255], head: [246, 228, 231]};
        this._timeline = null;
    }

    setColors(tailHex, headHex) {
        this._colors = {tail: parseHex(tailHex) ?? this._colors.tail, head: parseHex(headHex) ?? this._colors.head};
    }

    /** Boxes are {x, y, w, h} in stage coordinates. */
    add(from, to, headAlpha) {
        if (!from || !to || (Math.abs(from.x - to.x) < 2 && Math.abs(from.y - to.y) < 2))
            return;
        const [ox, oy] = this.actor.get_transformed_position();
        const local = r => ({x: r.x - ox, y: r.y - oy, w: r.w, h: r.h});
        this._trails.push({from: local(from), to: local(to), head: headAlpha, t0: GLib.get_monotonic_time()});
        if (!this._timeline) {
            this._timeline = new Clutter.Timeline({actor: this.actor, duration: DURATION});
            this._timeline.connect('new-frame', () => this.actor.queue_repaint());
            this._timeline.connect('completed', () => this._expire());
        }
        this._timeline.rewind();
        this._timeline.start();
    }

    destroy() {
        this._timeline?.stop();
        this._timeline = null;
        this._trails = [];
    }

    _expire() {
        const now = GLib.get_monotonic_time();
        this._trails = this._trails.filter(t => (now - t.t0) / 1000 < DURATION);
        if (this._trails.length)
            this._timeline.start();
        this.actor.queue_repaint();
    }

    _paint(area) {
        const cr = area.get_context();
        const now = GLib.get_monotonic_time();
        const [tr, tg, tb] = this._colors.tail.map(c => c / 255);
        const [hr, hg, hb] = this._colors.head.map(c => c / 255);
        for (const t of this._trails) {
            const {tail, fade, polygon} = trailShape(t.from, t.to, (now - t.t0) / 1000 / DURATION);
            if (fade <= 0.001 || polygon.length < 3)
                continue;
            const path = () => {
                cr.newPath();
                polygon.forEach(([x, y], i) => (i ? cr.lineTo(x, y) : cr.moveTo(x, y)));
                cr.closePath();
            };
            // A soft neon edge, like the shader's blur.
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            for (const [width, alpha] of [[14, 0.05], [8, 0.08], [3, 0.14]]) {
                path();
                cr.setSourceRGBA(tr, tg, tb, alpha * fade);
                cr.setLineWidth(width);
                cr.stroke();
            }
            const grad = new Cairo.LinearGradient(
                tail.x + tail.w / 2, tail.y + tail.h / 2, t.to.x + t.to.w / 2, t.to.y + t.to.h / 2);
            grad.addColorStopRGBA(0, tr, tg, tb, 0.24 * fade);
            grad.addColorStopRGBA(1, hr, hg, hb, t.head * fade);
            path();
            cr.setSource(grad);
            cr.fill();
        }
        cr.$dispose();
    }
}
