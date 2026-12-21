// SPDX-License-Identifier: GPL-3.0-or-later
//
// Keeps the tiled state of each workspace and moves its windows.

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import {computeRects, neighbor, resize, grow, chooseShape, innerArea, useGrid,
    RATIO_MIN, RATIO_MAX} from './layout.js';
import {parseModes, serializeModes, modeAt, splitByCount, sameModes} from './workspaceModes.js';
import {isMaximized, rectOf, sameRect, clampInto, moveKind, STRETCHED} from './util.js';

// Same range as the center-width/center-height settings.
const CENTER_MIN = 0.3;
const CENTER_MAX = 0.95;
// From the focused window, arrows reach a centered one by distance along the
// direction plus this share of the distance across it.
const ACROSS_WEIGHT = 0.5;
// After a move, time for the client to answer before its size is checked;
// then checks every RETRY_MS, at most RETRIES times, until it settles.
const ANSWER_MS = 80;
const RETRY_MS = 200;
const RETRIES = 5;
// A learned minimum size never takes more than this share of the screen.
const MIN_SHARE = STRETCHED;
// After monitors change, time for Mutter to move the windows of a monitor
// that left.
const MONITORS_SETTLE_MS = 300;
// A window sent back to its own frame gets there within this time.
const RETURN_MS = 1000;
// Windows sent back to their own frame: Meta.Window -> {free, at, time}. The
// client takes a new size later, so a workspace tiled again at once (a layout
// switch turns the extension off and on) would record the tile as the
// window's own frame. Kept here because it must outlive disable().
const returning = new WeakMap();
// The layouts set aside by disable() while the screen is locked
// (Meta.Workspace -> state); the next enable() takes them up again.
let parked = new Map();

// The window's own frame: where it is, or where it was being sent back to.
function ownFrame(w) {
    const now = rectOf(w);
    const back = returning.get(w);
    returning.delete(w);
    if (!back)
        return now;
    const recent = GLib.get_monotonic_time() - back.time < RETURN_MS * 1000;
    return recent || sameRect(now, back.at) ? back.free : now;
}

const contains = (r, x, y) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;

export function isTileable(w) {
    if (!w || w.get_window_type() !== Meta.WindowType.NORMAL)
        return false;
    if (w.is_skip_taskbar() || w.get_transient_for() || w.is_attached_dialog())
        return false;
    // Fixed-size windows (a calculator) are tiled too: they keep their size
    // and sit centered in their cell.
    if (w.is_on_all_workspaces())
        return false;
    return true;
}

export class TilingManager {
    constructor(settings, animator, {onLayout, onBlocked, keeper} = {}) {
        this._settings = settings;
        this._animator = animator;
        // Remembers each app's own size (sizeKeeper.js).
        this._keeper = keeper ?? null;
        this._onLayout = onLayout ?? (() => {});
        this._onBlocked = onBlocked ?? (() => {});
        // Meta.Workspace -> {
        //   monitors: Map<monitor index, {order: Meta.Window[], ratio, weights,
        //       grid, centered: Meta.Window|null, center?: {width, height}}>,
        //   saved: Map<Meta.Window, rect>  (each window's frame before tiling)
        // }
        this._states = new Map();
        this._timeouts = new Set();
        this._relayoutId = 0;
        // Minimum sizes learned when a window refused to shrink to its tile.
        this._mins = new WeakMap();
        // The last rectangle each window was sent to.
        this._targets = new WeakMap();
        // Modes chosen for workspaces that do not exist yet (position -> mode).
        this._pending = new Map();
        // Windows waiting for their first frame; _onWindowCreated tiles them.
        this._newWindows = new WeakSet();
        // Their actors, to stop waiting on disable().
        this._firstFrames = new Set();
    }

    enable() {
        global.display.connectObject(
            'window-created', (_d, w) => this._onWindowCreated(w),
            'grab-op-end', (_d, w, op) => this._onGrabEnd(w, op),
            'workareas-changed', () => this._queueRelayout(),
            'notify::focus-window', () => this._rememberFocus(),
            this);
        global.workspace_manager.connectObject(
            'workspace-added', (_wm, index) => this._onWorkspaceAdded(index),
            'workspace-removed', () => this._pruneWorkspaces(),
            this);
        this._settings.connectObject(
            'changed::gap-inner', () => this._queueRelayout(),
            'changed::gap-outer', () => this._queueRelayout(),
            'changed::max-stack', () => this._queueRelayout(),
            'changed::center-width', () => this._resetCenterSizes(),
            'changed::center-height', () => this._resetCenterSizes(),
            'changed::default-mode', () => this._onDefaultModeChanged(),
            this);
        this._restoreModes();
        // A layout kept for a workspace now gone, or no longer tiled, is let go.
        parked = new Map();
    }

    // keepLayout: the Shell turns the extension off and on while locking the
    // screen; the windows stay where they are and the arrangement (order,
    // sizes, centered window) comes back with the next enable().
    disable({keepLayout = false} = {}) {
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        this._settings.disconnectObject(this);
        parked = keepLayout ? this._states : new Map();
        for (const [ws, st] of this._states) {
            this._disconnectWorkspace(ws);
            // Otherwise the windows go back to their own frames, without
            // animation; the stored modes tile them again on enable().
            for (const [w, r] of st.saved) {
                this._disconnectWindow(w);
                if (!keepLayout)
                    this._giveBack(w, r, () => w.move_resize_frame(false, r.x, r.y, r.width, r.height));
            }
        }
        this._states = new Map();
        this._pending.clear();
        for (const actor of this._firstFrames)
            actor.disconnectObject(this);
        this._firstFrames.clear();
        this._lastFocus = null;
        if (this._relayoutId)
            GLib.source_remove(this._relayoutId);
        this._relayoutId = 0;
        for (const id of this._timeouts)
            GLib.source_remove(id);
        this._timeouts.clear();
    }

    isTiled(ws) {
        return this._states.has(ws);
    }

    isWindowTiled(w) {
        const m = this._monitorOf(w);
        return !!m && (m.centered === w || this._active(m).includes(w));
    }

    /**
     * Super+O: lifts the focused window to the center of the screen, above
     * the others, which keep tiled in the remaining space. Again: back.
     * Returns true when centered, false when put back, null if not tiled.
     */
    toggleCenter() {
        const w = global.display.focus_window;
        const m = w && this._monitorOf(w);
        if (!m || !m.order.includes(w))
            return null;
        m.centered = m.centered === w ? null : w;
        this._relayout(w.get_workspace());
        return m.centered === w;
    }

    /** Tiles the active workspace, or releases it. Returns the new state. */
    toggle() {
        const ws = global.workspace_manager.get_active_workspace();
        const tiled = !this._states.has(ws);
        if (tiled)
            this._tile(ws);
        else
            this._release(ws);
        this._saveModes();
        return tiled;
    }

    focus(dir) {
        const c = this._context();
        if (!c)
            return false;
        const j = c.centered ? this._nearestByCenter(c.rects, c.i, dir) : neighbor(c.rects, c.i, dir);
        if (j >= 0)
            c.wins[j].activate(global.get_current_time());
        return true;
    }

    // The centered window covers the middle of the screen, so edges cannot
    // tell what is "to the right"; compare window centers instead.
    _nearestByCenter(rects, index, dir) {
        const center = r => [r.x + r.width / 2, r.y + r.height / 2];
        const [ax, ay] = center(rects[index]);
        let best = -1;
        let bestScore = Infinity;
        rects.forEach((r, j) => {
            if (j === index)
                return;
            const [bx, by] = center(r);
            const along = {left: ax - bx, right: bx - ax, up: ay - by, down: by - ay}[dir];
            const across = dir === 'left' || dir === 'right' ? Math.abs(by - ay) : Math.abs(bx - ax);
            if (along <= 0)
                return;
            const score = along + across * ACROSS_WEIGHT;
            if (score < bestScore) {
                bestScore = score;
                best = j;
            }
        });
        return best;
    }

    swap(dir) {
        const c = this._context();
        if (!c)
            return false;
        if (c.centered)
            return true;
        const j = neighbor(c.rects, c.i, dir);
        if (j < 0)
            return true;
        const other = c.wins[j];
        const a = c.m.order.indexOf(c.w);
        const b = c.m.order.indexOf(other);
        c.m.order[a] = other;
        c.m.order[b] = c.w;
        this._relayout(c.ws);
        return true;
    }

    resize(dir) {
        const c = this._context();
        if (!c)
            return false;
        if (c.centered)
            return true;
        const step = this._settings.get_double('resize-step');
        const a = c.ws.get_work_area_for_monitor(c.mon);
        const maxStack = this._settings.get_int('max-stack');
        const shape = this._inGrid(a, c.m, c.wins) ? this._shapeFor(a, c.wins) : null;
        const res = resize({ratio: c.m.ratio, weights: c.m.weights, grid: c.m.grid,
            landscape: a.width >= a.height, shape}, c.wins.length, c.i, dir, step, maxStack);
        return this._applyChange(c, res, shape);
    }

    /**
     * Super+= / Super+- (width) and Super+Shift+= / Super+Shift+- (height):
     * the focused window grows or shrinks and its neighbors make room. In
     * focus mode the centered window changes size.
     */
    grow(axis, sign) {
        const c = this._context();
        if (!c)
            return false;
        const step = this._settings.get_double('resize-step') * sign;
        if (c.centered) {
            const size = this._centerSize(c.m);
            const next = Math.max(CENTER_MIN, Math.min(CENTER_MAX, size[axis] + step));
            if (Math.abs(next - size[axis]) < 1e-6) {
                this._onBlocked(null);
                return true;
            }
            c.m.center = {...size, [axis]: next};
            this._relayout(c.ws);
            return true;
        }
        const a = c.ws.get_work_area_for_monitor(c.mon);
        const maxStack = this._settings.get_int('max-stack');
        const shape = this._inGrid(a, c.m, c.wins) ? this._shapeFor(a, c.wins) : null;
        const res = grow({ratio: c.m.ratio, weights: c.m.weights, grid: c.m.grid,
            landscape: a.width >= a.height, shape}, c.wins.length, c.i, axis, step, maxStack);
        return this._applyChange(c, res, shape);
    }

    // Applies a new ratio/weights; when a minimum size absorbs it, undoes it
    // and says which window cannot change.
    _applyChange(c, res, shape) {
        if (!res.changed) {
            this._onBlocked(null);
            return true;
        }
        const before = c.rects;
        const saved = {ratio: c.m.ratio, weights: c.m.weights, grid: c.m.grid};
        c.m.ratio = res.ratio;
        c.m.weights = res.weights;
        c.m.grid = res.grid ? {...res.grid, shape} : c.m.grid;
        const after = this._rectsFor(c.ws, c.mon, c.m, c.wins);
        const same = after.every((r, i) => sameRect(r, before[i], 1));
        if (same) {
            // A minimum size absorbed the change: keep nothing hidden and say why.
            Object.assign(c.m, saved);
            const stuck = c.wins.find((w, i) => {
                const min = this._minOf(w);
                return min && (min.width >= before[i].width - 2 || min.height >= before[i].height - 2);
            });
            this._onBlocked(stuck ?? null);
            return true;
        }
        this._relayout(c.ws);
        return true;
    }

    // ---- state ----------------------------------------------------------

    _tile(ws) {
        const kept = parked.get(ws);
        parked.delete(ws);
        const st = {monitors: new Map(), saved: new Map()};
        this._states.set(ws, st);
        // A window brought from another workspace joins the layout too.
        ws.connectObject('window-added', (_ws, w) => this._onWindowAdded(ws, w), this);
        if (kept)
            this._resume(ws, st, kept);
        const wins = global.display.sort_windows_by_stacking(
            ws.list_windows().filter(isTileable)).reverse();
        const focus = global.display.focus_window;
        const fi = wins.indexOf(focus);
        if (fi > 0)
            wins.unshift(...wins.splice(fi, 1));
        for (const w of wins) {
            if (isMaximized(w))
                w.unmaximize();
            this._track(st, w, null);
        }
        this._relayout(ws);
    }

    // Takes up a layout set aside by disable({keepLayout}), without the
    // windows that left it meanwhile; the new ones join it after.
    _resume(ws, st, kept) {
        for (const [mon, m] of kept.monitors) {
            const order = m.order.filter(w => w.get_workspace() === ws &&
                w.get_monitor() === mon && isTileable(w));
            if (!order.length)
                continue;
            // When a window left, the sizes no longer match the windows.
            st.monitors.set(mon, order.length === m.order.length ? m : {
                ...this._newMonitor(),
                order,
                centered: order.includes(m.centered) ? m.centered : null,
            });
            for (const w of order) {
                st.saved.set(w, kept.saved.get(w) ?? ownFrame(w));
                this._watch(st, w);
            }
        }
    }

    _release(ws) {
        const st = this._states.get(ws);
        this._states.delete(ws);
        if (!st)
            return;
        this._disconnectWorkspace(ws);
        for (const [w, r] of st.saved) {
            this._disconnectWindow(w);
            this._giveBack(w, r, () => this._place(w, r));
        }
        this._onLayout();
    }

    // The window leaves the layout: move() sends it to its own frame r. A
    // maximized or fullscreen window stays so.
    _giveBack(w, r, move) {
        returning.set(w, {free: r, at: rectOf(w), time: GLib.get_monotonic_time()});
        if (!isMaximized(w) && !w.is_fullscreen())
            move();
        this._keeper?.released(w);
    }

    _newMonitor() {
        return {order: [], ratio: this._settings.get_double('master-ratio'), weights: [], grid: {}, centered: null};
    }

    _track(st, w, after) {
        const mon = w.get_monitor();
        let m = st.monitors.get(mon);
        if (!m) {
            m = this._newMonitor();
            st.monitors.set(mon, m);
        }
        if (m.order.includes(w))
            return;
        const at = after ? m.order.indexOf(after) : -1;
        if (at >= 0)
            m.order.splice(at + 1, 0, w);
        else
            m.order.push(w);
        if (!st.saved.has(w))
            st.saved.set(w, ownFrame(w));
        this._watch(st, w);
    }

    _watch(st, w) {
        this._keeper?.arranged(w, st.saved.get(w));
        // Mutter clears a closing window's workspace and says so
        // (workspace-changed) before "unmanaged": let go of it at "unmanaging".
        w.connectObject(
            'unmanaging', () => this._untrack(w),
            'unmanaged', () => this._untrack(w),
            'workspace-changed', () => this._onWorkspaceChanged(w),
            'notify::minimized', () => this._queueRelayout(),
            'notify::maximized-horizontally', () => this._queueRelayout(),
            'notify::maximized-vertically', () => this._queueRelayout(),
            'notify::fullscreen', () => this._queueRelayout(),
            this);
    }

    _untrack(w) {
        for (const st of this._states.values()) {
            for (const m of st.monitors.values()) {
                const i = m.order.indexOf(w);
                if (i >= 0)
                    m.order.splice(i, 1);
                if (m.centered === w)
                    m.centered = null;
            }
            st.saved.delete(w);
        }
        if (this._lastFocus === w)
            this._lastFocus = null;
        this._disconnectWindow(w);
        this._queueRelayout();
    }

    _disconnectWorkspace(ws) {
        try {
            ws.disconnectObject(this);
        } catch {
            // the workspace is already gone
        }
    }

    _isTracked(w) {
        for (const st of this._states.values()) {
            if (st.saved.has(w))
                return true;
        }
        return false;
    }

    _onWindowAdded(ws, w) {
        // Mutter adds a new window to its workspace before "window-created",
        // and a tiled window that changes workspace is moved by
        // _onWorkspaceChanged; look again once both have run.
        this._later(0, () => {
            if (this._newWindows.has(w) || this._isTracked(w) || !isTileable(w))
                return;
            const st = this._states.get(ws);
            if (!st || w.get_workspace() !== ws)
                return;
            if (isMaximized(w))
                w.unmaximize();
            const anchor = this._lastFocus?.get_workspace() === ws ? this._lastFocus : null;
            this._track(st, w, anchor);
            this._queueRelayout();
        });
    }

    _disconnectWindow(w) {
        try {
            w.disconnectObject(this);
        } catch {
            // the window is already gone
        }
    }

    // A window moved to another workspace keeps the size it had before
    // tiling: a tiled workspace releases it to that size later, a free one
    // gives it back now.
    _onWorkspaceChanged(w) {
        let saved = null;
        for (const st of this._states.values())
            saved = st.saved.get(w) ?? saved;
        this._untrack(w);
        const ws = w.get_workspace();
        // No workspace means Mutter is letting go of the window: any move now
        // aborts the shell (in meta_window_get_workspaces).
        if (!ws && !w.is_on_all_workspaces())
            return;
        const st = ws && this._states.get(ws);
        if (st && isTileable(w)) {
            if (saved)
                st.saved.set(w, saved);
            this._track(st, w, null);
        } else if (w.is_on_all_workspaces()) {
            // Dragged to a monitor outside the workspaces (Mutter's
            // workspaces-only-on-primary): the user is still holding it,
            // so it keeps its size.
            this._keeper?.released(w);
        } else if (saved) {
            this._giveBack(w, saved, () =>
                w.move_resize_frame(false, saved.x, saved.y, saved.width, saved.height));
        }
        this._queueRelayout();
    }

    /**
     * Monitors were added, removed or renumbered: each window joins the
     * layout of the monitor it is on now, in its old order.
     */
    monitorsChanged() {
        this._later(MONITORS_SETTLE_MS, () => {
            const count = global.display.get_n_monitors();
            for (const st of this._states.values()) {
                const old = st.monitors;
                st.monitors = new Map();
                for (const [mon, m] of [...old].sort((a, b) => a[0] - b[0])) {
                    for (const w of m.order) {
                        const now = w.get_monitor();
                        if (now < 0 || now >= count)
                            continue;
                        let dest = st.monitors.get(now);
                        if (!dest) {
                            dest = this._newMonitor();
                            if (old.has(now) && now === mon)
                                dest.ratio = m.ratio;
                            st.monitors.set(now, dest);
                        }
                        dest.order.push(w);
                        if (m.centered === w && now === mon)
                            dest.centered = w;
                    }
                }
            }
            this._queueRelayout();
        });
    }

    _onWindowCreated(w) {
        this._newWindows.add(w);
        const add = () => {
            this._newWindows.delete(w);
            if (!isTileable(w))
                return;
            const ws = w.get_workspace();
            const st = ws && this._states.get(ws);
            if (!st)
                return;
            // Apps that remember a maximized state would cover the layout.
            if (isMaximized(w))
                w.unmaximize();
            // GNOME may refuse focus to a new window; then use the last
            // tiled window that had it.
            const focus = global.display.focus_window;
            const anchor = focus && focus !== w && this.isWindowTiled(focus) ? focus : this._lastFocus;
            this._track(st, w, anchor && anchor !== w ? anchor : null);
            this._queueRelayout();
        };
        const actor = w.get_compositor_private();
        if (actor) {
            const stop = () => {
                this._firstFrames.delete(actor);
                actor.disconnectObject(this);
            };
            this._firstFrames.add(actor);
            actor.connectObject(
                'first-frame', () => {
                    stop();
                    add();
                },
                // A window closed before it was drawn.
                'destroy', stop,
                this);
        } else {
            this._later(0, add);
        }
    }

    _rememberFocus() {
        const w = global.display.focus_window;
        if (w && this.isWindowTiled(w))
            this._lastFocus = w;
    }

    _onGrabEnd(w, op) {
        const src = w && this._trackedMonitor(w);
        if (!src)
            return;
        const move = moveKind(op, Meta.GrabOp);
        if (move) {
            // A keyboard move has no pointer to drop at: the window goes back.
            if (move === 'mouse') {
                const [px, py] = global.get_pointer();
                const target = this.dropTarget(w, px, py);
                if (target)
                    this._applyDrop(target);
            }
        } else {
            // A mouse resize of the main window or of the stack sets the split.
            const m = src.m;
            const wins = this._active(m);
            const i = wins.indexOf(w);
            const area = w.get_workspace().get_work_area_for_monitor(src.mon);
            const gapIn = this._settings.get_int('gap-inner');
            const gapOut = this._settings.get_int('gap-outer');
            const usable = area.width - 2 * gapOut - gapIn;
            if (wins.length > 1 && i >= 0 && usable > 0) {
                const width = w.get_frame_rect().width;
                const ratio = i === 0 ? width / usable : 1 - width / usable;
                m.ratio = Math.max(RATIO_MIN, Math.min(RATIO_MAX, ratio));
            }
        }
        this._relayout(src.ws);
    }

    // The workspace and monitor layout a window belongs to. While it is
    // dragged, get_monitor() already says where the pointer is.
    _trackedMonitor(w) {
        const ws = w.get_workspace();
        const st = ws && this._states.get(ws);
        if (!st)
            return null;
        for (const [mon, m] of st.monitors) {
            if (m.order.includes(w))
                return {ws, st, mon, m};
        }
        return null;
    }

    /**
     * Where a dragged tiled window lands if dropped at (px, py):
     * swap: on another window (any monitor of the workspace), both trade places;
     * join: on another monitor, away from its windows, it joins that layout;
     * stay: anywhere else it goes back to its place.
     * Returns {kind, rect, ...} or null when the window is not tiled.
     */
    dropTarget(w, px, py) {
        const src = this._trackedMonitor(w);
        if (!src)
            return null;
        const {ws, st} = src;
        if (src.m.centered === w)
            return {kind: 'stay', w, ws, rect: this._centerRect(ws, src.mon, src.m)};
        const mon = global.display.get_current_monitor();
        const m = st.monitors.get(mon);
        if (m) {
            const wins = this._active(m);
            const rects = this._rectsFor(ws, mon, m, wins);
            const j = wins.findIndex((o, i) => o !== w && contains(rects[i], px, py));
            if (j >= 0)
                return {kind: 'swap', w, ws, other: wins[j], rect: rects[j]};
        }
        if (mon !== src.mon) {
            const dest = m ?? this._newMonitor();
            const wins = [...this._active(dest).filter(o => o !== w), w];
            const rects = this._rectsFor(ws, mon, dest, wins);
            return {kind: 'join', w, ws, mon, rect: rects[rects.length - 1]};
        }
        const wins = this._active(src.m);
        const i = wins.indexOf(w);
        return i < 0 ? null : {kind: 'stay', w, ws, rect: this._rectsFor(ws, src.mon, src.m, wins)[i]};
    }

    _applyDrop(t) {
        const src = this._trackedMonitor(t.w);
        if (!src)
            return;
        if (t.kind === 'swap') {
            const dst = this._trackedMonitor(t.other);
            if (!dst)
                return;
            const a = src.m.order.indexOf(t.w);
            const b = dst.m.order.indexOf(t.other);
            src.m.order[a] = t.other;
            dst.m.order[b] = t.w;
        } else if (t.kind === 'join') {
            src.m.order.splice(src.m.order.indexOf(t.w), 1);
            let m = src.st.monitors.get(t.mon);
            if (!m) {
                m = this._newMonitor();
                src.st.monitors.set(t.mon, m);
            }
            m.order.push(t.w);
        }
    }

    // ---- workspace modes -------------------------------------------------

    _defaultMode() {
        return this._settings.get_string('default-mode');
    }

    _storedModes() {
        try {
            return parseModes(this._settings.get_value('workspace-modes').deep_unpack());
        } catch {
            return new Map();
        }
    }

    _restoreModes() {
        const wm = global.workspace_manager;
        const count = wm.get_n_workspaces();
        const {live, pending} = splitByCount(this._storedModes(), count);
        this._pending = pending;
        const def = this._defaultMode();
        for (let i = 0; i < count; i++) {
            if (modeAt(live, i, def) === 'tiled')
                this._tile(wm.get_workspace_by_index(i));
        }
    }

    // Written only when the user chooses (Super+T, or the default mode in the
    // Center). At logout the apps close, GNOME removes the emptied
    // workspaces one by one, and saving then would erase every choice.
    _saveModes() {
        const wm = global.workspace_manager;
        const count = wm.get_n_workspaces();
        if (!count)
            return;
        const def = this._defaultMode();
        const modes = new Map(this._pending);
        for (let i = 0; i < count; i++) {
            const mode = this._states.has(wm.get_workspace_by_index(i)) ? 'tiled' : 'free';
            if (mode !== def)
                modes.set(i, mode);
        }
        if (!sameModes(modes, this._storedModes()))
            this._settings.set_value('workspace-modes', new GLib.Variant('a{is}', serializeModes(modes)));
    }

    _onWorkspaceAdded(index) {
        const ws = global.workspace_manager.get_workspace_by_index(index);
        if (!ws || this._states.has(ws))
            return;
        const mode = modeAt(this._pending, index, this._defaultMode());
        this._pending.delete(index);
        if (mode === 'tiled')
            this._tile(ws);
    }

    // A new default applies to every workspace and forgets the choices.
    _onDefaultModeChanged() {
        const tiled = this._defaultMode() === 'tiled';
        this._pending.clear();
        const wm = global.workspace_manager;
        for (let i = 0; i < wm.get_n_workspaces(); i++) {
            const ws = wm.get_workspace_by_index(i);
            if (tiled && !this._states.has(ws))
                this._tile(ws);
            else if (!tiled && this._states.has(ws))
                this._release(ws);
        }
        this._saveModes();
    }

    _pruneWorkspaces() {
        const alive = new Set();
        const wm = global.workspace_manager;
        for (let i = 0; i < wm.get_n_workspaces(); i++)
            alive.add(wm.get_workspace_by_index(i));
        for (const ws of [...this._states.keys()]) {
            if (!alive.has(ws)) {
                this._disconnectWorkspace(ws);
                this._states.delete(ws);
            }
        }
    }

    // ---- layout ---------------------------------------------------------

    _monitorOf(w) {
        const ws = w.get_workspace();
        const st = ws && this._states.get(ws);
        return st ? st.monitors.get(w.get_monitor()) ?? null : null;
    }

    _active(m) {
        return m.order.filter(w => w !== m.centered && !w.minimized && !isMaximized(w) &&
            !w.is_fullscreen());
    }

    // Size of the centered window as fractions of the screen: the settings,
    // unless changed with Super+= / Super+- during this session.
    // A new size in the Center replaces the ones set with the keys.
    _resetCenterSizes() {
        for (const st of this._states.values()) {
            for (const m of st.monitors.values())
                delete m.center;
        }
        this._queueRelayout();
    }

    _centerSize(m) {
        return m?.center ?? {
            width: this._settings.get_double('center-width'),
            height: this._settings.get_double('center-height'),
        };
    }

    _centerRect(ws, mon, m) {
        const a = ws.get_work_area_for_monitor(mon);
        const size = this._centerSize(m);
        const width = Math.round(a.width * size.width);
        const height = Math.round(a.height * size.height);
        return {
            x: a.x + Math.round((a.width - width) / 2),
            y: a.y + Math.round((a.height - height) / 2),
            width,
            height,
        };
    }

    _context() {
        const w = global.display.focus_window;
        if (!w)
            return null;
        const ws = w.get_workspace();
        const st = ws && this._states.get(ws);
        if (!st)
            return null;
        const mon = w.get_monitor();
        const m = st.monitors.get(mon);
        if (!m)
            return null;
        const wins = this._active(m);
        const rects = this._rectsFor(ws, mon, m, wins);
        if (m.centered === w) {
            // From the centered window, arrows reach the tiled ones.
            return {w, ws, mon, m, wins: [...wins, w], rects: [...rects, this._centerRect(ws, mon, m)],
                i: wins.length, centered: true};
        }
        const i = wins.indexOf(w);
        return i < 0 ? null : {w, ws, mon, m, wins, rects, i, centered: false};
    }

    _minOf(w) {
        if (!w.allows_resize()) {
            const f = w.get_frame_rect();
            return {width: f.width, height: f.height};
        }
        return this._mins.get(w) ?? null;
    }

    // Same choice as computeRects(): the grid or the main window and column.
    _inGrid(a, m, wins) {
        const inner = innerArea({x: a.x, y: a.y, width: a.width, height: a.height},
            this._settings.get_int('gap-outer'));
        return useGrid(wins.length, inner, this._settings.get_int('gap-inner'), {
            maxStack: this._settings.get_int('max-stack'),
            ratio: m.ratio,
            weights: m.weights,
            mins: wins.map(w => this._minOf(w)),
        });
    }

    _shapeFor(a, wins) {
        const inner = innerArea({x: a.x, y: a.y, width: a.width, height: a.height},
            this._settings.get_int('gap-outer'));
        return chooseShape(wins.length, inner, this._settings.get_int('gap-inner'),
            wins.map(w => this._minOf(w)));
    }

    _rectsFor(ws, mon, m, wins) {
        const a = ws.get_work_area_for_monitor(mon);
        return computeRects(wins.length, {x: a.x, y: a.y, width: a.width, height: a.height}, {
            mins: wins.map(w => this._minOf(w)),
            ratio: m.ratio,
            weights: m.weights,
            gapIn: this._settings.get_int('gap-inner'),
            gapOut: this._settings.get_int('gap-outer'),
            maxStack: this._settings.get_int('max-stack'),
            grid: m.grid,
        });
    }

    _queueRelayout() {
        if (this._relayoutId)
            return;
        this._relayoutId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._relayoutId = 0;
            for (const ws of this._states.keys())
                this._relayout(ws);
            return GLib.SOURCE_REMOVE;
        });
    }

    _relayout(ws) {
        const st = this._states.get(ws);
        if (!st)
            return;
        // A monitor that left keeps its layout until monitorsChanged() runs.
        const count = global.display.get_n_monitors?.() ?? Infinity;
        for (const [mon, m] of st.monitors) {
            if (mon >= count)
                continue;
            const wins = this._active(m);
            // The weights are kept as they are: a window that leaves the
            // column for a while (focus mode, minimized) finds them again.
            const rects = this._rectsFor(ws, mon, m, wins);
            wins.forEach((w, i) => this._place(w, rects[i]));
            const c = m.centered;
            if (c && m.order.includes(c) && !c.minimized && !c.is_fullscreen()) {
                if (isMaximized(c))
                    c.unmaximize();
                this._place(c, this._centerRect(ws, mon, m));
                c.raise();
            }
        }
        this._onLayout();
    }

    _place(w, r) {
        if (!w.allows_resize() && !isMaximized(w)) {
            // Keep the size; center the window in its cell.
            const f = w.get_frame_rect();
            r = {
                x: r.x + Math.max(0, Math.round((r.width - f.width) / 2)),
                y: r.y + Math.max(0, Math.round((r.height - f.height) / 2)),
                width: f.width,
                height: f.height,
            };
        }
        this._animator.moveResize(w, r);
        this._targets.set(w, r);
        this._keeper?.placed(w, r);
        // Some windows have a minimum size larger than their tile. Once the
        // client has answered, learn it or pull the window back on screen.
        this._later(this._settings.get_int('animation-time') + ANSWER_MS, () => this._checkFit(w, r, 0, null));
    }

    _checkFit(w, r, tries, last) {
        // A newer placement supersedes this check.
        if (this._targets.get(w) !== r || !this.isWindowTiled(w))
            return;
        const f = w.get_frame_rect();
        const now = {width: f.width, height: f.height};
        const settled = last && last.width === now.width && last.height === now.height &&
            !this._animator.isBusy(w);
        if (f.width <= r.width && f.height <= r.height) {
            // A window that will not grow to its cell (a calculator alone on
            // the screen) sits in the middle of it, not against one side.
            const smaller = f.width < r.width - 2 || f.height < r.height - 2;
            if (!smaller)
                return;
            if (!settled) {
                if (tries < RETRIES)
                    this._later(RETRY_MS, () => this._checkFit(w, r, tries + 1, now));
                return;
            }
            const x = r.x + Math.round((r.width - f.width) / 2);
            const y = r.y + Math.round((r.height - f.height) / 2);
            if (x !== f.x || y !== f.y)
                w.move_frame(false, x, y);
            return;
        }
        if (w.allows_resize()) {
            // Only trust a size that stopped changing: a slow client may
            // still be on its way to the requested size.
            if (!settled) {
                if (tries < RETRIES)
                    this._later(RETRY_MS, () => this._checkFit(w, r, tries + 1, now));
                return;
            }
            const a = w.get_workspace().get_work_area_for_monitor(w.get_monitor());
            const prev = this._mins.get(w) ?? {width: 0, height: 0};
            const next = {
                width: f.width > r.width
                    ? Math.min(Math.round(a.width * MIN_SHARE), Math.max(prev.width, f.width)) : prev.width,
                height: f.height > r.height
                    ? Math.min(Math.round(a.height * MIN_SHARE), Math.max(prev.height, f.height)) : prev.height,
            };
            if (next.width !== prev.width || next.height !== prev.height) {
                this._mins.set(w, next);
                this._queueRelayout();
                return;
            }
        }
        this._keepInside(w, r, f);
    }

    _keepInside(w, r, f) {
        const a = w.get_workspace().get_work_area_for_monitor(w.get_monitor());
        const gap = this._settings.get_int('gap-outer');
        const x = f.width > a.width - 2 * gap ? a.x : clampInto(r.x, f.width, a.x + gap, a.width - 2 * gap);
        const y = f.height > a.height - 2 * gap ? a.y : clampInto(r.y, f.height, a.y + gap, a.height - 2 * gap);
        if (x !== f.x || y !== f.y)
            w.move_frame(false, x, y);
    }

    _later(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(id);
    }
}
