// SPDX-License-Identifier: GPL-3.0-or-later
// Big Tiling app shortcuts: the pure rules, and AppShortcuts on a fake GNOME.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const root = new URL('../usr/share/gnome-shell/extensions/big-tiling@communitybig.org/', import.meta.url);
const Rules = await import(new URL('shortcutRules.js', root));
const source = fs.readFileSync(new URL('appShortcuts.js', root), 'utf8')
    .replace(/^import [\s\S]*?;$/gm, '')
    .replaceAll('export ', '');

const scenarios = [];
const scenario = (name, fn) => scenarios.push([name, fn]);

// ---- rules ------------------------------------------------------------------

scenario('valid shortcuts need a .desktop id and a real modifier', () => {
    const got = Rules.validShortcuts({
        'org.gnome.Nautilus.desktop': '<Super>f',
        'firefox.desktop': '<Super><Shift>b',
        'shift-only.desktop': '<Shift>a',
        'bare.desktop': 'b',
        'no-key.desktop': '<Super>',
        'empty.desktop': '',
        'not-an-id': '<Super>x',
        'ctrl.desktop': '<Primary><Alt>t',
    });
    assert.deepEqual(got, [
        ['ctrl.desktop', '<Primary><Alt>t'],
        ['firefox.desktop', '<Super><Shift>b'],
        ['org.gnome.Nautilus.desktop', '<Super>f'],
    ]);
});

scenario('a key shared by two apps goes to the first id only', () => {
    const got = Rules.validShortcuts({'b.desktop': '<Super>E', 'a.desktop': '<super>e',
        'c.desktop': '<Control>k', 'd.desktop': '<Primary>K'});
    assert.deepEqual(got, [['a.desktop', '<super>e'], ['c.desktop', '<Control>k']]);
});

scenario('missing or broken settings give no shortcuts', () => {
    assert.deepEqual(Rules.validShortcuts(undefined), []);
    assert.deepEqual(Rules.validShortcuts({}), []);
});

scenario('what a key press does', () => {
    const base = {starting: false, windows: 0, focused: false, here: false, canOpenNew: true};
    const act = over => Rules.chooseAction({...base, ...over});
    assert.equal(act({}), 'launch');
    assert.equal(act({starting: true}), 'wait');
    assert.equal(act({starting: true, windows: 1}), 'wait');
    assert.equal(act({windows: 2, here: true}), 'focus');
    assert.equal(act({windows: 1, here: true, focused: true}), 'new');
    assert.equal(act({windows: 1, here: true, focused: true, canOpenNew: false}), 'none');
    assert.equal(act({windows: 1}), 'new');
    assert.equal(act({windows: 1, canOpenNew: false}), 'activate');
});

scenario('GNOME shortcuts come back in the order they had', () => {
    const order = ['<Super>Down', '<Alt>F5'];
    const saved = {taken: ['<Super>Down'], order};
    assert.deepEqual(Rules.giveBack(['<Alt>F5'], saved), order);
    assert.deepEqual(Rules.giveBack([], {taken: order, order}), order);
    // Changed meanwhile: that choice stays first.
    assert.deepEqual(Rules.giveBack(['<Super>m'], saved), ['<Super>m', '<Super>Down']);
    assert.deepEqual(Rules.giveBack(order, saved), order, 'nothing twice');
    // Without the order, or not what was stored.
    assert.deepEqual(Rules.giveBack(['<Alt>F5'], ['<Super>Down']), ['<Alt>F5', '<Super>Down']);
    for (const bad of [null, 'x', 7, {}, {taken: 'x', order: 3}, {taken: [1], order: [null]}])
        assert.deepEqual(Rules.giveBack(['<Alt>F5'], bad), ['<Alt>F5']);
});

// ---- AppShortcuts on a fake GNOME ------------------------------------------

function fakeGnome(stored) {
    const calls = [];
    const handlers = [];
    const taken = new Set(['<super>t']);
    let nextAction = 100;
    const grabbed = new Map();
    const allowed = new Map();
    const ws = {name: 'ws1'};
    const other = {name: 'ws2'};
    const apps = new Map();

    const win = (wsOn, focus = false, skip = false) => ({
        skip_taskbar: skip,
        located_on_workspace: w => w === wsOn,
        has_focus: () => focus,
    });
    const app = (id, {windows = [], state = 'stopped', canNew = true} = {}) => {
        const a = {
            id, windows, state, canNew,
            get_windows: () => a.windows,
            get_state: () => a.state,
            can_open_new_window: () => a.canNew,
            open_new_window: n => calls.push(['new', id, n]),
            activate: () => calls.push(['activate', id]),
        };
        apps.set(id, a);
        return a;
    };

    const settings = {
        value: stored,
        get_value: () => ({deep_unpack: () => settings.value}),
        connectObject(signal, fn, owner) {
            handlers.push({target: 'settings', signal, fn, owner});
        },
        disconnectObject(owner) {
            for (let i = handlers.length - 1; i >= 0; i--)
                if (handlers[i].target === 'settings' && handlers[i].owner === owner) handlers.splice(i, 1);
        },
        change(value) {
            settings.value = value;
            handlers.filter(h => h.target === 'settings' && h.signal === 'changed::app-shortcuts')
                .forEach(h => h.fn());
        },
    };
    const display = {
        grab_accelerator(accel) {
            const key = accel.toLowerCase();
            if (taken.has(key))
                return 0;
            taken.add(key);
            const action = nextAction++;
            grabbed.set(action, key);
            return action;
        },
        ungrab_accelerator(action) {
            taken.delete(grabbed.get(action));
            grabbed.delete(action);
        },
        connectObject(signal, fn, owner) {
            handlers.push({target: 'display', signal, fn, owner});
        },
        disconnectObject(owner) {
            for (let i = handlers.length - 1; i >= 0; i--)
                if (handlers[i].target === 'display' && handlers[i].owner === owner) handlers.splice(i, 1);
        },
        press(accel) {
            const entry = [...grabbed].find(([, k]) => k === accel.toLowerCase());
            if (entry)
                handlers.filter(h => h.target === 'display' && h.signal === 'accelerator-activated')
                    .forEach(h => h.fn(display, entry[0], null, 0));
        },
    };
    const overview = {visible: false, hide: () => {
        overview.visible = false;
        calls.push(['hide-overview']);
    }};
    const context = vm.createContext({
        console: {warn: msg => calls.push(['warn', msg])},
        Boolean,
        validShortcuts: Rules.validShortcuts,
        chooseAction: Rules.chooseAction,
        Meta: {
            KeyBindingFlags: {NONE: 0},
            KeyBindingAction: {NONE: 0},
            external_binding_name_for_action: a => `external-grab-${a}`,
        },
        Shell: {
            ActionMode: {NONE: 0, NORMAL: 1, OVERVIEW: 2},
            AppState: {STOPPED: 'stopped', STARTING: 'starting', RUNNING: 'running'},
            AppSystem: {get_default: () => ({lookup_app: id => apps.get(id) ?? null})},
        },
        Main: {
            overview,
            wm: {allowKeybinding: (name, modes) => allowed.set(name, modes)},
            activateWindow: w => calls.push(['focus', w]),
        },
        global: {
            display,
            workspace_manager: {get_active_workspace: () => ws},
        },
    });
    vm.runInContext(`${source}\nthis.AppShortcuts = AppShortcuts;`, context);
    const missing = [];
    const shortcuts = new context.AppShortcuts(settings, id => missing.push(id));
    return {shortcuts, settings, display, calls, handlers, grabbed, allowed, overview, missing, app, win, ws, other};
}

scenario('stored shortcuts are grabbed and allowed in the overview too', () => {
    const g = fakeGnome({'a.desktop': '<Super>b', 'b.desktop': '<Super>f'});
    g.shortcuts.enable();
    assert.equal(g.grabbed.size, 2);
    for (const name of [...g.grabbed.keys()].map(a => `external-grab-${a}`))
        assert.equal(g.allowed.get(name), 3);
});

scenario('a key already in use is skipped with a warning, the rest still work', () => {
    const g = fakeGnome({'a.desktop': '<Super>t', 'b.desktop': '<Super>f'});
    g.shortcuts.enable();
    assert.deepEqual([...g.grabbed.values()], ['<super>f']);
    assert.ok(g.calls.some(c => c[0] === 'warn' && c[1].includes('<Super>t')));
});

scenario('changing the setting releases the old keys and grabs the new ones', () => {
    const g = fakeGnome({'a.desktop': '<Super>b'});
    g.shortcuts.enable();
    const [oldAction] = g.grabbed.keys();
    g.settings.change({'a.desktop': '<Super>n'});
    assert.deepEqual([...g.grabbed.values()], ['<super>n']);
    assert.equal(g.allowed.get(`external-grab-${oldAction}`), 0);
    g.app('a.desktop');
    g.display.press('<Super>b');
    assert.deepEqual(g.calls, []);
    g.display.press('<Super>n');
    assert.deepEqual(g.calls, [['activate', 'a.desktop']]);
});

scenario('disable gives every key back and stops listening', () => {
    const g = fakeGnome({'a.desktop': '<Super>b', 'b.desktop': '<Super>f'});
    g.shortcuts.enable();
    g.shortcuts.disable();
    assert.equal(g.grabbed.size, 0);
    assert.equal(g.handlers.length, 0);
    for (const modes of g.allowed.values())
        assert.equal(modes, 0);
});

scenario('a key press launches, focuses or opens another window', () => {
    const g = fakeGnome({'term.desktop': '<Super>Return'});
    g.shortcuts.enable();
    const term = g.app('term.desktop');
    g.display.press('<Super>Return');
    assert.deepEqual(g.calls.pop(), ['activate', 'term.desktop']);

    term.state = 'starting';
    g.display.press('<Super>Return');
    assert.equal(g.calls.length, 0);

    term.state = 'running';
    const here = g.win(g.ws);
    term.windows = [g.win(g.other), here];
    g.display.press('<Super>Return');
    assert.deepEqual(g.calls.pop(), ['focus', here]);

    term.windows = [g.win(g.ws, true)];
    g.display.press('<Super>Return');
    assert.deepEqual(g.calls.pop(), ['new', 'term.desktop', -1]);

    term.windows = [g.win(g.other)];
    g.display.press('<Super>Return');
    assert.deepEqual(g.calls.pop(), ['new', 'term.desktop', -1]);

    term.canNew = false;
    g.display.press('<Super>Return');
    assert.deepEqual(g.calls.pop(), ['activate', 'term.desktop']);
});

scenario('windows hidden from the taskbar do not count', () => {
    const g = fakeGnome({'a.desktop': '<Super>b'});
    g.shortcuts.enable();
    const a = g.app('a.desktop', {state: 'running', windows: [g.win(g.ws, false, true)]});
    assert.ok(a);
    g.display.press('<Super>b');
    assert.deepEqual(g.calls.pop(), ['activate', 'a.desktop']);
});

scenario('pressed in the overview, it closes the overview first', () => {
    const g = fakeGnome({'a.desktop': '<Super>b'});
    g.shortcuts.enable();
    g.app('a.desktop');
    g.overview.visible = true;
    g.display.press('<Super>b');
    assert.deepEqual(g.calls, [['hide-overview'], ['activate', 'a.desktop']]);
});

scenario('an app that was uninstalled is reported, nothing runs', () => {
    const g = fakeGnome({'gone.desktop': '<Super>g'});
    g.shortcuts.enable();
    g.display.press('<Super>g');
    assert.deepEqual(g.missing, ['gone.desktop']);
    assert.deepEqual(g.calls, []);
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
    console.error(`${failed} of ${scenarios.length} Big Tiling shortcut scenarios failed`);
    process.exit(1);
}
console.log(`${scenarios.length} Big Tiling shortcut scenarios passed`);
