// SPDX-License-Identifier: GPL-3.0-or-later
// Big Tiling pure helpers for dragging into place: the snap zones of a free
// workspace and the memory of each app's own window size.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const root = new URL('../usr/share/gnome-shell/extensions/big-tiling@communitybig.org/', import.meta.url);
const {freeZone, zoneRect, EDGE} = await import(new URL('dropZones.js', root));
const {SizeMemory} = await import(new URL('sizeMemory.js', root));
const {SizeKeeper} = await import(new URL('sizeKeeper.js', root));
const Util = await import(new URL('util.js', root));

const scenarios = [];
const scenario = (name, fn) => scenarios.push([name, fn]);

// A 1920x1080 monitor with a 29 px top bar, and one to its right.
const MON = {x: 0, y: 0, width: 1920, height: 1080};
const AREA = {x: 0, y: 29, width: 1920, height: 1051};
const zoneAt = (x, y) => freeZone(MON, AREA, x, y)?.zone ?? null;

scenario('sides give halves, corners quarters, the top the whole screen', () => {
    assert.equal(zoneAt(3, 540), 'left');
    assert.equal(zoneAt(1917, 540), 'right');
    assert.equal(zoneAt(960, 5), 'maximize');
    assert.equal(zoneAt(960, 35), 'maximize', 'the top bar and just below it count as the top');
    assert.equal(zoneAt(3, 100), 'top-left');
    assert.equal(zoneAt(100, 5), 'top-left');
    assert.equal(zoneAt(1917, 1000), 'bottom-right');
    assert.equal(zoneAt(1800, 1078), 'bottom-right');
    assert.equal(zoneAt(3, 1000), 'bottom-left');
    assert.equal(zoneAt(1917, 100), 'top-right');
});

scenario('away from the edges, and in the middle of the bottom, nothing snaps', () => {
    assert.equal(zoneAt(960, 540), null);
    assert.equal(zoneAt(EDGE + 1, 540), null);
    assert.equal(zoneAt(960, 1078), null);
    assert.equal(freeZone(MON, AREA, 2500, 500), null, 'the pointer is on another monitor');
});

scenario('the zones fill the work area without gaps or overlaps', () => {
    const l = zoneRect('left', AREA), r = zoneRect('right', AREA);
    assert.equal(l.x + l.width, r.x);
    assert.equal(l.width + r.width, AREA.width);
    assert.equal(l.y, AREA.y);
    assert.equal(l.height, AREA.height);
    const tl = zoneRect('top-left', AREA), bl = zoneRect('bottom-left', AREA);
    assert.equal(tl.y + tl.height, bl.y);
    assert.equal(tl.height + bl.height, AREA.height);
    assert.deepEqual(zoneRect('maximize', AREA), AREA);
    // An odd size and an offset monitor.
    const odd = {x: 1920, y: 0, width: 1281, height: 1023};
    const q = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].map(z => zoneRect(z, odd));
    assert.equal(q.reduce((s, z) => s + z.width * z.height, 0), odd.width * odd.height);
});

const AREA_ST = {x: 0, y: 29, width: 1920, height: 1051};
const CALC = 'org.gnome.Calculator';

scenario('a calculator laid out comes back at its own size, even at another one than it saved', () => {
    const mem = new SizeMemory();
    mem.natural(CALC, 360, 616);
    mem.mark(CALC);
    // It saved 480 x 1051 and reopens at 360 x 1051 (its own width steps).
    assert.deepEqual(mem.fix(CALC, 360, 1051, AREA_ST), {width: 360, height: 616});
    // Only once: the next opening keeps whatever size the app chose.
    assert.equal(mem.fix(CALC, 360, 1051, AREA_ST), null);
});

scenario('an app back at its own size, or opening at it, is left alone', () => {
    const mem = new SizeMemory();
    mem.natural('files', 1000, 700);
    mem.mark('files');
    assert.ok(mem.unmark('files'), 'released, or closed at a size the user chose');
    assert.equal(mem.fix('files', 960, 1051, AREA_ST), null);
    mem.mark('files');
    assert.equal(mem.fix('files', 1002, 698, AREA_ST), null, 'already its own size');
    assert.equal(mem.fix('files', 960, 1051, AREA_ST), null, 'the mark was used');
});

scenario('without its own size, only the stretched side shrinks', () => {
    const mem = new SizeMemory();
    mem.mark('calc');
    assert.deepEqual(mem.fix('calc', 362, 1049, AREA_ST), {width: 362, height: Math.round(1051 * 0.7)});
    mem.mark('editor');
    assert.equal(mem.fix('editor', 960, 520, AREA_ST), null, 'a quarter is not stretched');
});

scenario('the memory survives the end of the session and ignores broken data', () => {
    const mem = new SizeMemory();
    mem.natural('a', 800, 600);
    mem.mark('a');
    // The session ends with the window still laid out: nothing more is heard.
    const again = new SizeMemory(mem.serialize());
    assert.deepEqual(again.fix('a', 960, 1051, AREA_ST), {width: 800, height: 600});
    for (const junk of ['', 'nonsense', '{"natural": {"a": [0, -3]}, "marked": "a"}', 'null', '[1, 2]'])
        assert.equal(new SizeMemory(junk).fix('a', 960, 1051, AREA_ST), null, junk);
    assert.equal(new SizeMemory().serialize(), '');
});

scenario('the memory keeps a bounded number of apps', () => {
    const mem = new SizeMemory();
    for (let i = 0; i < 100; i++) {
        mem.natural(`app${i}`, 500, 400);
        mem.mark(`app${i}`);
    }
    const data = JSON.parse(mem.serialize());
    assert.equal(Object.keys(data.natural).length, 64);
    assert.equal(data.marked.length, 64);
    assert.ok(!('app0' in data.natural) && 'app99' in data.natural, 'the oldest go first');
    assert.equal(mem.natural('app99', 500, 400), false, 'the same size is not a change');
    assert.equal(mem.mark('app99'), false, 'marked already');
});

// ---- SizeKeeper on a fake window --------------------------------------------

function keeperSetup(options) {
    let stored = '';
    const settings = {
        get_string: () => stored,
        set_string: (_k, v) => { stored = v; },
    };
    const display = {handlers: {}, connectObject(sig, fn) { this.handlers[sig] = fn; }, disconnectObject() {}};
    globalThis.global = {display};
    const keeper = new SizeKeeper(settings, options);
    keeper.enable();
    const area = {x: 0, y: 29, width: 1920, height: 1051};
    const win = (app, width, height, kind = 'normal') => ({
        app, kind, rect: {x: 100, y: 100, width, height}, handlers: {},
        get_gtk_application_id() { return this.app; },
        get_wm_class() { return this.app; },
        get_frame_rect() { return {...this.rect}; },
        get_work_area_current_monitor: () => area,
        allows_resize: () => true,
        is_fullscreen: () => false,
        maximized_horizontally: false,
        maximized_vertically: false,
        connect(sig, fn) { this.handlers[sig] = fn; return 1; },
        disconnect() { this.handlers.shown = null; },
        connectObject(sig, fn) { this.handlers[sig] = fn; },
        disconnectObject() {},
        move_resize_frame(_u, x, y, width, height) { this.rect = {x, y, width, height}; },
    });
    // A new window: created, then shown at the size its app chose.
    const open = (app, width, height, kind, {shown = true} = {}) => {
        const w = win(app, width, height, kind);
        display.handlers['window-created'](display, w);
        if (shown)
            w.handlers.shown();
        return w;
    };
    const close = w => w.handlers.unmanaging();
    const memory = () => JSON.parse(stored || '{}');
    return {keeper, open, close, memory};
}

scenario('a window laid out twice keeps its first size as its own', () => {
    const {keeper, open, memory} = keeperSetup();
    const calc = open(CALC, 360, 616);
    keeper.arranged(calc, calc.get_frame_rect());
    // A quarter of the screen: not stretched, but not its own size either.
    calc.rect = {x: 0, y: 29, width: 960, height: 525};
    keeper.released(calc);
    // Super+T again before it got its size back.
    keeper.arranged(calc, calc.get_frame_rect());
    assert.deepEqual(memory().natural[CALC], [360, 616]);
});

scenario('a window that opened stretched is not taken as the app\'s own size', () => {
    const {keeper, open, memory} = keeperSetup();
    const calc = open(CALC, 360, 1051);
    keeper.arranged(calc, calc.get_frame_rect());
    assert.equal(memory().natural?.[CALC], undefined);
});

scenario('closed at the layout\'s size, the next window comes back at its own size', () => {
    const {keeper, open, close} = keeperSetup();
    const calc = open(CALC, 360, 616);
    keeper.arranged(calc, calc.get_frame_rect());
    const tile = {x: 0, y: 29, width: 480, height: 1051};
    calc.rect = {...tile};
    keeper.placed(calc, tile);
    close(calc);
    const again = open(CALC, 360, 1051); // the app rounds 480 to 360
    assert.deepEqual([again.rect.width, again.rect.height], [360, 616]);
});

scenario('a snapped window stays laid out until the snap lets it go too', () => {
    const {keeper, open} = keeperSetup();
    const w = open('editor', 800, 600);
    keeper.arranged(w, w.get_frame_rect(), 'snap');
    keeper.arranged(w, w.get_frame_rect(), 'tiler');
    keeper.released(w, 'tiler');
    assert.ok(keeper.isArranged(w), 'still snapped');
    assert.deepEqual(keeper.naturalOf(w), {width: 800, height: 600});
    keeper.released(w, 'snap');
    assert.ok(!keeper.isArranged(w));
});

scenario('a dialog of the app does not use up the main window\'s fix', () => {
    const {keeper, open, close} = keeperSetup({accepts: w => w.kind === 'normal'});
    const calc = open(CALC, 360, 616);
    keeper.arranged(calc, calc.get_frame_rect());
    calc.rect = {x: 0, y: 29, width: 480, height: 1051};
    keeper.placed(calc, {...calc.rect});
    close(calc);
    const about = open(CALC, 400, 300, 'dialog');
    assert.deepEqual([about.rect.width, about.rect.height], [400, 300], 'the dialog keeps its size');
    const again = open(CALC, 360, 1051);
    assert.deepEqual([again.rect.width, again.rect.height], [360, 616]);
});

scenario('after disable, a window shown late changes nothing', () => {
    const {keeper, open, memory} = keeperSetup();
    const calc = open(CALC, 360, 616);
    keeper.arranged(calc, calc.get_frame_rect());
    const before = JSON.stringify(memory());
    const late = open(CALC, 360, 1051, 'normal', {shown: false});
    keeper.disable();
    assert.equal(late.handlers.shown ?? null, null, `the wait was cut: ${typeof late.handlers.shown}`);
    assert.equal(JSON.stringify(memory()), before);
});

// ---- DragSnap bookkeeping, on fakes ------------------------------------------

function dragSetup() {
    const code = fs.readFileSync(new URL('dragSnap.js', root), 'utf8')
        .replace(/^import [\s\S]*?;$/gm, '').replaceAll('export ', '');
    const released = [];
    const keeper = {
        arranged() {}, placed() {}, naturalOf: () => null,
        released: (w, owner) => released.push([w.title, owner]),
    };
    const sandbox = {
        ...Util, freeZone: () => null, isTileable: () => true,
        Meta: {GrabOp: {MOVING: 1, KEYBOARD_MOVING: 257, MOVING_UNCONSTRAINED: 1025}},
        GLib: {timeout_add: () => 1, source_remove() {}, PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false},
        global: {display: {connectObject() {}, disconnectObject() {}}},
    };
    vm.createContext(sandbox);
    const DragSnap = vm.runInContext(`${code}\nDragSnap`, sandbox);
    const settings = {connectObject() {}, disconnectObject() {}, get_boolean: () => true, get_string: () => '#abc'};
    const drag = new DragSnap(settings, {isTiled: () => false}, keeper, {moveResize() {}});
    const win = title => ({
        title, owners: new Map(),
        connectObject(...args) {
            const owner = args.pop();
            const list = this.owners.get(owner) ?? [];
            for (let i = 0; i < args.length; i += 2)
                list.push([args[i], args[i + 1]]);
            this.owners.set(owner, list);
        },
        disconnectObject(owner) { this.owners.delete(owner); },
        emit(signal) {
            for (const list of [...this.owners.values()])
                list.filter(([s]) => s === signal).forEach(([, fn]) => fn());
        },
        get_frame_rect: () => ({x: 0, y: 0, width: 100, height: 100}),
    });
    return {drag, win, released};
}

scenario('a window halved with Super+Left is forgotten when it closes', () => {
    const {drag, win} = dragSetup();
    const w = win('editor');
    drag.noteSnapped(w, {x: 0, y: 0, width: 960, height: 1051});
    assert.ok(drag._snapped.has(w));
    w.emit('unmanaged');
    assert.ok(!drag._snapped.has(w));
});

scenario('a snapped window dragged and closed is the one forgotten', () => {
    const {drag, win} = dragSetup();
    const a = win('a');
    const b = win('b');
    drag.noteSnapped(a, {x: 0, y: 0, width: 960, height: 1051});
    drag.noteSnapped(b, {x: 960, y: 0, width: 960, height: 1051});
    // Following a drag of a starts and stops; its snap handler must survive.
    drag._window = a;
    a.connectObject('position-changed', () => {}, drag);
    drag._stopFollowing();
    drag._window = b; // b is being dragged when a closes
    a.emit('unmanaged');
    assert.ok(!drag._snapped.has(a), 'a forgotten');
    assert.ok(drag._snapped.has(b), 'b still snapped');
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
    console.error(`${failed} of ${scenarios.length} Big Tiling snap scenarios failed`);
    process.exit(1);
}
console.log(`${scenarios.length} Big Tiling snap scenarios passed`);
