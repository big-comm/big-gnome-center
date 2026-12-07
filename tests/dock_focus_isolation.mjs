// SPDX-License-Identifier: MIT
// Runs the dock icons' real focus logic (extracted from dock/appIcons.js)
// against fake windows on two monitors, with and without monitor isolation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {pathToFileURL} from 'node:url';

const root = process.env.BGC_RUNTIME_DIRECTORY
    ? pathToFileURL(`${process.env.BGC_RUNTIME_DIRECTORY}/`)
    : new URL('../usr/share/gnome-shell/extensions/layout-switcher-runtime@communitybig.org/', import.meta.url);
const source = fs.readFileSync(new URL('dock/appIcons.js', root), 'utf8');

function block(from) {
    const open = source.indexOf('{', from);
    let depth = 0;
    for (let i = open; i < source.length; i++) {
        if (source[i] === '{')
            depth++;
        else if (source[i] === '}' && --depth === 0)
            return source.slice(from, i + 1);
    }
    throw new Error(`unbalanced block at ${from}`);
}
function method(name, nth) {
    let at = -1;
    for (let n = 0; n <= nth; n++) {
        at = source.indexOf(`    ${name}() {`, at + 1);
        assert.ok(at >= 0, `${name} #${nth} not found`);
    }
    return block(at).trim();
}
const isolates = block(source.indexOf('export function isolatesMonitors()'))
    .replace('export ', '');
const appFocus = method('_updateFocusState', 0);
const locationFocus = method('_updateFocusState', 1);

function harness({isolate = true, multiMonitor = true, monitors = 2, isolateLocations = false} = {}) {
    const app = {name: 'app', isFocused: false};
    const other = {name: 'other'};
    const display = {focus_window: null};
    const tracker = {focus_app: null, get_window_app: w => w.app};
    const context = {
        global: {display},
        tracker,
        Main: {layoutManager: {monitors: Array.from({length: monitors}, (_, i) => ({index: i}))}},
        Docking: {DockSurfaceManager: {settings: {
            isolateMonitors: isolate, multiMonitor, isolateLocations,
        }}},
    };
    const Icon = vm.runInNewContext(`${isolates}
        class Base { ${appFocus} }
        class Location extends Base { ${locationFocus} }
        ({Base, Location})`, context);
    const win = (owner, monitor) => ({app: owner, get_monitor: () => monitor});
    const icon = (Kind, monitorIndex, windows) => Object.assign(new Kind(), {
        app, monitorIndex, running: windows.filter(w => w.get_monitor() === monitorIndex ||
            !(isolate && multiMonitor && monitors > 1)).length,
        ownsWindow: w => tracker.get_window_app(w) === app,
        getWindows: () => windows.filter(w => w.app === app),
    });
    const focus = w => {
        display.focus_window = w;
        tracker.focus_app = w?.app ?? null;
        app.isFocused = w?.app === app;
    };
    return {app, other, win, icon, focus, Icon};
}

let count = 0;
function test(name, run) {
    if (process.env.BGC_TEST_CASE && name !== process.env.BGC_TEST_CASE)
        return;
    try {
        run();
        count++;
    } catch (error) {
        error.message = `${name}: ${error.message}`;
        throw error;
    }
}
const focusOf = (icons, focusWindow, h) => {
    h.focus(focusWindow);
    return icons.map(i => {
        i._updateFocusState();
        return Boolean(i.focused);
    });
};

test('isolated: only the dock of the focused window monitor is focused', () => {
    const h = harness();
    const w0 = h.win(h.app, 0), w1 = h.win(h.app, 1);
    const icons = [h.icon(h.Icon.Base, 0, [w0, w1]), h.icon(h.Icon.Base, 1, [w0, w1])];
    assert.deepEqual(focusOf(icons, w1, h), [false, true]);
    assert.deepEqual(focusOf(icons, w0, h), [true, false]);
});

test('isolated: app focused on the other monitor leaves this icon unfocused', () => {
    // The reported bug: minimized window on monitor 0, focus on monitor 1.
    const h = harness();
    const w0 = h.win(h.app, 0), w1 = h.win(h.app, 1);
    const icon0 = h.icon(h.Icon.Base, 0, [w0, w1]);
    assert.deepEqual(focusOf([icon0], w1, h), [false]);
});

test('isolated: another app focused leaves both icons unfocused', () => {
    const h = harness();
    const w0 = h.win(h.app, 0), w1 = h.win(h.app, 1), x = h.win(h.other, 0);
    const icons = [h.icon(h.Icon.Base, 0, [w0, w1]), h.icon(h.Icon.Base, 1, [w0, w1])];
    assert.deepEqual(focusOf(icons, x, h), [false, false]);
    assert.deepEqual(focusOf(icons, null, h), [false, false]);
});

test('isolated: icon without windows on its monitor is never focused', () => {
    const h = harness();
    const w1 = h.win(h.app, 1);
    const icon0 = h.icon(h.Icon.Base, 0, [w1]);
    assert.deepEqual(focusOf([icon0], w1, h), [false]);
});

for (const [label, options] of [
    ['isolation off', {isolate: false}],
    ['single dock (multi-monitor off)', {multiMonitor: false}],
    ['one monitor connected', {monitors: 1}],
]) {
    test(`${label}: unchanged, app focus anywhere focuses every icon`, () => {
        const h = harness(options);
        const w0 = h.win(h.app, 0), w1 = h.win(h.app, 1), x = h.win(h.other, 0);
        const icons = [h.icon(h.Icon.Base, 0, [w0, w1]), h.icon(h.Icon.Base, 1, [w0, w1])];
        assert.deepEqual(focusOf(icons, w1, h), [true, true]);
        assert.deepEqual(focusOf(icons, x, h), [false, false]);
    });
}

test('not running: never focused, isolated or not', () => {
    for (const isolate of [true, false]) {
        const h = harness({isolate});
        const icon = h.icon(h.Icon.Base, 0, []);
        assert.deepEqual(focusOf([icon], h.win(h.app, 0), h), [false]);
    }
});

test('locations: isolated docks follow the focused window monitor', () => {
    const h = harness();
    const w0 = h.win(h.app, 0), w1 = h.win(h.app, 1);
    const icons = [h.icon(h.Icon.Location, 0, [w0, w1]), h.icon(h.Icon.Location, 1, [w0, w1])];
    assert.deepEqual(focusOf(icons, w1, h), [false, true]);
    assert.deepEqual(focusOf(icons, w0, h), [true, false]);
});

test('locations: unchanged without isolation', () => {
    const h = harness({isolate: false});
    const w0 = h.win(h.app, 0), w1 = h.win(h.app, 1);
    const icons = [h.icon(h.Icon.Location, 0, [w0, w1]), h.icon(h.Icon.Location, 1, [w0, w1])];
    assert.deepEqual(focusOf(icons, w1, h), [true, true]);
});

test('locations with isolate-locations use the app rule per monitor', () => {
    const h = harness({isolateLocations: true});
    const w0 = h.win(h.app, 0), w1 = h.win(h.app, 1);
    const icons = [h.icon(h.Icon.Location, 0, [w0, w1]), h.icon(h.Icon.Location, 1, [w0, w1])];
    assert.deepEqual(focusOf(icons, w1, h), [false, true]);
});

test('location icons recompute on every focus-window change', () => {
    const start = source.indexOf('class DockLocationAppIcon');
    const init = block(source.indexOf('    _init(app, monitorIndex, iconAnimator) {', start));
    const lines = init.split('\n');
    const focusWindow = lines.findIndex(l => l.includes("'notify::focus-window'"));
    assert.ok(focusWindow > 0, 'focus-window signal missing');
    // Not nested in the isolate-locations branch.
    assert.ok(!/^\s+if\b|^\s+}\s*else/.test(lines[focusWindow - 1]) &&
        !/^\s+if\b|^\s+}\s*else/.test(lines[focusWindow - 2] ?? ''),
    'focus-window signal must not depend on isolate-locations');
});

console.log(`${count} dock focus isolation scenarios passed`);
