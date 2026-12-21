// SPDX-License-Identifier: GPL-3.0-or-later
// Big Tiling workspace modes: the pure helpers and TilingManager running on
// a fake GNOME (workspaces, windows, signals and timers).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';

const root = process.env.BGC_TILING_DIRECTORY
    ? pathToFileURL(`${process.env.BGC_TILING_DIRECTORY}/`)
    : new URL('../usr/share/gnome-shell/extensions/big-tiling@communitybig.org/', import.meta.url);
const Modes = await import(new URL('workspaceModes.js', root));
const Layout = await import(new URL('layout.js', root));
const Util = await import(new URL('util.js', root));
const tilerSource = fs.readFileSync(new URL('tiler.js', root), 'utf8')
    .replace(/^import [\s\S]*?;$/gm, '')
    .replaceAll('export ', '');

// ---- fake GNOME -------------------------------------------------------------

class Emitter {
    constructor() {
        this._handlers = [];
    }

    connect(signal, fn) {
        const id = (this._nextId = (this._nextId ?? 0) + 1);
        this._handlers.push({signal, fn, owner: null, id});
        return id;
    }

    disconnect(id) {
        this._handlers = this._handlers.filter(h => h.id !== id);
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this._handlers.push({signal: args[i], fn: args[i + 1], owner});
    }

    disconnectObject(owner) {
        this._handlers = this._handlers.filter(h => h.owner !== owner);
    }

    emit(signal, ...args) {
        for (const h of [...this._handlers]) {
            if (h.signal === signal)
                h.fn(this, ...args);
        }
    }

    handlers(signal) {
        return this._handlers.filter(h => h.signal === signal).length;
    }
}

function fakeGnome() {
    const timers = new Map();
    let nextTimer = 0;
    let time = 0;
    const clock = {us: 0};
    const GLib = {
        PRIORITY_DEFAULT: 0,
        PRIORITY_DEFAULT_IDLE: 200,
        SOURCE_REMOVE: false,
        idle_add: (_p, fn) => (timers.set(++nextTimer, fn), nextTimer),
        timeout_add: (_p, _ms, fn) => (timers.set(++nextTimer, fn), nextTimer),
        source_remove: id => timers.delete(id),
        get_monotonic_time: () => clock.us,
        Variant: class {
            constructor(type, value) {
                this.type = type;
                this.value = JSON.parse(JSON.stringify(value));
            }

            deep_unpack() {
                return JSON.parse(JSON.stringify(this.value));
            }
        },
    };
    const Meta = {
        WindowType: {NORMAL: 0, DIALOG: 3},
        MaximizeFlags: {BOTH: 3},
        // The values of Mutter 50 and 51.
        GrabOp: {MOVING: 1, KEYBOARD_MOVING: 257, MOVING_UNCONSTRAINED: 1025, RESIZING_E: 4097},
    };

    const AREA = {x: 0, y: 32, width: 1920, height: 1048};
    // A second monitor to the right, without a top bar.
    const AREA1 = {x: 1920, y: 0, width: 1280, height: 1024};
    const monitorAt = x => (x >= AREA1.x && monitors.count > 1 ? 1 : 0);
    const pointer = [0, 0];
    const monitors = {count: 2};

    class Workspace extends Emitter {
        constructor(wm) {
            super();
            this._wm = wm;
        }

        index() {
            return this._wm.workspaces.indexOf(this);
        }

        list_windows() {
            return windows.filter(w => w.workspace === this && !w.gone);
        }

        get_work_area_for_monitor(mon) {
            return mon === 1 ? AREA1 : AREA;
        }

        activate() {
            this._wm.active = this;
        }
    }

    class WorkspaceManager extends Emitter {
        constructor() {
            super();
            this.workspaces = [];
            this.active = null;
        }

        get_n_workspaces() {
            return this.workspaces.length;
        }

        get_workspace_by_index(i) {
            return this.workspaces[i] ?? null;
        }

        get_active_workspace() {
            return this.active;
        }

        add() {
            const ws = new Workspace(this);
            this.workspaces.push(ws);
            this.active ??= ws;
            this.emit('workspace-added', this.workspaces.length - 1);
            return ws;
        }

        remove(ws) {
            const index = this.workspaces.indexOf(ws);
            this.workspaces.splice(index, 1);
            if (this.active === ws)
                this.active = this.workspaces[0] ?? null;
            this.emit('workspace-removed', index);
        }
    }

    const windows = [];
    let nextWindow = 0;

    class Window extends Emitter {
        constructor(workspace, {title, rect, type = Meta.WindowType.NORMAL, maxWidth = Infinity} = {}) {
            super();
            // A Wayland client takes a new size later: see answer().
            this.slow = false;
            this.maxWidth = maxWidth;
            this.id = ++nextWindow;
            this.title = title ?? `win${this.id}`;
            this.workspace = workspace;
            this.rect = rect ?? {x: 100 + 40 * this.id, y: 100 + 30 * this.id, width: 800, height: 600};
            this.type = type;
            this.maximized_horizontally = false;
            this.maximized_vertically = false;
            this.minimized = false;
            this.gone = false;
            this.actor = new Emitter();
        }

        get_window_type() { return this.type; }
        is_skip_taskbar() { return false; }
        get_transient_for() { return null; }
        is_attached_dialog() { return false; }
        is_on_all_workspaces() { return false; }
        is_fullscreen() { return false; }
        allows_resize() { return true; }
        get_monitor() { return monitorAt(this.rect.x); }
        get_workspace() { return this.workspace; }
        get_frame_rect() { return {...this.rect}; }
        get_compositor_private() { return this.actor; }
        get_title() { return this.title; }
        get_wm_class() { return this.title; }
        get_work_area_current_monitor() { return AREA; }
        activate() { display.focus_window = this; }
        raise() {}
        // Mutter 50 aborts the shell (g_assert_not_reached in
        // meta_window_get_workspaces) when a window without a workspace moves.
        _placed() {
            if (!this.workspace && !this.is_on_all_workspaces())
                throw new Error(`shell abort: ${this.title} moved without a workspace`);
        }
        move_frame(_u, x, y) {
            this._placed();
            this.rect = {...this.rect, x, y};
        }
        move_resize_frame(_u, x, y, width, height) {
            this._placed();
            const rect = {x, y, width: Math.min(width, this.maxWidth), height};
            if (this.slow)
                this.asked = rect;
            else
                this.rect = rect;
        }
        answer() {
            this.rect = this.asked ?? this.rect;
            this.asked = null;
        }
        unmaximize() {
            this.maximized_horizontally = false;
            this.maximized_vertically = false;
        }

        // Mutter: window-added on the new workspace, then workspace-changed.
        moveTo(ws) {
            const old = this.workspace;
            this.workspace = ws;
            old?.emit('window-removed', this);
            ws.emit('window-added', this);
            this.emit('workspace-changed');
        }

        // meta_window_unmanage: "unmanaging", then the workspace is cleared
        // (window-removed, workspace-changed), then "unmanaged".
        close() {
            this.gone = true;
            this.emit('unmanaging');
            const old = this.workspace;
            this.workspace = null;
            old.emit('window-removed', this);
            this.emit('workspace-changed');
            this.emit('unmanaged');
        }
    }

    const display = Object.assign(new Emitter(), {
        focus_window: null,
        sort_windows_by_stacking: list => [...list],
        get_current_monitor: () => monitorAt(pointer[0]),
        get_n_monitors: () => monitors.count,
    });

    const wm = new WorkspaceManager();
    const global = {
        display,
        workspace_manager: wm,
        get_current_time: () => ++time,
        get_pointer: () => [pointer[0], pointer[1], 0],
    };

    const store = new Map(Object.entries({
        'gap-inner': 10, 'gap-outer': 10, 'max-stack': 3, 'master-ratio': 0.55,
        'center-width': 0.62, 'center-height': 0.82, 'resize-step': 0.05, 'animation-time': 0,
        'default-mode': 'free', 'workspace-modes': new GLib.Variant('a{is}', {}),
    }));
    const settings = Object.assign(new Emitter(), {
        get_int: k => store.get(k),
        get_double: k => store.get(k),
        get_string: k => store.get(k),
        get_value: k => store.get(k),
        set_string(k, v) {
            store.set(k, v);
            this.emit(`changed::${k}`);
        },
        set_value(k, v) {
            store.set(k, v);
            this.writes = (this.writes ?? 0) + 1;
            this.emit(`changed::${k}`);
        },
        modes: () => store.get('workspace-modes').deep_unpack(),
        setModes(obj) {
            store.set('workspace-modes', new GLib.Variant('a{is}', obj));
        },
    });
    // Emitter.emit passes the emitter first, as GObject signals do.
    const settingsEmit = settings.emit.bind(settings);
    settings.emit = signal => settingsEmit(signal, signal.replace('changed::', ''));

    const animator = {
        moveResize: (w, r) => w.move_resize_frame(false, r.x, r.y, r.width, r.height),
        isBusy: () => false,
    };

    const sandbox = {GLib, Meta, global, console,
        ...Layout, ...Modes, ...Util, computeRects: Layout.computeRects};
    vm.createContext(sandbox);
    vm.runInContext(`${tilerSource}\nthis.TilingManager = TilingManager;`, sandbox);

    const env = {
        GLib, wm, display, settings, windows, AREA, AREA1, Meta, monitors, clock,
        manager: null,
        newManager(options = {}) {
            env.manager = new sandbox.TilingManager(settings, animator, options);
            return env.manager;
        },
        // A mouse drag of w that ends with the pointer at (x, y); Mutter has
        // moved the window under the pointer by then.
        drag(w, x, y, op = Meta.GrabOp.MOVING) {
            pointer[0] = x;
            pointer[1] = y;
            const preview = env.manager.dropTarget(w, x, y);
            w.rect = {...w.rect, x: x - 50, y: y - 10};
            display.emit('grab-op-end', w, op);
            env.flush();
            return preview;
        },
        // Runs idle callbacks and timeouts until none are left.
        flush() {
            for (let guard = 0; timers.size && guard < 1000; guard++) {
                const [id, fn] = timers.entries().next().value;
                timers.delete(id);
                if (fn() === true)
                    timers.set(id, fn);
            }
        },
        // A new window: Mutter adds it to the workspace, announces it, and
        // the client draws its first frame later.
        open(ws, opts, {drawn = true} = {}) {
            const w = new Window(ws, opts);
            windows.push(w);
            ws.emit('window-added', w);
            display.emit('window-created', w);
            env.flush();
            if (drawn)
                env.draw(w);
            return w;
        },
        draw(w) {
            w.actor.emit('first-frame');
            env.flush();
        },
        tiled(ws) {
            return env.manager.isTiled(ws);
        },
        // True when every window of a tiled workspace sits in its own cell.
        assertTiledLayout(ws, label) {
            const wins = ws.list_windows();
            const inner = Layout.innerArea(AREA, 10);
            for (const w of wins) {
                assert.ok(env.manager.isWindowTiled(w), `${label}: ${w.title} is not tiled`);
                const r = w.rect;
                assert.ok(r.x >= inner.x && r.y >= inner.y && r.x + r.width <= inner.x + inner.width,
                    `${label}: ${w.title} is outside the work area: ${JSON.stringify(r)}`);
            }
            for (let i = 0; i < wins.length; i++) {
                for (let j = i + 1; j < wins.length; j++) {
                    const a = wins[i].rect, b = wins[j].rect;
                    const apart = b.x >= a.x + a.width || a.x >= b.x + b.width ||
                        b.y >= a.y + a.height || a.y >= b.y + b.height;
                    assert.ok(apart, `${label}: ${wins[i].title} overlaps ${wins[j].title}`);
                }
            }
        },
    };
    return env;
}

// ---- scenarios --------------------------------------------------------------

const scenarios = [];
const scenario = (name, fn) => scenarios.push([name, fn]);

scenario('parseModes keeps only valid positions and modes', () => {
    const m = Modes.parseModes({0: 'tiled', 2: 'free', '-1': 'tiled', x: 'tiled', 3: 'stacked', 1.5: 'free'});
    assert.deepEqual([...m], [[0, 'tiled'], [2, 'free']]);
    assert.equal(Modes.parseModes(null).size, 0);
});

scenario('serializeModes writes positions in order', () => {
    assert.deepEqual(Object.keys(Modes.serializeModes(new Map([[3, 'free'], [0, 'tiled']]))), ['0', '3']);
});

scenario('splitByCount separates existing and future workspaces', () => {
    const {live, pending} = Modes.splitByCount(new Map([[0, 'tiled'], [4, 'tiled']]), 2);
    assert.deepEqual([...live], [[0, 'tiled']]);
    assert.deepEqual([...pending], [[4, 'tiled']]);
});

scenario('Super+T tiles only the current workspace and remembers it', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    const m = g.newManager();
    m.enable();
    const a = g.open(ws0);
    const b = g.open(ws0);
    const c = g.open(ws1);
    const before = c.get_frame_rect();
    assert.equal(m.toggle(), true);
    g.flush();
    assert.equal(g.tiled(ws0), true);
    assert.equal(g.tiled(ws1), false);
    g.assertTiledLayout(ws0, 'ws0');
    assert.deepEqual(c.get_frame_rect(), before, 'the free workspace is left alone');
    assert.deepEqual(g.settings.modes(), {0: 'tiled'});
    assert.ok(b.rect.width > a.rect.width, 'the window on top (opened last) becomes the main one');
});

scenario('Super+T again releases the workspace and forgets the choice', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const m = g.newManager();
    m.enable();
    const a = g.open(ws0);
    const start = a.get_frame_rect();
    m.toggle();
    g.flush();
    assert.equal(m.toggle(), false);
    g.flush();
    assert.equal(g.tiled(ws0), false);
    assert.deepEqual(a.get_frame_rect(), start, 'the window goes back where it was');
    assert.deepEqual(g.settings.modes(), {});
});

scenario('a window brought from a free workspace joins the layout', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    const m = g.newManager();
    m.enable();
    g.open(ws0);
    g.open(ws0);
    m.toggle();
    g.flush();
    const stray = g.open(ws1);
    assert.equal(m.isWindowTiled(stray), false);
    stray.moveTo(ws0);
    g.flush();
    g.assertTiledLayout(ws0, 'after move');
    assert.equal(ws0.list_windows().length, 3);
});

scenario('a tiled window moved to a free workspace leaves the layout', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    const m = g.newManager();
    m.enable();
    g.open(ws0);
    const b = g.open(ws0);
    m.toggle();
    g.flush();
    b.moveTo(ws1);
    g.flush();
    assert.equal(m.isWindowTiled(b), false);
    g.assertTiledLayout(ws0, 'one left');
    assert.deepEqual(ws0.list_windows()[0].rect, Layout.innerArea(g.AREA, 10), 'the last window fills the area');
});

scenario('a window moved between two tiled workspaces is tiled once, in the new one', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    const m = g.newManager();
    m.enable();
    g.open(ws0);
    const b = g.open(ws0);
    g.open(ws1);
    m.toggle();
    ws1.activate();
    m.toggle();
    g.flush();
    b.moveTo(ws1);
    g.flush();
    g.assertTiledLayout(ws0, 'source');
    g.assertTiledLayout(ws1, 'target');
    assert.equal(b.handlers('workspace-changed'), 1, 'signals are not connected twice');
});

scenario('choices come back after the extension is turned off and on', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    let m = g.newManager();
    m.enable();
    g.open(ws0);
    g.open(ws1);
    g.open(ws1);
    ws1.activate();
    m.toggle();
    g.flush();
    m.disable();
    m = g.newManager();
    m.enable();
    g.flush();
    assert.equal(g.tiled(ws0), false);
    assert.equal(g.tiled(ws1), true);
    g.assertTiledLayout(ws1, 're-enabled');
});

scenario('a choice for a workspace that does not exist yet waits for it', () => {
    const g = fakeGnome();
    g.settings.setModes({2: 'tiled'});
    const ws0 = g.wm.add();
    const m = g.newManager();
    m.enable();
    const ws1 = g.wm.add();
    const ws2 = g.wm.add();
    assert.equal(g.tiled(ws0), false);
    assert.equal(g.tiled(ws1), false);
    assert.equal(g.tiled(ws2), true);
    g.open(ws2);
    g.open(ws2);
    g.assertTiledLayout(ws2, 'late workspace');
    assert.deepEqual(g.settings.modes(), {2: 'tiled'}, 'nothing was lost on the way');
});

scenario('removing workspaces keeps the stored choices at logout', () => {
    // At logout the apps close and GNOME removes the emptied workspaces.
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    const ws2 = g.wm.add();
    const m = g.newManager();
    m.enable();
    const a = g.open(ws0);
    const b = g.open(ws2);
    m.toggle();
    ws2.activate();
    m.toggle();
    g.flush();
    assert.deepEqual(g.settings.modes(), {0: 'tiled', 2: 'tiled'});
    const writes = g.settings.writes;
    g.wm.remove(ws1);
    b.close();
    g.wm.remove(ws2);
    a.close();
    g.wm.remove(ws0);
    g.flush();
    assert.equal(g.settings.writes, writes, 'nothing was written');
    assert.deepEqual(g.settings.modes(), {0: 'tiled', 2: 'tiled'});
});

scenario('a removed workspace leaves the session state; the next choice saves what is live', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    const ws2 = g.wm.add();
    g.settings.setModes({2: 'tiled'});
    const m = g.newManager();
    m.enable();
    g.wm.remove(ws1);
    g.flush();
    assert.equal(g.tiled(ws2), true, 'the workspace keeps its mode during the session');
    assert.deepEqual(g.settings.modes(), {2: 'tiled'}, 'nothing saved on removal');
    m.toggle();
    assert.deepEqual(g.settings.modes(), {0: 'tiled', 1: 'tiled'}, 'Super+T saves the live positions');
    assert.equal(g.tiled(ws0), true);
});

scenario('default "tiled": every workspace is tiled and Super+T frees one', () => {
    const g = fakeGnome();
    g.settings.set_string('default-mode', 'tiled');
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    const m = g.newManager();
    m.enable();
    assert.equal(g.tiled(ws0), true);
    assert.equal(g.tiled(ws1), true);
    const ws2 = g.wm.add();
    assert.equal(g.tiled(ws2), true, 'a new workspace follows the default');
    g.open(ws0);
    g.open(ws0);
    g.assertTiledLayout(ws0, 'default tiled');
    assert.equal(m.toggle(), false);
    assert.deepEqual(g.settings.modes(), {0: 'free'});
});

scenario('changing the default applies it everywhere and forgets the choices', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    g.settings.setModes({1: 'tiled', 7: 'tiled'});
    const m = g.newManager();
    m.enable();
    g.open(ws0);
    g.open(ws0);
    g.settings.set_string('default-mode', 'tiled');
    g.flush();
    assert.equal(g.tiled(ws0), true);
    assert.equal(g.tiled(ws1), true);
    g.assertTiledLayout(ws0, 'switched to tiled');
    assert.deepEqual(g.settings.modes(), {});
    g.settings.set_string('default-mode', 'free');
    g.flush();
    assert.equal(g.tiled(ws0), false);
    assert.equal(g.tiled(ws1), false);
    assert.deepEqual(g.settings.modes(), {});
});

scenario('a closed window leaves the layout and the rest closes the gap', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const m = g.newManager();
    m.enable();
    g.open(ws0);
    const b = g.open(ws0);
    g.open(ws0);
    m.toggle();
    g.flush();
    b.close();
    g.flush();
    g.assertTiledLayout(ws0, 'after close');
    const wins = ws0.list_windows();
    assert.equal(wins.length, 2);
    assert.equal(wins[1].rect.height, Layout.innerArea(g.AREA, 10).height, 'the side window takes the column');
});

scenario('closing every tiled window never moves one Mutter is letting go of', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const m = g.newManager();
    m.enable();
    const wins = [g.open(ws0), g.open(ws0), g.open(ws0)];
    m.toggle();
    g.flush();
    for (const w of wins) {
        w.close();
        g.flush();
    }
    assert.equal(ws0.list_windows().length, 0);
    assert.ok(m.isTiled(ws0), 'the workspace stays tiled');
});

scenario('a new window joins the layout only after its first frame', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const m = g.newManager();
    m.enable();
    g.open(ws0);
    m.toggle();
    g.flush();
    const late = g.open(ws0, {}, {drawn: false});
    assert.equal(m.isWindowTiled(late), false, 'no size is known before the first frame');
    g.draw(late);
    g.assertTiledLayout(ws0, 'after first frame');
});

scenario('Super+= / Super+- resize the focused tiled window', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const m = g.newManager();
    m.enable();
    const a = g.open(ws0);
    const b = g.open(ws0);
    const c = g.open(ws0);
    m.toggle();
    g.flush();
    // Main window first (opened last, on top).
    g.display.focus_window = c;
    const w0 = c.rect.width;
    assert.equal(m.grow('width', 1), true);
    g.flush();
    assert.ok(c.rect.width > w0, 'the main window is wider');
    assert.ok(b.rect.width < w0, 'the column gave the room');
    // A side window: taller with Shift, the other side window shorter.
    g.display.focus_window = a;
    const h0 = a.rect.height;
    const hb = b.rect.height;
    m.grow('height', 1);
    g.flush();
    assert.ok(a.rect.height > h0 && b.rect.height < hb);
    m.grow('height', -1);
    m.grow('height', -1);
    g.flush();
    assert.ok(a.rect.height < h0, 'and shorter again');
    g.assertTiledLayout(ws0, 'after growing');
});

scenario('column heights survive a round trip through focus mode', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const m = g.newManager();
    m.enable();
    const a = g.open(ws0);
    const b = g.open(ws0);
    g.open(ws0);
    m.toggle();
    g.flush();
    g.display.focus_window = b;
    m.grow('height', 1);
    g.flush();
    const grown = {a: a.rect.height, b: b.rect.height};
    assert.ok(grown.b > grown.a);
    m.toggleCenter();
    g.flush();
    m.toggleCenter();
    g.flush();
    assert.deepEqual({a: a.rect.height, b: b.rect.height}, grown);
});

scenario('a blocked grow says so and changes nothing', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const m = g.newManager();
    const blocked = [];
    m._onBlocked = w => blocked.push(w);
    m.enable();
    const a = g.open(ws0);
    m.toggle();
    g.flush();
    g.display.focus_window = a;
    const before = a.get_frame_rect();
    assert.equal(m.grow('width', 1), true, 'handled on a tiled workspace');
    assert.deepEqual(a.get_frame_rect(), before);
    assert.equal(blocked.length, 1);
});

scenario('in focus mode Super+= / Super+- resize the centered window, within limits', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const m = g.newManager();
    m.enable();
    g.open(ws0);
    const b = g.open(ws0);
    m.toggle();
    g.display.focus_window = b;
    assert.equal(m.toggleCenter(), true);
    g.flush();
    const w0 = b.rect.width;
    m.grow('width', 1);
    g.flush();
    assert.ok(b.rect.width > w0);
    for (let i = 0; i < 30; i++)
        m.grow('width', 1);
    g.flush();
    assert.ok(b.rect.width <= Math.round(g.AREA.width * 0.95) + 1, 'never wider than 95%');
    g.settings.emit('changed::center-width');
    g.flush();
    assert.equal(b.rect.width, Math.round(g.AREA.width * 0.62), 'a new Center setting replaces it');
});

scenario('on a free workspace grow is left to the extension (returns false)', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const m = g.newManager();
    m.enable();
    const a = g.open(ws0);
    g.display.focus_window = a;
    assert.equal(m.grow('width', 1), false);
});

scenario('dialogs never join the layout', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    const m = g.newManager();
    m.enable();
    g.open(ws0);
    m.toggle();
    g.flush();
    const dialog = g.open(ws0, {type: 3, rect: {x: 500, y: 400, width: 300, height: 200}});
    assert.equal(m.isWindowTiled(dialog), false);
    assert.deepEqual(dialog.rect, {x: 500, y: 400, width: 300, height: 200});
    const moved = g.open(ws1, {type: 3});
    moved.moveTo(ws0);
    g.flush();
    assert.equal(m.isWindowTiled(moved), false);
});

scenario('disable disconnects everything it connected', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const m = g.newManager();
    m.enable();
    const a = g.open(ws0);
    m.toggle();
    g.flush();
    m.disable();
    assert.equal(ws0.handlers('window-added'), 0);
    assert.equal(a.handlers('unmanaged'), 0);
    assert.equal(g.wm.handlers('workspace-removed'), 0);
    assert.equal(g.settings.handlers('changed::default-mode'), 0);
    assert.equal(g.display.handlers('window-created'), 0);
});

// ---- dragging -----------------------------------------------------------------

const inside = (r, a) => r.x >= a.x && r.y >= a.y && r.x + r.width <= a.x + a.width &&
    r.y + r.height <= a.y + a.height;
const center = r => [r.x + r.width / 2, r.y + r.height / 2];

function draggedSetup(count = 3) {
    const g = fakeGnome();
    const ws = g.wm.add();
    const m = g.newManager();
    m.enable();
    const wins = Array.from({length: count}, () => g.open(ws));
    m.toggle();
    g.flush();
    return {g, ws, m, wins};
}

scenario('dropping a window on another swaps them, and the preview showed that place', () => {
    const {g, ws, wins: [a, , c]} = draggedSetup();
    const placeOfC = {...c.rect};
    const preview = g.drag(a, ...center(placeOfC));
    assert.equal(preview.kind, 'swap');
    assert.deepEqual(preview.rect, placeOfC);
    assert.deepEqual(a.rect, placeOfC);
    g.assertTiledLayout(ws, 'after the swap');
});

scenario('dropping a window on another monitor makes it join the layout there', () => {
    const {g, ws, wins: [a, b, c]} = draggedSetup();
    const preview = g.drag(c, 2400, 500);
    assert.equal(preview.kind, 'join');
    assert.deepEqual(c.rect, preview.rect);
    assert.ok(inside(c.rect, g.AREA1), `c on the second monitor: ${JSON.stringify(c.rect)}`);
    // The first monitor closes the gap: a and b share it.
    for (const w of [a, b])
        assert.ok(inside(w.rect, g.AREA), `${w.title} stays on the first monitor`);
    assert.ok(Math.abs(a.rect.width + b.rect.width - (g.AREA.width - 30)) <= 2, 'the two fill the width');
    assert.ok(g.manager.isWindowTiled(c));
});

scenario('a window dropped on a window of the other monitor trades places with it', () => {
    const {g, wins: [a, , c]} = draggedSetup();
    g.drag(c, 2400, 500); // c alone on the second monitor
    const placeOfA = {...a.rect};
    const placeOfC = {...c.rect};
    g.drag(a, ...center(placeOfC));
    assert.deepEqual(a.rect, placeOfC);
    assert.deepEqual(c.rect, placeOfA);
});

scenario('a drop on empty space or with the keyboard puts the window back', () => {
    const {g, wins: [a]} = draggedSetup(1);
    const home = {...a.rect};
    const preview = g.drag(a, 300, 300);
    assert.equal(preview.kind, 'stay');
    assert.deepEqual(a.rect, home);
    g.drag(a, 2400, 500, g.Meta.GrabOp.KEYBOARD_MOVING);
    assert.deepEqual(a.rect, home, 'a keyboard move does not change monitors');
});

scenario('the size memory hears about every window laid out and released', () => {
    const g = fakeGnome();
    const ws = g.wm.add();
    const log = [];
    const keeper = {
        arranged: (w, r) => log.push(['arranged', w.title, r.width, r.height]),
        placed: (w, r) => log.push(['placed', w.title, r.width]),
        released: w => log.push(['released', w.title]),
    };
    const m = g.newManager({keeper});
    m.enable();
    const a = g.open(ws, {title: 'calc', rect: {x: 700, y: 200, width: 360, height: 616}});
    m.toggle();
    g.flush();
    assert.deepEqual(log[0], ['arranged', 'calc', 360, 616], 'its own size, before the layout');
    assert.ok(log.some(e => e[0] === 'placed' && e[2] === a.rect.width));
    m.toggle();
    g.flush();
    assert.deepEqual(log.at(-1), ['released', 'calc']);
});

scenario('a window that will not grow sits in the middle of its cell', () => {
    const g = fakeGnome();
    const ws = g.wm.add();
    const m = g.newManager();
    m.enable();
    const calc = g.open(ws, {title: 'calc', maxWidth: 480});
    m.toggle();
    g.flush();
    const inner = {x: 10, width: g.AREA.width - 20};
    assert.equal(calc.rect.width, 480);
    assert.equal(calc.rect.x, inner.x + Math.round((inner.width - 480) / 2), JSON.stringify(calc.rect));
});

scenario('a move with the modifier held is still a move, not a resize', () => {
    const {g, m, wins: [a, , c]} = draggedSetup();
    const ratio = m._trackedMonitor(a).m.ratio;
    const placeOfC = {...c.rect};
    g.drag(a, ...center(placeOfC), g.Meta.GrabOp.MOVING_UNCONSTRAINED);
    assert.deepEqual(a.rect, placeOfC, 'they swapped');
    assert.equal(m._trackedMonitor(a).m.ratio, ratio, 'the split did not move');
});

scenario('when a monitor leaves, its windows join the layout of the one left', () => {
    const {g, ws, m, wins: [, , c]} = draggedSetup();
    g.drag(c, 2400, 500);
    assert.ok(inside(c.rect, g.AREA1));
    // Mutter moves the windows of a monitor that leaves to another one.
    g.monitors.count = 1;
    c.rect = {...c.rect, x: 300};
    m.monitorsChanged();
    g.flush();
    assert.ok(m.isWindowTiled(c), 'still tiled');
    g.assertTiledLayout(ws, 'one monitor again');
});

scenario('a window moved to a free workspace gets its own size back', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    const m = g.newManager();
    m.enable();
    const own = {x: 200, y: 150, width: 700, height: 500};
    const a = g.open(ws0, {rect: {...own}});
    g.open(ws0);
    m.toggle();
    g.flush();
    assert.notDeepEqual(a.rect, own, 'tiled');
    a.moveTo(ws1);
    g.flush();
    assert.deepEqual(a.rect, own);
});

scenario('a window moved between tiled workspaces is released to its own size', () => {
    const g = fakeGnome();
    const ws0 = g.wm.add();
    const ws1 = g.wm.add();
    const m = g.newManager();
    m.enable();
    const own = {x: 200, y: 150, width: 700, height: 500};
    const a = g.open(ws0, {rect: {...own}});
    g.open(ws0);
    m.toggle();
    g.wm.active = ws1;
    g.open(ws1);
    m.toggle();
    g.flush();
    a.moveTo(ws1);
    g.flush();
    assert.ok(m.isWindowTiled(a), 'tiled in the new workspace');
    m.toggle(); // release ws1
    g.flush();
    assert.deepEqual(a.rect, own, 'not the tile it had on the first workspace');
});

// What the Center does on a layout switch: the extension goes off and on.
function tiledPair(g) {
    const ws = g.wm.add();
    g.newManager().enable();
    const wins = [g.open(ws), g.open(ws)];
    const own = wins.map(w => w.get_frame_rect());
    g.manager.toggle();
    g.flush();
    const frames = () => wins.map(w => w.get_frame_rect());
    assert.notDeepEqual(frames(), own);
    return {ws, wins, own, frames};
}

scenario('disable gives the windows of a tiled workspace their own frames back', () => {
    const g = fakeGnome();
    const released = [];
    const {wins, own, frames, ws} = tiledPair(g);
    g.manager._keeper = {released: w => released.push(w)};
    g.manager.disable();
    assert.deepEqual(frames(), own);
    assert.deepEqual(new Set(released), new Set(wins), 'their size is their own again');
    assert.deepEqual(g.settings.modes(), {0: 'tiled'}, 'the choice is kept');
    g.newManager().enable();
    g.flush();
    assert.equal(g.tiled(ws), true);
    g.manager.toggle();
    g.flush();
    assert.deepEqual(frames(), own, 'released to the frames from before tiling');
});

scenario('the own frames survive off and on before the clients answer', () => {
    const g = fakeGnome();
    const {wins, own, frames} = tiledPair(g);
    for (const w of wins)
        w.slow = true;
    for (let i = 0; i < 3; i++) {
        g.manager.disable();
        g.newManager().enable();
    }
    g.flush();
    wins.forEach(w => w.answer());
    g.manager.toggle();
    g.flush();
    wins.forEach(w => w.answer());
    assert.deepEqual(frames(), own);
});

scenario('a window moved by hand after disable keeps the new frame', () => {
    const g = fakeGnome();
    const {wins, own, frames} = tiledPair(g);
    g.manager.disable();
    const moved = {x: 40, y: 60, width: 640, height: 480};
    wins[0].rect = {...moved};
    g.clock.us += 5e6;
    g.newManager().enable();
    g.flush();
    g.manager.toggle();
    g.flush();
    assert.deepEqual(frames(), [moved, own[1]]);
});

scenario('a maximized window stays so on disable and keeps its own frame', () => {
    const g = fakeGnome();
    const {wins, own, frames} = tiledPair(g);
    wins[0].maximized_horizontally = wins[0].maximized_vertically = true;
    wins[0].rect = {...g.AREA};
    g.manager.disable();
    assert.deepEqual(wins[0].rect, g.AREA);
    g.clock.us += 5e6;
    g.newManager().enable();
    g.flush();
    g.manager.toggle();
    g.flush();
    assert.deepEqual(frames(), own);
});

scenario('a window closed before it was drawn is forgotten', () => {
    const g = fakeGnome();
    const ws = g.wm.add();
    const m = g.newManager();
    m.enable();
    const w = g.open(ws, {}, {drawn: false});
    w.actor.emit('destroy');
    // GJS logs any use of a disposed actor.
    w.actor.disconnectObject = () => assert.fail('a destroyed actor was touched');
    m.disable();
});

scenario('disable cuts the wait for a window that was never drawn', () => {
    const g = fakeGnome();
    const ws = g.wm.add();
    const m = g.newManager();
    m.enable();
    const w = g.open(ws, {}, {drawn: false});
    assert.equal(w.actor.handlers('first-frame'), 1);
    m.disable();
    assert.equal(w.actor.handlers('first-frame'), 0);
});

scenario('the layout survives the off and on of a screen lock', () => {
    const g = fakeGnome();
    const ws = g.wm.add();
    g.newManager().enable();
    const wins = [g.open(ws), g.open(ws), g.open(ws)];
    g.manager.toggle();
    g.flush();
    g.manager._states.get(ws).monitors.get(0).ratio = 0.7;
    g.manager._relayout(ws);
    g.flush();
    const frames = () => wins.map(w => w.get_frame_rect());
    const before = frames();
    for (let i = 0; i < 3; i++) {
        g.manager.disable({keepLayout: true});
        assert.deepEqual(frames(), before, 'the windows stay where they are');
        g.newManager().enable();
        g.flush();
    }
    assert.deepEqual(frames(), before, 'same order and sizes after the lock');
    assert.equal(g.manager._states.get(ws).monitors.get(0).ratio, 0.7);
});

scenario('a window closed during the lock leaves the kept layout', () => {
    const g = fakeGnome();
    const ws = g.wm.add();
    g.newManager().enable();
    const wins = [g.open(ws), g.open(ws), g.open(ws)];
    g.manager.toggle();
    g.flush();
    g.manager.disable({keepLayout: true});
    wins[1].close();
    g.newManager().enable();
    g.flush();
    const m = g.manager._states.get(ws).monitors.get(0);
    assert.deepEqual(new Set(m.order), new Set([wins[0], wins[2]]));
    assert.equal(wins[1].handlers('unmanaging'), 0, 'nothing left on the closed window');
    assert.equal(wins[0].handlers('unmanaging'), 1, 'watched once again');
});

let failed = 0;
for (const [name, fn] of scenarios) {
    try {
        fn();
    } catch (e) {
        failed++;
        console.error(`FAIL ${name}\n  ${e.stack.split('\n').slice(0, 3).join('\n  ')}`);
    }
}
if (failed) {
    console.error(`${failed} of ${scenarios.length} Big Tiling workspace scenarios failed`);
    process.exit(1);
}
console.log(`${scenarios.length} Big Tiling workspace scenarios passed`);
