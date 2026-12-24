// A forced collection still frees what was dropped, and holds the main loop for
// less than a frame while it runs. Run with JS_GC_PROFILE unset:
//   gjs -m sliced-gc.js [MAX_STALL_MS]
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import System from 'system';

const WRAPPERS = 200;
const limit = Number(ARGV[0] ?? 8);

// Live heap, so that one collection in one go takes several frames.
const heap = Array.from({length: 1_200_000}, (_, i) => ({i}));

const weak = [];
function drop(count) {
    const store = new Gio.ListStore({item_type: Gio.SimpleAction.$gtype});
    for (let i = 0; i < count; i++) {
        const action = new Gio.SimpleAction({name: `a${i}`});
        action.expando = {i};
        store.append(action);
        weak.push(new WeakRef(action));
    }
    store.remove_all();
}
drop(WRAPPERS);
// A WeakRef keeps its target alive until the microtask queue is empty.
imports._promiseNative.drainMicrotaskQueue();

const loop = new GLib.MainLoop(null, false);
let last = 0, longest = 0;
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1, () => {
    const now = GLib.get_monotonic_time();
    // The first seconds belong to the start-up.
    if (last && now - started > 3e6)
        longest = Math.max(longest, (now - last) / 1000);
    last = now;
    return GLib.SOURCE_CONTINUE;
});
const started = GLib.get_monotonic_time();
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 14, () => {
    imports._promiseNative.drainMicrotaskQueue();
    const alive = weak.filter(ref => ref.deref() !== undefined).length;
    const passed = alive === 0 && longest <= limit;
    print(`${passed ? 'PASS' : 'FAIL'}: ${alive} of ${WRAPPERS} still alive, ` +
        `longest stall ${longest.toFixed(1)} ms (limit ${limit}), heap ${heap.length}`);
    if (!passed)
        System.exit(1);
    loop.quit();
    return GLib.SOURCE_REMOVE;
});
loop.run();
