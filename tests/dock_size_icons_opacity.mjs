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

    const zero = makeHarness({layout: 'BigGnome', overrides: {'dock-opacity-overrides': {BigGnome: 0}}});
    assert.equal(zero.ext._config().dockTintOpacity, 0);
    zero.ext.disable();

    const full = makeHarness({layout: 'BigGnome', overrides: {'dock-opacity-overrides': {BigGnome: 100}}});
    assert.equal(full.ext._config().dockTintOpacity, 1);
    full.ext.disable();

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

await test('ShellBlurSurface renders true 0% invisible, 50% frosted, and 100% solid opaque', async () => {
    const source = fs.readFileSync(new URL('shellBlurSurface.js', frostedRoot), 'utf8')
        .replace(/^import[\s\S]*?;$/gm, '').replaceAll('export ', '');
    class Widget {
        constructor(props = {}) {
            Object.assign(this, props);
            this.visible = true;
            this.opacity = 255;
            this.style = '';
            this.width = 200;
            this.height = 48;
            this.children = [];
            this.effects = new Set();
        }
        connect() { return 1; }
        disconnect() {}
        add_child(c) { this.children.push(c); }
        add_effect_with_name(n, e) { this.effects.add(e); }
        set_translation() {}
        set_size(w, h) { this.width = w; this.height = h; }
        set_clip() {}
        remove_clip() {}
        set_style(s) { this.style = s; }
        get_style() { return this.style; }
        get_parent() { return null; }
        get_transformed_position() { return [0, 0]; }
        get_transformed_size() { return [200, 48]; }
        has_style_class_name() { return false; }
        add_style_class_name() {}
        remove_style_class_name() {}
        destroy() {}
    }
    class Effect {
        constructor() { this.enabled = true; this.radius = 0; this.brightness = 1; this.repaints = 0; }
        queue_repaint() { this.repaints++; }
    }
    const actor = new Widget();
    actor.mapped = true;
    const ShellBlurSurface = vm.runInNewContext(`${source}\nShellBlurSurface`, {
        Clutter: {}, Meta: {}, Shell: {BlurMode: {ACTOR: 0}, BlurEffect: Effect},
        St: {Widget, Corner: {TOPLEFT: 0}, ThemeContext: {get_for_stage: () => ({scale_factor: 1})}},
        Background: {BackgroundManager: class { destroy() {} }},
        Main: {uiGroup: new Widget(), layoutManager: {monitors: [], primaryMonitor: null, findIndexForActor: () => -1, findMonitorForActor: () => null}},
        RoundedCornersEffect: class { constructor(r) { this.radius = r; } },
        createBackgroundEffect: () => new Effect(),
        createRedrawGuard: () => new Effect(),
        overscanWallpapers() {},
        global: {stage: {}, compositor: {get_laters: () => ({add: () => 0, remove() {}})}},
        console: {debug() {}, warn() {}},
    });
    const surface = new ShellBlurSurface(actor, {kind: 'dash-to-dock', cornerRadius: 20});
    const base = {enabled: true, mode: 'dynamic', radius: 27, brightness: 0.9, lightMode: false};

    // 0%: overlay hidden, effect & guard disabled, transparent tint
    surface.update({...base, tintOpacity: 0});
    assert.equal(surface._hiddenByOpacity, true);
    assert.equal(surface._overlay.visible, false);
    assert.equal(surface._effect.enabled, false);
    assert.equal(surface._effect.radius, 0);
    assert.equal(surface._redrawGuard.enabled, false);
    assert.ok(surface._tint.style.includes('background-color: transparent'));
    // Must stay hidden across geometry syncs
    surface._syncGeometry();
    assert.equal(surface._overlay.visible, false);

    // 50%: overlay visible, effect enabled, ramped blur & rgba tint
    surface.update({...base, tintOpacity: 0.5});
    assert.equal(surface._hiddenByOpacity, false);
    assert.equal(surface._overlay.visible, true);
    assert.equal(surface._effect.enabled, true);
    assert.equal(surface._effect.radius, 27);
    assert.equal(surface._redrawGuard.enabled, true);
    assert.ok(surface._tint.style.includes('rgba(24, 25, 31, 0.500)'));

    // 100%: overlay visible, effect & guard disabled, solid rgb tint
    surface.update({...base, tintOpacity: 1});
    assert.equal(surface._hiddenByOpacity, false);
    assert.equal(surface._overlay.visible, true);
    assert.equal(surface._effect.enabled, false);
    assert.equal(surface._effect.radius, 0);
    assert.equal(surface._effect.brightness, 1.0);
    assert.equal(surface._redrawGuard.enabled, false);
    assert.ok(surface._tint.style.includes('background-color: rgb(24, 25, 31)'));

    // Back to 0%: hides again cleanly
    surface.update({...base, tintOpacity: 0});
    assert.equal(surface._hiddenByOpacity, true);
    assert.equal(surface._overlay.visible, false);
    assert.equal(surface._effect.enabled, false);
    surface.destroy();
});

await test('ThemeManager skips Frosted docks and handles 0% transparent / 100% solid fallback', async () => {
    const source = fs.readFileSync(new URL('dock/theming.js', runtimeRoot), 'utf8')
        .replace(/^import[\s\S]*?;$/gm, '')
        .replace(/^const \{signals: Signals\} = imports;$/gm, '')
        .replace(/^Signals\.addSignalMethods.*$/gm, '')
        .replaceAll('export ', '');
    const styleWrites = [];
    let frosted = true;
    const dockSettings = {
        applyCustomTheme: false,
        transparencyMode: 1,
        customBackgroundColor: true,
        backgroundOpacity: 0.23,
    };
    const background = {
        has_style_class_name: name => frosted && name === 'frosted-glass-shell-surface',
        set_style: value => styleWrites.push(value),
        get_style: () => '',
    };
    const ThemeManager = vm.runInNewContext(`${source}\nThemeManager`, {
        Docking: {DockSurfaceManager: {settings: dockSettings}},
        Utils: {}, Clutter: {}, Cogl: {}, GObject: {}, Meta: {}, St: {}, Main: {},
    });
    const tm = Object.create(ThemeManager.prototype);
    tm._dash = {_background: background};
    tm._transparency = {disable() {}, enable() {}};
    tm._customizedBackground = 'rgba(24, 25, 31, 0.23)';

    tm._adjustTheme();
    assert.deepEqual(styleWrites, [], 'Frosted dock must not receive inline background styles');

    frosted = false;
    dockSettings.backgroundOpacity = 0;
    tm._adjustTheme();
    assert.ok(styleWrites.at(-1).includes('background-color: transparent'));
    assert.ok(styleWrites.at(-1).includes('box-shadow: none'));

    dockSettings.backgroundOpacity = 1;
    tm._customizedBackground = 'rgba(24, 25, 31, 1.0)';
    tm._adjustTheme();
    assert.ok(styleWrites.at(-1).includes('background-color:rgba(24, 25, 31, 1.0)'));
});

await test('computeCloneClip hides scrolled-out clones and clips edge-straddling clones', async () => {
    const source = fs.readFileSync(new URL('dockHoverEffects.js', runtimeRoot), 'utf8')
        .replace(/^import .*;$/gm, '').replaceAll('export ', '');
    const computeCloneClip = vm.runInNewContext(`${source}\ncomputeCloneClip`, {
        St: {Side: {TOP: 0, RIGHT: 1, BOTTOM: 2, LEFT: 3}},
        GLib: {}, Clutter: {}, Main: {}, console, global: {},
    });
    const scrollRect = {x: 100, y: 900, width: 500, height: 60};

    // Completely outside on left and right
    assert.equal(computeCloneClip({position: 2, x: 20, y: 905, width: 40, height: 40, scale: 1.5, scrollRect}).hidden, true);
    assert.equal(computeCloneClip({position: 2, x: 610, y: 905, width: 40, height: 40, scale: 1.5, scrollRect}).hidden, true);

    // Fully inside scroll view (no clip needed)
    assert.equal(computeCloneClip({position: 2, x: 300, y: 905, width: 40, height: 40, scale: 1.4, scrollRect}), null);

    // Magnified icon straddling right edge clips strictly at svEnd=600
    const rightClip = computeCloneClip({position: 2, x: 565, y: 905, width: 40, height: 40, scale: 1.5, scrollRect});
    assert.equal(rightClip.hidden, false);
    assert.equal(rightClip.x, 0);
    // pivotX = 20, center = 585, right edge local = 20 + (600 - 585) / 1.5 = 30
    assert.ok(Math.abs(rightClip.width - 30) < 0.001);
    assert.ok(rightClip.y < -100 && rightClip.height > 200, 'generous vertical room for magnification');

    // Magnified icon straddling left edge clips strictly at svStart=100
    const leftClip = computeCloneClip({position: 2, x: 95, y: 905, width: 40, height: 40, scale: 1.5, scrollRect});
    assert.equal(leftClip.hidden, false);
    // pivotX = 20, center = 115, left edge local = 20 + (100 - 115) / 1.5 = 10
    assert.ok(Math.abs(leftClip.x - 10) < 0.001);
    assert.ok(Math.abs(leftClip.width - 30) < 0.001);

    // Vertical dock off-screen & straddling bottom
    const vScroll = {x: 0, y: 100, width: 60, height: 400};
    assert.equal(computeCloneClip({position: 3, x: 5, y: 520, width: 40, height: 40, scale: 1.2, scrollRect: vScroll}).hidden, true);
    const bottomClip = computeCloneClip({position: 3, x: 5, y: 465, width: 40, height: 40, scale: 1.5, scrollRect: vScroll});
    assert.equal(bottomClip.hidden, false);
    assert.ok(Math.abs(bottomClip.height - 30) < 0.001);
});

await test('DockHoverEffects hides clones scrolled outside _scrollView and restores source', async () => {
    const source = fs.readFileSync(new URL('dockHoverEffects.js', runtimeRoot), 'utf8')
        .replace(/^import .*;$/gm, '').replaceAll('export ', '');
    const calls = [];
    const makeActor = (x, y, w, h) => ({
        visible: true,
        opacity: 255,
        icon: null,
        get_transformed_position: () => [x, y],
        get_transformed_size: () => [w, h],
        get_parent: () => null,
        connect: () => 1,
        disconnect() {},
    });
    const offscreen = makeActor(700, 905, 40, 40);
    const onscreen = makeActor(300, 905, 40, 40);
    const showApps = makeActor(650, 905, 40, 40);
    offscreen.icon = {};
    onscreen.icon = {};
    const clones = [];
    const Effects = vm.runInNewContext(`${source}\nDockHoverEffects`, {
        Clutter: {Clone: class {
            constructor() {
                this.visible = true;
                this.clip = null;
                clones.push(this);
            }
            set_position() {}
            set_size() {}
            set_pivot_point() {}
            set_clip(x, y, w, h) { this.clip = {x, y, w, h}; calls.push('set_clip'); }
            remove_clip() { this.clip = null; }
            show() { this.visible = true; }
            hide() { this.visible = false; }
            destroy() {}
        }},
        Main: {uiGroup: {add_child() {}}},
        GLib: {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false, SOURCE_CONTINUE: true, timeout_add: () => 1, source_remove() {}},
        St: {Side: {TOP: 0, RIGHT: 1, BOTTOM: 2, LEFT: 3}, ThemeContext: {get_for_stage: () => ({scale_factor: 1})}},
        global: {get_pointer: () => [320, 925], stage: {}},
        console: {warn() {}},
    });
    const fx = new Effects(() => true);
    fx.setEffect('magnify', 50);
    const dash = {
        _position: 2,
        iconSize: 40,
        _box: {get_children: () => [{child: offscreen}, {child: onscreen}]},
        showAppsButton: showApps,
        _scrollView: {get_transformed_position: () => [100, 900], get_transformed_size: () => [500, 60]},
        get_paint_visibility: () => true,
        get_transformed_position: () => [100, 900],
        get_transformed_size: () => [600, 60],
    };
    const record = {dash, suspended: false, states: new Map()};
    fx._records.set(dash, record);
    fx._tick(dash, record);

    const offState = record.states.get(offscreen);
    assert.equal(offState.scale, 1);
    assert.equal(offState.clone.visible, false);
    assert.equal(offscreen.opacity, 255);
});

await test('DockDash edgeScrollStep ramps quadratically and discrete wheel scrolls cleanly', async () => {
    const source = fs.readFileSync(new URL('dock/dash.js', runtimeRoot), 'utf8');
    const fnMatch = source.match(/export function edgeScrollStep[\s\S]*?\n\}/);
    assert.ok(fnMatch, 'edgeScrollStep not found');
    const edgeScrollStep = vm.runInNewContext(`${fnMatch[0].replace('export ', '')}\nedgeScrollStep`);

    // 1000 px container -> zone = 120 px
    assert.equal(edgeScrollStep(500, 0, 1000), 0);
    assert.equal(edgeScrollStep(-10, 0, 1000), 0);
    assert.equal(edgeScrollStep(1010, 0, 1000), 0);
    assert.equal(edgeScrollStep(0, 0, 1000), -16);
    assert.equal(edgeScrollStep(1000, 0, 1000), 16);
    const midLeft = edgeScrollStep(60, 0, 1000);
    assert.ok(midLeft < -2 && midLeft > -16, `midLeft=${midLeft}`);
    assert.equal(midLeft, -edgeScrollStep(940, 0, 1000));

    // Verify discrete wheel directions in _onScrollEvent
    const scrollMatch = source.match(/    _onScrollEvent\(actor, event\) \{[\s\S]*?\n    \}/);
    assert.ok(scrollMatch, '_onScrollEvent not found');
    let adjVal = 100;
    const adj = {lower: 0, upper: 500, page_size: 200, step_increment: 40, get_value: () => adjVal, set_value: v => { adjVal = v; }};
    const onScroll = vm.runInNewContext(`(function () { const o = {${scrollMatch[0].trim()}}; return o._onScrollEvent; })()`, {
        Docking: {DockSurfaceManager: {settings: {iconSizeFixed: true}}},
        Clutter: {
            EVENT_PROPAGATE: false,
            EVENT_STOP: true,
            ScrollDirection: {UP: 0, DOWN: 1, LEFT: 2, RIGHT: 3, SMOOTH: 4},
        },
    });
    const ctx = {_isHorizontal: true, _ensureItemVisibility() {}, _scrollAdjustment: () => adj};
    onScroll.call(ctx, null, {get_scroll_direction: () => 1}); // DOWN -> +40
    assert.equal(adjVal, 140);
    onScroll.call(ctx, null, {get_scroll_direction: () => 0}); // UP -> -40
    assert.equal(adjVal, 100);
    onScroll.call(ctx, null, {get_scroll_direction: () => 3}); // RIGHT -> +40
    assert.equal(adjVal, 140);
    onScroll.call(ctx, null, {get_scroll_direction: () => 2}); // LEFT -> -40
    assert.equal(adjVal, 100);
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
        const icon = {get_preferred_size: () => [0, 0, 24, 24], ensure_style() {}};
        const makeItem = () => {
            const iconObj = {child: icon, icon: {get_size: () => [24, 24]}, setIconSize() {}};
            return {
                child: {_delegate: {icon: iconObj}, icon: iconObj, get_preferred_size: () => [0, 0, 32, 32]},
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

    assert.equal(runFit({count: 42, maxWidth: 1728, iconSizeMax: 51}), 31);
    assert.equal(runFit({count: 42, maxWidth: 1728, iconSizeMax: 29}), 29);
    assert.equal(runFit({count: 42, maxWidth: 1728, iconSizeMax: 51, fixed: true}), 51);
});

await test('DockRuntime applies independent size, padding, length, scroll, and color-scheme fallback', async () => {
    const source = fs.readFileSync(new URL('dockRuntime.js', runtimeRoot), 'utf8')
        .replace(/^import .*;$/gm, '').replaceAll('export ', '');
    const written = {};
    const dockStyles = [];
    let colorScheme = 'prefer-dark';
    const Runtime = vm.runInNewContext(`${source}\nDockRuntime`, {
        Gio: {Settings: class { get_string() { return colorScheme; } }},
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
    rt._iconSize = 35;
    rt._dockPadding = 12;
    rt._dockLength = 75;
    rt._dockScroll = true;
    rt._manager = {_allDocks: [{
        _position: 2,
        dash: {_isHorizontal: true, _dashContainer: {set_style: s => dockStyles.push(s)}},
    }]};

    rt._applyOpacity(42);
    assert.equal(written['background-color'], 'rgb(24, 25, 31)');
    colorScheme = 'prefer-light';
    rt._applyOpacity(42);
    assert.equal(written['background-color'], 'rgb(247, 248, 252)');

    rt._applyIconSize(35);
    assert.equal(written['custom-theme-shrink'], true);
    assert.equal(written['icon-size-fixed'], true);
    assert.equal(written['dash-max-icon-size'], 35);
    assert.equal(written['height-fraction'], 0.75);
    assert.equal(dockStyles.at(-1), 'padding-top: 6px; padding-bottom: 6px;');

    // Vertical dock applies padding to left/right cross-axis.
    rt._manager._allDocks[0]._position = 3;
    rt._manager._allDocks[0].dash._isHorizontal = false;
    rt._dockPadding = 9;
    rt._applyDockPadding();
    assert.equal(dockStyles.at(-1), 'padding-left: 4px; padding-right: 5px;');

    // 0 px padding clears inline style.
    rt._dockPadding = 0;
    rt._applyDockPadding();
    assert.equal(dockStyles.at(-1), null);
});

await test('RuntimeController watches and resolves all 4 dock controls independently', async () => {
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
        connect(sig) { connected.push(sig); return connected.length; }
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
    assert.ok(connected.includes('changed::dock-size-overrides'));
    assert.ok(connected.includes('changed::dock-padding-overrides'));
    assert.ok(connected.includes('changed::dock-length-overrides'));
    assert.ok(connected.includes('changed::dock-scroll-overrides'));

    overrides['dock-size-overrides'] = {BigGnome: 48};
    overrides['dock-padding-overrides'] = {BigGnome: 14};
    overrides['dock-length-overrides'] = {BigGnome: 70};
    overrides['dock-scroll-overrides'] = {BigGnome: true};
    controller._queueSync();
    await controller._syncPromise;
    const last = activations.at(-1);
    assert.equal(last[6], 48);
    assert.equal(last[10], 14);
    assert.equal(last[11], 70);
    assert.equal(last[12], true);

    const diag = controller.diagnostics();
    assert.equal(diag.expected.iconSize, 48);
    assert.equal(diag.expected.dockPadding, 14);
    assert.equal(diag.expected.dockLength, 70);
    assert.equal(diag.expected.dockScroll, true);
    controller.disable();
});

console.log(`${checks} Round 2 dock tests passed`);
