// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';

const frostedRoot = process.env.BGC_FROSTED_DIRECTORY
    ? pathToFileURL(`${process.env.BGC_FROSTED_DIRECTORY}/`)
    : new URL('../usr/share/gnome-shell/extensions/frosted-glass@communitybig.org/', import.meta.url);
const runtimeRoot = process.env.BGC_RUNTIME_DIRECTORY
    ? pathToFileURL(`${process.env.BGC_RUNTIME_DIRECTORY}/`)
    : new URL('../usr/share/gnome-shell/extensions/layout-switcher-runtime@communitybig.org/', import.meta.url);

let checks = 0;
async function test(name, run) {
    try {
        await run();
        checks++;
    } catch (error) {
        throw new Error(name, {cause: error});
    }
}

await test('FrostedGlassExtension exposes dockTintOpacity and watches dock-opacity-overrides', async () => {
    const source = fs.readFileSync(new URL('extension.js', frostedRoot), 'utf8')
        .replace(/^import .*;$/gm, '').replace('export default ', '')
        .replaceAll("import('./", "loadModule('./");
    function makeHarness({layout = 'BigGnome', overrides = {}, hasDockKey = true} = {}) {
        const signals = [];
        class Settings {
            constructor() {
                this.layout = layout;
                this.overrides = overrides;
                this.settings_schema = {has_key: key => key !== 'dock-opacity-overrides' || hasDockKey};
            }
            get_string(key) {
                if (key === 'active-layout') return this.layout;
                return key === 'blur-mode' ? 'dynamic' : 'prefer-dark';
            }
            get_value(key) { return {deep_unpack: () => this.overrides[key] ?? {}}; }
            get_boolean() { return true; }
            get_int(key) { return key === 'blur-strength' ? 63 : 30; }
            get_enum() { return 3; }
        }
        const runtimeSettings = new Settings();
        const Extension = vm.runInNewContext(`${source}\nFrostedGlassExtension`, {
            Gio: {
                Settings,
                SettingsSchemaSource: {get_default: () => ({lookup: () => ({})})},
            },
            Config: {PACKAGE_VERSION: '51.0'},
            Extension: class {getSettings() { return new Settings(); }},
            console: {warn() {}, error() {}, debug() {}},
            Main: {extensionManager: {lookup: () => null}},
            global: {settings: new Settings(), compositor: {}, context: {get_wayland_compositor: () => ({})}},
            GLib: {
                PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false,
                build_filenamev: parts => parts.join('/'),
                source_remove() {}, idle_add: () => 1,
            },
            ConnectionManager: class {
                connect(obj, name, cb) { signals.push({obj, name, cb}); }
                disconnectAll() {}
            },
            OverviewController: class {enable() {} destroy() {} refresh() {}},
            PowerMonitor: class {destroy() {}},
            WindowStyles: class {destroy() {} refresh() {}},
            loadModule: async name => name === './roundedBackend.js'
                ? {hasRoundedBackend: () => true, prepareRoundedBackend: async () => {}}
                : {ShellSurfaces: class {enable() {} destroy() {} refresh() {}}},
        });
        const ext = new Extension();
        ext.path = '/test/frosted';
        ext.enable();
        return {ext, signals};
    }

    const big = makeHarness({layout: 'BigGnome'});
    assert.equal(big.ext._config().dockTintOpacity, 0.77);
    assert.ok(big.signals.some(entry => entry.name === 'changed::dock-opacity-overrides'));
    big.ext.disable();

    const gunity = makeHarness({layout: 'G-Unity', overrides: {'dock-opacity-overrides': {'G-Unity': 23}}});
    assert.equal(gunity.ext._config().dockTintOpacity, 0.23);
    gunity.ext.disable();

    const clamped = makeHarness({layout: 'BigGnome', overrides: {'dock-opacity-overrides': {BigGnome: 140}}});
    assert.equal(clamped.ext._config().dockTintOpacity, 1);
    clamped.ext.disable();

    const hybrid = makeHarness({layout: 'Hybrid'});
    assert.equal(hybrid.ext._config().dockTintOpacity, null);
    hybrid.ext.disable();

    const oldSchema = makeHarness({layout: 'BigGnome', hasDockKey: false});
    assert.equal(oldSchema.ext._config().dockTintOpacity, null);
    assert.ok(!oldSchema.signals.some(entry => entry.name === 'changed::dock-opacity-overrides'));
    oldSchema.ext.disable();
});

await test('ShellSurfaces routes dockTintOpacity to dash-to-dock surfaces only', async () => {
    const source = fs.readFileSync(new URL('shellSurfaces.js', frostedRoot), 'utf8')
        .replace(/^import .*;$/gm, '').replaceAll('export ', '');
    const updates = new Map();
    const makeActor = (name, classes, children = []) => ({
        name,
        width: 100,
        height: 40,
        get_parent: () => ({get_transformed_position: () => [0, 0]}),
        get_transformed_position: () => [0, 0],
        get_style_class_name: () => classes,
        get_children: () => children,
    });
    const dockBg = makeActor('bg', 'dash-background');
    const dockRoot = makeActor('dashtodockContainer', '', [dockBg]);
    const panelActor = makeActor('panel', '');
    let config = {
        enabled: true,
        panelEnabled: true,
        dockEnabled: true,
        layoutMenusEnabled: false,
        quickSettingsEnabled: false,
        calendarEnabled: false,
        systemDialogsEnabled: false,
        tintOpacity: 0.115,
        panelTintOpacity: 0.65,
        dockTintOpacity: 0.23,
        lightMode: false,
        appLightMode: false,
        brightness: 0.9,
    };
    const ShellSurfaces = vm.runInNewContext(`${source}\nShellSurfaces`, {
        OVERLAY_NAME_PREFIX: 'frosted-glass-',
        ShellBlurSurface: class {
            constructor(actor, opts) { this.actor = actor; this.kind = opts.kind; }
            update(cfg) { updates.set(this.kind, cfg.tintOpacity); }
            destroy() {}
        },
        GLib: {PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false, idle_add: () => 1, source_remove() {}},
        Meta: {LaterType: {BEFORE_REDRAW: 0}},
        Main: {
            panel: panelActor,
            uiGroup: {get_children: () => [dockRoot]},
            layoutManager: {modalDialogGroup: null},
            messageTray: null,
        },
        global: {dashToPanel: null},
        console: {warn() {}, debug() {}},
    });
    const surfaces = new ShellSurfaces(() => config);
    surfaces.refresh();
    assert.equal(updates.get('dash-to-dock'), 0.23);
    assert.equal(updates.get('panel'), 0.65);

    config = {...config, dockTintOpacity: null};
    surfaces.refresh();
    assert.equal(updates.get('dash-to-dock'), 0.115);
    surfaces.destroy();
});

await test('ThemeManager skips inline styles while Frosted Glass owns the dock background', async () => {
    const source = fs.readFileSync(new URL('dock/theming.js', runtimeRoot), 'utf8')
        .replace(/^import[\s\S]*?;$/gm, '')
        .replace(/^const \{signals: Signals\} = imports;$/gm, '')
        .replace(/^Signals\.addSignalMethods.*$/gm, '')
        .replaceAll('export ', '');
    const styleWrites = [];
    let frosted = true;
    const background = {
        has_style_class_name: name => frosted && name === 'frosted-glass-shell-surface',
        set_style: value => styleWrites.push(value),
        get_style: () => '',
    };
    const ThemeManager = vm.runInNewContext(`${source}\nThemeManager`, {
        Docking: {DockSurfaceManager: {settings: {
            applyCustomTheme: false,
            transparencyMode: 1,
            customBackgroundColor: true,
        }}},
        Utils: {}, Clutter: {}, Cogl: {}, GObject: {}, Meta: {}, St: {}, Main: {},
    });
    const tm = Object.create(ThemeManager.prototype);
    tm._dash = {_background: background};
    tm._transparency = {disable() {}, enable() {}};
    tm._customizedBackground = 'rgba(24, 25, 31, 0.23)';

    tm._adjustTheme();
    assert.deepEqual(styleWrites, [], 'Frosted dock must not receive inline background styles');

    frosted = false;
    tm._adjustTheme();
    assert.ok(styleWrites.length > 0);
    assert.ok(styleWrites.at(-1).includes('background-color:rgba(24, 25, 31, 0.23)'));
});

await test('DockDash._adjustIconSize scales continuously without baseIconSizes snapping', async () => {
    const source = fs.readFileSync(new URL('dock/dash.js', runtimeRoot), 'utf8');
    const match = source.match(/    _adjustIconSize\(\) \{[\s\S]*?\n    \}/);
    assert.ok(match, '_adjustIconSize method not found');
    const settings = {iconSizeFixed: false};
    const adjust = vm.runInNewContext(`(function () { const obj = {${match[0].trim()}}; return obj._adjustIconSize; })()`, {
        Docking: {DockSurfaceManager: {settings}},
        St: {ThemeContext: {get_for_stage: () => ({scaleFactor: 1})}},
        Clutter: {ActorBox: class { constructor(params) { Object.assign(this, params); } }, AnimationMode: {EASE_OUT_QUAD: 0}},
        Main: {overview: {visible: false, animationInProgress: false}},
        global: {stage: {}},
        DASH_ANIMATION_TIME: 0,
    });

    function runFit({count, maxWidth, iconSizeMax, fixed = false}) {
        settings.iconSizeFixed = fixed;
        const icon = {
            get_preferred_size: () => [0, 0, 24, 24],
            ensure_style() {},
        };
        const iconSet = [];
        const makeItem = () => {
            const iconObj = {child: icon, icon: {get_size: () => [24, 24]}, setIconSize: s => iconSet.push(s)};
            return {
                child: {
                    _delegate: {icon: iconObj},
                    icon: iconObj,
                    get_preferred_size: () => [0, 0, 32, 32],
                },
                animatingOut: false,
            };
        };
        const items = Array.from({length: count}, makeItem);
        const ctx = {
            _box: {get_children: () => items.slice(0, -1)},
            _showAppsIcon: items.at(-1),
            _maxWidth: maxWidth,
            _maxHeight: 100,
            _isHorizontal: true,
            _container: {get_stage: () => ({})},
            _dashContainer: {get_theme_node: () => ({
                get_content_box: box => ({get_width: () => box.x2, get_height: () => box.y2}),
                get_length: () => 2,
            })},
            _separator: null,
            _availableIconSizes: fixed ? [iconSizeMax] : [16, 22, 24, 32, 48, iconSizeMax],
            iconSize: 39,
            _shownInitially: false,
            emit() {},
        };
        adjust.call(ctx);
        return ctx.iconSize;
    }

    // 42 items across 1728 px: availSpace = 1728 - 42*8 - 41*2 = 1310 -> 31.19 px
    // Previously snapped down to 24 px; now continuously fits to 31 px.
    assert.equal(runFit({count: 42, maxWidth: 1728, iconSizeMax: 51}), 31);
    assert.equal(runFit({count: 42, maxWidth: 1728, iconSizeMax: 29}), 29);
    // Fixed scroll mode preserves exact requested size even when crowded.
    assert.equal(runFit({count: 42, maxWidth: 1728, iconSizeMax: 51, fixed: true}), 51);
});

await test('DockRuntime sets dark fallback color, enforces shrink/scroll, and decouples padding', async () => {
    const source = fs.readFileSync(new URL('dockRuntime.js', runtimeRoot), 'utf8')
        .replace(/^import .*;$/gm, '').replaceAll('export ', '');
    const written = {};
    const dockStyles = [];
    const Runtime = vm.runInNewContext(`${source}\nDockRuntime`, {
        DockSurfaceManager: {getDefault: () => null},
        ComponentHost: class {
            getSettings() {
                return {
                    set_boolean: (k, v) => { written[k] = v; },
                    set_string: (k, v) => { written[k] = v; },
                    set_enum: (k, v) => { written[k] = v; },
                    set_double: (k, v) => { written[k] = v; },
                    set_int: (k, v) => { written[k] = v; },
                    set_uint: (k, v) => { written[k] = v; },
                };
            }
        },
        DockActorFactory: class {}, DockAppActions: class {}, DockAppMenuFactory: class {},
        DockAppMenuActions: class {}, DockAppModel: class {},
        DockHoverEffects: class {}, DockNotificationBadges: class {},
        DockPlacement: class {}, DockVisibilityModes: class {},
    });
    const rt = new Runtime({});
    rt._profile = {layout: 'BigGnome', dockShrink: true};
    rt._dockSize = 51;
    rt._iconSize = 35;
    rt._dockScroll = true;
    rt._manager = {_allDocks: [{
        _position: 2,
        dash: {_isHorizontal: true, _dashContainer: {set_style: s => dockStyles.push(s)}},
    }]};

    rt._applyOpacity(42);
    assert.equal(written['custom-background-color'], true);
    assert.equal(written['background-color'], 'rgb(24, 25, 31)');
    assert.equal(written['transparency-mode'], 1);
    assert.equal(written['background-opacity'], 0.42);

    rt._applyIconSize(35);
    assert.equal(written['custom-theme-shrink'], true);
    assert.equal(written['icon-size-fixed'], true);
    assert.equal(written['dash-max-icon-size'], 35);
    assert.equal(dockStyles.at(-1), 'padding-top: 8px; padding-bottom: 8px;');

    // Vertical dock applies padding to left/right cross-axis.
    rt._manager._allDocks[0]._position = 3;
    rt._manager._allDocks[0].dash._isHorizontal = false;
    rt._dockSize = 48;
    rt._iconSize = 39;
    rt._applyDockPadding();
    assert.equal(dockStyles.at(-1), 'padding-left: 4px; padding-right: 5px;');

    // Equal bar size and icon size clears inline padding.
    rt._dockSize = 39;
    rt._applyDockPadding();
    assert.equal(dockStyles.at(-1), null);
});

await test('RuntimeController resolves dockSize, dockIconSize fallback, and dockScroll', async () => {
    const profiles = fs.readFileSync(new URL('layoutProfiles.js', runtimeRoot), 'utf8')
        .replaceAll('export ', '');
    const source = fs.readFileSync(new URL('runtimeController.js', runtimeRoot), 'utf8')
        .replace(/^import .*;$/gm, '').replaceAll('export ', '');
    const overrides = {};
    const activations = [];
    const connected = [];
    const schema = {has_key: () => true};
    class Settings {
        get_string() { return 'BigGnome'; }
        get_value(key) { return {deep_unpack: () => overrides[key] ?? {}}; }
        connect(sig, cb) { connected.push(sig); return connected.length; }
        disconnect() {}
    }
    const stub = class {
        enable() {} apply() {} deactivate() {} destroy() {} diagnostics() { return {}; }
        activate(...args) { activations.push(args); }
    };
    const Controller = vm.runInNewContext(`${profiles}\n${source}\nRuntimeController`, {
        Gio: {Settings, SettingsSchemaSource: {get_default: () => ({lookup: () => schema})}},
        GLib: {build_filenamev: parts => parts.join('/'), file_test: () => false, FileTest: {IS_REGULAR: 1}},
        DockRuntime: stub, TaskbarRuntime: stub, NativePanelOpacityIntegration: stub,
        ShellPopoverThemeIntegration: stub, StartupOverviewIntegration: stub, RegionUpdateWatchdog: stub,
        console: {info() {}, warn() {}, error: e => { throw e; }},
    });
    const controller = new Controller({});
    controller.enable();
    await controller._syncPromise;
    assert.ok(connected.includes('changed::dock-icon-size-overrides'));
    assert.ok(connected.includes('changed::dock-scroll-overrides'));

    // Back-compat: when dock-icon-size-overrides is unset, falls back to dock-size-overrides.
    overrides['dock-size-overrides'] = {BigGnome: 54};
    controller._queueSync();
    await controller._syncPromise;
    let last = activations.at(-1);
    assert.equal(last[6], 54);
    assert.equal(last[10], 54);
    assert.equal(last[11], false);

    // Decoupled overrides.
    overrides['dock-icon-size-overrides'] = {BigGnome: 36};
    overrides['dock-scroll-overrides'] = {BigGnome: true};
    controller._queueSync();
    await controller._syncPromise;
    last = activations.at(-1);
    assert.equal(last[6], 54);
    assert.equal(last[10], 36);
    assert.equal(last[11], true);
    const diag = controller.diagnostics();
    assert.equal(diag.expected.dockSize, 54);
    assert.equal(diag.expected.iconSize, 36);
    assert.equal(diag.expected.dockScroll, true);
    controller.disable();
});

console.log(`${checks} dock size, icon size, scroll, and opacity tests passed`);
