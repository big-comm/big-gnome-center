// SPDX-License-Identifier: GPL-3.0-or-later
// Verification tests for the embedded Tiling Shell v18.0 engine inside Big Tiling.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '..');
const extDir = path.join(repoRoot, 'usr/share/gnome-shell/extensions/big-tiling@communitybig.org');
const tsDir = path.join(extDir, 'tilingshell');
const schemasDir = path.join(extDir, 'schemas');
const upstreamSchemaPath = '/home/lucasa/.local/share/gnome-shell/extensions/tilingshell@ferrarodomenico.com/schemas/org.gnome.shell.extensions.tilingshell.gschema.xml';

const EXPECTED_KEYS = [
    'last-version-name-installed',
    'enable-tiling-system',
    'tiling-system-activation-key',
    'tiling-system-deactivation-key',
    'enable-snap-assist',
    'snap-assist-sync-layout',
    'show-indicator',
    'inner-gaps',
    'outer-gaps',
    'enable-span-multiple-tiles',
    'span-multiple-tiles-activation-key',
    'layouts-json',
    'selected-layouts',
    'restore-window-original-size',
    'enable-wraparound-focus',
    'enable-directional-focus-tiled-only',
    'resize-complementing-windows',
    'enable-blur-snap-assistant',
    'enable-blur-selected-tilepreview',
    'enable-move-keybindings',
    'enable-autotiling',
    'raise-together',
    'raise-together-current-monitor-only',
    'overridden-settings',
    'active-screen-edges',
    'top-edge-maximize',
    'override-window-menu',
    'override-alt-tab',
    'snap-assistant-threshold',
    'quarter-tiling-threshold',
    'edge-tiling-offset',
    'enable-window-border',
    'window-border-color',
    'window-use-custom-border-color',
    'window-border-width',
    'enable-smart-window-border-radius',
    'snap-assistant-animation-time',
    'tile-preview-animation-time',
    'enable-tiling-system-windows-suggestions',
    'enable-snap-assistant-windows-suggestions',
    'enable-screen-edges-windows-suggestions',
    'edge-tiling-mode',
    'sync-layout-across-workspaces',
    'move-window-right',
    'move-window-left',
    'move-window-up',
    'move-window-down',
    'span-window-right',
    'span-window-left',
    'span-window-up',
    'span-window-down',
    'span-window-all-tiles',
    'untile-window',
    'untile-all-windows',
    'move-window-center',
    'focus-window-right',
    'focus-window-left',
    'focus-window-up',
    'focus-window-down',
    'focus-window-next',
    'focus-window-prev',
    'highlight-current-window',
    'cycle-layouts',
    'cycle-layouts-backward',
];

function parseSchemaKeys(xml) {
    const map = new Map();
    const re = /<key\s+([^>]+)>/g;
    let match;
    while ((match = re.exec(xml)) !== null) {
        const attrs = match[1];
        const name = /name="([^"]+)"/.exec(attrs)?.[1];
        const type = /type="([^"]+)"/.exec(attrs)?.[1];
        if (name && type)
            map.set(name, type);
    }
    return map;
}

function walkJs(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory())
            out.push(...walkJs(full));
        else if (entry.name.endsWith('.js'))
            out.push(full);
    }
    return out;
}

const scenarios = [];
const scenario = (name, fn) => scenarios.push([name, fn]);

scenario('embedded Tiling Shell schema has correct id, path, and all v18.0 keys', () => {
    const xml = fs.readFileSync(path.join(schemasDir, 'org.communitybig.big-tiling.tilingshell.gschema.xml'), 'utf8');
    assert.match(xml, /id="org\.communitybig\.big-tiling\.tilingshell"/);
    assert.match(xml, /path="\/org\/communitybig\/big-tiling\/tilingshell\/"/);
    const embeddedKeys = parseSchemaKeys(xml);
    for (const key of EXPECTED_KEYS)
        assert.ok(embeddedKeys.has(key), `missing key ${key}`);
    if (fs.existsSync(upstreamSchemaPath)) {
        const upstreamKeys = parseSchemaKeys(fs.readFileSync(upstreamSchemaPath, 'utf8'));
        assert.equal(embeddedKeys.size, upstreamKeys.size, 'key count matches upstream v18.0');
        for (const [key, type] of upstreamKeys.entries())
            assert.equal(embeddedKeys.get(key), type, `type mismatch for ${key}`);
    }
});

scenario('host Big Tiling schema includes tilingshell-enabled defaulting to true', () => {
    const xml = fs.readFileSync(path.join(schemasDir, 'org.communitybig.big-tiling.gschema.xml'), 'utf8');
    assert.match(xml, /<key name="tilingshell-enabled" type="b">\s*<default>true<\/default>/);
});

scenario('D-Bus interface/path and settingsExport dconfPath are remapped cleanly', () => {
    const dbus = fs.readFileSync(path.join(tsDir, 'dbus.js'), 'utf8');
    assert.match(dbus, /<interface name="org\.communitybig\.BigTiling\.TilingShell">/);
    assert.match(dbus, /<method name="openLayoutEditor"/);
    assert.match(dbus, /"\/org\/communitybig\/BigTiling\/TilingShell"/);

    const exportJs = fs.readFileSync(path.join(tsDir, 'settings/settingsExport.js'), 'utf8');
    assert.match(exportJs, /const dconfPath = "\/org\/communitybig\/big-tiling\/tilingshell\/";/);
});

scenario('runtime JS has zero stray upstream tilingshell schema/D-Bus references', () => {
    const forbidden = [
        /org\.gnome\.shell\.extensions\.tilingshell/,
        /\/org\/gnome\/shell\/extensions\/tilingshell/,
        /org\.gnome\.Shell\.Extensions\.TilingShell/,
        /\/org\/gnome\/Shell\/Extensions\/TilingShell/,
    ];
    for (const file of walkJs(tsDir)) {
        const text = fs.readFileSync(file, 'utf8');
        for (const re of forbidden)
            assert.ok(!re.test(text), `stray upstream ref ${re} in ${path.relative(repoRoot, file)}`);
    }
});

scenario('required embedded runtime files and root stylesheet exist without standalone metadata', () => {
    assert.ok(fs.existsSync(path.join(extDir, 'stylesheet.css')));
    assert.ok(fs.existsSync(path.join(tsDir, 'engine.js')));
    assert.ok(fs.existsSync(path.join(tsDir, 'resources.gresource')));
    assert.ok(fs.existsSync(path.join(tsDir, 'icons/indicator-symbolic.svg')));
    assert.ok(!fs.existsSync(path.join(tsDir, 'metadata.json')));
    assert.ok(!fs.existsSync(path.join(tsDir, 'prefs.js')));
    assert.ok(!fs.existsSync(path.join(tsDir, 'locale')));
    assert.ok(!fs.existsSync(path.join(tsDir, 'schemas')));
});

scenario('DragSnap yields free workspaces when shouldSnapFree returns false and keeps tiled preview', () => {
    const code = fs.readFileSync(path.join(extDir, 'dragSnap.js'), 'utf8')
        .replace(/^import [\s\S]*?;$/gm, '').replaceAll('export ', '');
    const utilCode = fs.readFileSync(path.join(extDir, 'util.js'), 'utf8')
        .replaceAll('export ', '');
    const utilBox = {};
    vm.createContext(utilBox);
    const util = vm.runInContext(`${utilCode}\n({isMaximized, rectOf, clampInto, moveKind, rgba})`, utilBox);
    let freeZoneCalls = 0;
    let shownRect = null;
    const tiledRect = {x: 10, y: 10, width: 500, height: 500};
    let isTiled = false;
    const ws = {get_work_area_for_monitor: () => ({x: 0, y: 0, width: 1920, height: 1080})};
    const sandbox = {
        ...util,
        freeZone: () => {
            freeZoneCalls++;
            return {zone: 'left', rect: {x: 0, y: 0, width: 960, height: 1080}};
        },
        isTileable: () => true,
        Meta: {GrabOp: {MOVING: 1, KEYBOARD_MOVING: 257, MOVING_UNCONSTRAINED: 1025}},
        GLib: {timeout_add: () => 1, source_remove() {}, PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false},
        global: {
            display: {
                connectObject() {}, disconnectObject() {},
                get_current_monitor: () => 0,
                get_monitor_geometry: () => ({x: 0, y: 0, width: 1920, height: 1080}),
            },
            get_pointer: () => [5, 500],
        },
    };
    vm.createContext(sandbox);
    const DragSnap = vm.runInContext(`${code}\nDragSnap`, sandbox);
    const settings = {connectObject() {}, disconnectObject() {}, get_boolean: () => true, get_string: () => '#abc'};
    const manager = {isTiled: () => isTiled, dropTarget: () => ({rect: tiledRect})};
    const keeper = {arranged() {}, placed() {}, released() {}, naturalOf: () => null};
    const drag = new DragSnap(settings, manager, keeper, {moveResize() {}}, {shouldSnapFree: () => false});
    drag._show = (_w, r) => { shownRect = r; };
    drag._hide = () => { shownRect = null; };
    drag._window = {get_workspace: () => ws};

    // Free workspace: yields to Tiling Shell.
    drag._follow();
    assert.equal(freeZoneCalls, 0);
    assert.equal(drag._zone, null);
    assert.equal(shownRect, null);

    // Tiled workspace: native swap/join preview stays active.
    isTiled = true;
    drag._follow();
    assert.deepEqual(shownRect, tiledRect);
});

scenario('TilingShell TilingManager coexistence guard yields on native tiled workspaces', () => {
    const code = fs.readFileSync(path.join(tsDir, 'components/tilingsystem/tilingManager.js'), 'utf8');
    assert.match(code, /_isNativeWorkspace\(/);
    assert.match(code, /_onWindowGrabBegin[\s\S]*?_isNativeWorkspace/);
    assert.match(code, /_onWindowGrabEnd[\s\S]*?_isNativeWorkspace/);
    assert.match(code, /_onMovingWindow[\s\S]*?_isNativeWorkspace/);
    assert.match(code, /_autoTile[\s\S]*?_isNativeWorkspace/);
    assert.match(code, /onKeyboardMoveWindow[\s\S]*?_isNativeWorkspace/);
    assert.match(code, /onTileFromWindowMenu[\s\S]*?_isNativeWorkspace/);
    assert.match(code, /onSpanAllTiles[\s\S]*?_isNativeWorkspace/);

    const engineCode = fs.readFileSync(path.join(tsDir, 'engine.js'), 'utf8');
    assert.match(engineCode, /manageNatives:\s*false/);
    assert.match(engineCode, /openBigGnomeCenterTiling/);
    assert.match(engineCode, /"--page",\s*"tiling"/);
    assert.match(engineCode, /GLib\.build_filenamev\(\[this\._extension\.path,\s*"tilingshell"\]\)/);
});

scenario('extension.js coordinates Tiling Shell toggle, keybinding delegation, and edge-tiling', () => {
    const code = fs.readFileSync(path.join(extDir, 'extension.js'), 'utf8');
    assert.match(code, /org\.communitybig\.big-tiling\.tilingshell/);
    assert.match(code, /changed::tilingshell-enabled/);
    assert.match(code, /_delegateMoveToTilingShell/);
    assert.match(code, /wantsEdgeTilingDisabled/);
    assert.match(code, /shouldSnapFree:\s*\(\)\s*=>\s*!this\._tsEngine\?\.enabled/);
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
    console.error(`${failed} of ${scenarios.length} Big Tiling TilingShell scenarios failed`);
    process.exit(1);
}
console.log(`${scenarios.length} Big Tiling TilingShell scenarios passed`);
