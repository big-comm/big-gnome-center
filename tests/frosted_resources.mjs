import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {pathToFileURL} from 'node:url';

const root = process.env.BGC_FROSTED_DIRECTORY
    ? pathToFileURL(`${process.env.BGC_FROSTED_DIRECTORY}/`)
    : new URL('../usr/share/gnome-shell/extensions/frosted-glass@communitybig.org/', import.meta.url);
function load(file, name, context) {
    const source = fs.readFileSync(new URL(file, root), 'utf8')
        .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
    return vm.runInNewContext(`${source}\n;${name}`, {console: {warn() {}, debug() {}}, ...context});
}
function actors() {
    const all = [], managers = [], failures = new Set(), timers = new Map(), periodic = [];
    let id = 0;
    function hit(name) { if (failures.has(name)) throw new Error(name); }
    class Actor {
        constructor(props = {}) {
            Object.assign(this, {visible: true, mapped: true, width: 80, height: 40,
                opacity: 255, parent: null, style: null}, props);
            this.children = []; this.signals = new Map(); this.classes = new Set(); this.effects = new Set();
            all.push(this);
        }
        connect(signal, callback) { this.signals.set(++id, {signal, callback}); return id; }
        disconnect(id) { hit(`disconnect:${this.name}`); this.signals.delete(id); }
        emit(signal, ...args) {
            for (const [id, record] of [...this.signals])
                if (record.signal === signal && this.signals.has(id)) record.callback(this, ...args);
        }
        get_parent() { return this.parent; }
        get_children() { return [...this.children]; }
        add_child(actor) {
            hit('add-child'); this.children.push(actor); actor.parent = this;
            this.emit('child-added', actor);
        }
        remove_child(actor) {
            hit('remove-child'); this.children = this.children.filter(a => a !== actor); actor.parent = null;
            this.emit('child-removed', actor);
        }
        destroy() {
            hit(`destroy:${this.name}`);
            if (this.destroyed) return;
            this.destroyed = true; this.emit('destroy');
            for (const child of [...this.children]) child.destroy();
            this.parent?.remove_child(this); this.effects.clear(); this.signals.clear();
        }
        get_style() { return this.style; }
        set_style(value) { hit(`style:${this.name}`); this.style = value; this.emit('style-changed'); }
        has_style_class_name(name) { return this.classes.has(name); }
        add_style_class_name(name) { this.classes.add(name); }
        remove_style_class_name(name) { hit(`class:${this.name}`); this.classes.delete(name); }
        get_style_class_name() { return [...this.classes].join(' '); }
        hide() { this.visible = false; }
        get_transformed_position() { return [0, 0]; }
        get_transformed_size() { return [this.width, this.height]; }
        get_paint_opacity() { return this.opacity; }
        set_translation(x, y) { this.translation = [x, y]; }
        set_size(width, height) { this.width = width; this.height = height; }
        set_position() {} set_clip() {} remove_clip() {} set_child_below_sibling() {}
        add_effect_with_name(name, effect) { hit(`effect:${name}`); this.effects.add(effect); }
        add_effect(effect) { this.effects.add(effect); }
        remove_effect(effect) { this.effects.delete(effect); }
    }
    class Effect { queue_repaint() {} }
    const group = new Actor({name: 'group'});
    const monitor = {index: 0, x: 0, y: 0, width: 1280, height: 800};
    const Main = {uiGroup: group, layoutManager: new Actor({name: 'layout-manager', uiGroup: group,
        modalDialogGroup: new Actor({name: 'modal-group'}), primaryMonitor: monitor, monitors: [monitor],
        findMonitorForActor: () => monitor})};
    const laters = new Map();
    const compositor = {get_laters: () => ({
        add(_type, cb) { laters.set(++id, cb); return id; },
        remove(id) { laters.delete(id); },
    })};
    const shellGlobal = {stage: {}, compositor};
    const context = {Main, global: shellGlobal, Clutter: {}, Meta: {LaterType: {BEFORE_REDRAW: 1}},
        GLib: {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
            idle_add(_p, cb) { timers.set(++id, cb); return id; },
            timeout_add(_p, interval, cb) { periodic.push(interval); timers.set(++id, cb); return id; },
            timeout_add_seconds(_p, seconds, cb) { periodic.push(seconds * 1000); timers.set(++id, cb); return id; },
            source_remove(id) { hit('source-remove'); timers.delete(id); }},
        St: {Widget: Actor, Corner: {TOPLEFT: 0}, ThemeContext: {get_for_stage: () => ({scale_factor: 1})}},
        Shell: {BlurEffect: Effect, BlurMode: {ACTOR: 0}}, RoundedCornersEffect: Effect,
        createBackgroundEffect() { hit('effect-new'); return new Effect(); },
        createRedrawGuard() { const e = new Effect(); e.redrawGuard = true; return e; },
        overscanWallpapers: load('wallpaperOverscan.js', 'overscanWallpapers', {}),
        attachBlurRepaint(actor, getEffect) { const e = {getEffect}; actor.add_effect(e); return e; },
        Background: {BackgroundManager: class {
            constructor() { managers.push(this); }
            destroy() { hit('manager-destroy'); this.destroyed = true; }
        }},
    };
    const Surface = load('shellBlurSurface.js', 'ShellBlurSurface', context);
    const Surfaces = load('shellSurfaces.js', 'ShellSurfaces', {...context, ShellBlurSurface: Surface,
        OVERLAY_NAME_PREFIX: load('shellBlurSurface.js', 'OVERLAY_NAME_PREFIX', context)});
    function surface(kind = 'dash-to-dock') {
        const pointer = new Actor({name: 'pointer', style: 'pointer-original;'});
        pointer.classes.add('popup-menu-boxpointer');
        pointer._border = new Actor({name: 'border'});
        group.add_child(pointer); pointer.add_child(pointer._border);
        const actor = new Actor({name: 'target', style: 'target-original;'});
        pointer.add_child(actor);
        actor.panel = new Actor({name: 'content', style: 'content-original;'});
        actor.add_child(actor.panel);
        const s = new Surface(actor, {kind, cornerRadius: 12});
        return {s, actor, pointer, border: pointer._border, content: actor.panel};
    }
    const config = {enabled: true, mode: 'dynamic', radius: 30, brightness: 0.9, tintOpacity: 0.1, lightMode: false};
    // Runs queued idle refreshes the way the main loop would.
    function settle() {
        for (let round = 0; timers.size && round < 10; round++) {
            for (const [timer, callback] of [...timers]) {
                timers.delete(timer);
                callback();
            }
        }
        assert.equal(timers.size, 0, 'refreshes keep queueing more refreshes');
    }
    return {Actor, Surface, Surfaces, surface, config, all, managers, failures, timers, periodic, laters,
        group, Main, shellGlobal, settle};
}

const cases = [];
const test = (group, name, run) => cases.push({group, name, run});
for (const kind of ['panel', 'dash-to-panel', 'dash-to-dock', 'quick-settings', 'date-menu']) {
    test('styles', `untouched ${kind} styles survive destroy before first update`, () => {
        const h = actors(), f = h.surface(kind);
        f.s.destroy();
        assert.equal(f.actor.style, 'target-original;');
        assert.equal(f.content.style, 'content-original;');
        assert.equal(f.pointer.style, 'pointer-original;');
    });
}
test('styles', 'external target, pointer and border changes survive disable', () => {
    const h = actors(), f = h.surface('quick-settings');
    f.s.update(h.config);
    f.actor.style = 'external-target;'; f.pointer.style = 'external-pointer;'; f.border.visible = true;
    f.s.destroy();
    assert.equal(f.actor.style, 'external-target;'); assert.equal(f.pointer.style, 'external-pointer;');
    assert.equal(f.border.visible, true);
});
test('styles', 'one failed style restore does not stop independent actors', () => {
    const h = actors(), f = h.surface('quick-settings'); f.s.update(h.config);
    h.failures.add('style:target'); f.s.destroy();
    assert.equal(f.pointer.style, 'pointer-original;'); assert.equal(f.border.visible, true);
    assert(!h.group.children.some(a => a.name?.startsWith('frosted-glass-')));
});
test('styles', 'external panel styles become the restoration baseline', () => {
    const h = actors(), f = h.surface('dash-to-panel'); f.s.update(h.config);
    f.actor.set_style('external-panel;'); f.content.set_style('external-content;');
    f.s.destroy();
    assert.equal(f.actor.style, 'external-panel;'); assert.equal(f.content.style, 'external-content;');
});
test('styles', 'owned style signals do not reenter their writers', () => {
    const h = actors(), f = h.surface('panel');
    let depth = 0, maximumDepth = 0;
    const emitBeforeCommit = action => value => {
        depth++;
        maximumDepth = Math.max(maximumDepth, depth);
        f.actor.emit('style-changed');
        action(value);
        depth--;
    };
    f.actor.set_style = emitBeforeCommit(value => {
        f.actor.style = value;
    });
    f.actor.add_style_class_name = emitBeforeCommit(name => {
        f.actor.classes.add(name);
    });
    f.s.update(h.config);
    assert.equal(maximumDepth, 1);
    assert(f.actor.style.includes('background-color: transparent'));
    f.s.destroy();
});
test('styles', 'preexisting material classes survive destroy', () => {
    const h = actors(), f = h.surface();
    f.actor.classes.add('frosted-glass-shell-surface'); f.actor.classes.add('frosted-glass-light');
    f.s.update({...h.config, lightMode: true}); f.s.destroy();
    assert(f.actor.classes.has('frosted-glass-shell-surface')); assert(f.actor.classes.has('frosted-glass-light'));
});
test('styles', 'target destruction still restores surviving pointer', () => {
    const h = actors(), f = h.surface('quick-settings'); f.s.update(h.config); f.actor.destroy();
    assert.equal(f.pointer.style, 'pointer-original;'); assert.equal(f.border.visible, true);
});

test('resources', 'constructor failure disconnects already acquired signals', () => {
    const h = actors(), actor = new h.Actor({name: 'partial'});
    actor.get_parent = () => { throw new Error('parent'); };
    assert.throws(() => new h.Surface(actor, {kind: 'panel'}));
    assert.equal(actor.signals.size, 0);
});
test('resources', 'failed overlay construction releases all partial resources', () => {
    const h = actors(), f = h.surface(); h.failures.add('effect-new');
    assert.throws(() => f.s.update(h.config));
    assert(!f.s._overlay); assert(!h.group.children.some(a => a.name?.startsWith('frosted-glass-')));
    h.failures.clear(); f.s.update(h.config); assert(f.s._effect); f.s.destroy();
});
for (const mode of ['static', 'dynamic']) {
    test('resources', `failed ${mode} effect attachment destroys orphan widgets`, () => {
        const h = actors(), f = h.surface(), before = h.all.length;
        h.failures.add('effect:communitybig-frosted-glass-shell');
        assert.throws(() => f.s.update({...h.config, mode}));
        assert(h.all.slice(before).every(actor => actor.destroyed));
        assert(!f.s._overlay && !f.s._wallpaper); f.s.destroy();
    });
}
test('resources', 'failure after wallpaper creation releases its manager', () => {
    const h = actors(), f = h.surface(), before = h.all.length;
    f.s._ensureStacking = () => { throw new Error('stack'); };
    assert.throws(() => f.s.update({...h.config, mode: 'static'}));
    assert(h.managers.every(manager => manager.destroyed));
    assert(h.all.slice(before).every(actor => actor.destroyed)); f.s.destroy();
});
test('resources', 'retired overlay callback cannot clear a replacement', () => {
    const h = actors(), f = h.surface(); f.s.update(h.config);
    const previous = f.s._overlay;
    const callback = [...previous.signals.values()].find(r => r.signal === 'destroy').callback;
    f.s.update({...h.config, mode: 'static'});
    const current = f.s._overlay, effect = f.s._effect;
    callback(previous);
    assert.equal(f.s._overlay, current); assert.equal(f.s._effect, effect); f.s.destroy();
});
test('resources', 'external overlay destruction retires wallpaper manager', () => {
    const h = actors(), f = h.surface(); f.s.update({...h.config, mode: 'static'});
    const manager = f.s._manager; f.s._overlay.destroy();
    assert(manager.destroyed); assert(!f.s._manager); f.s.destroy();
});
test('resources', 'failed parent detach still destroys overlay', () => {
    const h = actors(), f = h.surface(); f.s.update(h.config);
    const overlay = f.s._overlay; h.failures.add('remove-child'); f.s.destroy();
    assert(overlay.destroyed);
});
test('resources', 'dynamic blur does not install a perpetual repaint effect', () => {
    const h = actors(), f = h.surface(); f.s.update(h.config);
    assert.equal(f.s._paintSignal, undefined); f.s.destroy();
});
test('resources', 'popup scale animation moves the blur with the menu', () => {
    const h = actors(), f = h.surface('date-menu'); f.s.update(h.config);
    let synced = 0;
    f.s._overlay.set_size = () => { synced++; };
    for (const signal of ['notify::scale-x', 'notify::scale-y']) {
        assert([...f.pointer.signals.values()].some(r => r.signal === signal), signal);
        f.pointer.emit(signal);
    }
    assert.equal(synced, 2); f.s.destroy();
});
test('resources', 'allocation changes move the blur at once and resize it before the next layout', () => {
    const h = actors(), f = h.surface('notification-banner'); f.s.update(h.config);
    // Reported during the stage layout: a move needs no layout.
    f.actor.get_transformed_position = () => [30, 50];
    f.actor.emit('notify::allocation');
    assert.deepEqual(f.s._overlay.translation, [30, 50]); assert.equal(h.laters.size, 0);
    // A resize there would leave the overlay unallocated.
    f.actor.width = 120;
    for (let i = 0; i < 3; i++) f.actor.emit('notify::allocation');
    assert.equal(f.s._overlay.width, 80); assert.equal(h.laters.size, 1);
    const [[id, later]] = [...h.laters]; h.laters.delete(id);
    assert.equal(later(), false); assert.equal(f.s._overlay.width, 120);
    f.actor.width = 90; f.actor.emit('notify::allocation'); assert.equal(h.laters.size, 1);
    f.s.destroy(); assert.equal(h.laters.size, 0, 'destroy drops the pending later');
});
for (const [kind, estimate] of [['panel', 80], ['notification-banner', 88]]) {
    test('resources', `${kind} glass drops the size its target only requested`, () => {
        // Clutter reports the requested size, margins included, until the
        // layout runs, and no allocation change when it gives the old size.
        const h = actors(), f = h.surface(kind); f.s.update(h.config);
        f.actor.has_allocation = () => false;
        f.actor.get_transformed_size = () => [88, 44];
        f.s._geometryChanged();
        assert.equal(f.s._overlay.width, estimate); assert.equal(h.laters.size, 1);
        f.actor.has_allocation = () => true;
        f.actor.get_transformed_size = () => [80, 40];
        const [[id, later]] = [...h.laters]; h.laters.delete(id); later();
        assert.equal(f.s._overlay.width, 80); assert.equal(f.s._overlay.height, 40);
        assert.equal(h.laters.size, 0, 'a finished layout ends the wait');
        // A hidden actor never gets one.
        f.actor.has_allocation = () => false; f.actor.mapped = false;
        f.s._geometryChanged();
        assert.equal(h.laters.size, 0); assert.equal(f.s._overlay.visible, false);
        f.s.destroy();
    });
}
test('resources', 'a banner leaving the tray takes no blur over the panel', () => {
    // The message tray clips banners to the area below a 30 px panel.
    const h = actors(), f = h.surface('notification-banner');
    f.pointer.clip_to_allocation = true;
    f.pointer.get_transformed_position = () => [0, 30];
    f.pointer.get_transformed_size = () => [1280, 500];
    let bannerY = 40, clip = null;
    f.actor.get_transformed_position = () => [100, bannerY];
    f.s.update(h.config);
    f.s._overlay.set_clip = (...rect) => { clip = rect; };
    f.s._overlay.remove_clip = () => { clip = null; };
    f.s._syncGeometry();
    assert.deepEqual(clip, [0, 0, 80, 40]);
    assert.equal(f.s._overlay.visible, true);
    bannerY = 10;  // sliding up: only the part below the panel remains
    f.s._syncGeometry();
    assert.deepEqual(clip, [0, 20, 80, 20]);
    // Mid-layout the tray reports a stale size; leave the overlay alone
    // and measure again before the next frame.
    h.laters.clear();
    f.pointer.has_allocation = () => false;
    f.pointer.get_transformed_size = () => [80, 40];
    bannerY = 5;
    f.s._syncGeometry();
    assert.deepEqual(clip, [0, 20, 80, 20]);
    assert.equal(f.s._overlay.visible, true);
    assert.equal(h.laters.size, 1);
    f.pointer.has_allocation = () => true;
    f.pointer.get_transformed_size = () => [1280, 500];
    const [[laterId, later]] = [...h.laters]; h.laters.delete(laterId);
    later();
    assert.deepEqual(clip, [0, 25, 80, 15]);
    bannerY = -30;  // wholly behind the panel
    f.s._syncGeometry();
    assert.equal(f.s._overlay.visible, false);
    // A new banner arrives before the empty tray is laid out again.
    f.pointer.get_transformed_size = () => [0, 0];
    bannerY = 40;
    f.s._syncGeometry();
    assert.equal(f.s._overlay.visible, true);
    assert.equal(clip, null);
    f.s.destroy();
});
test('resources', 'only dynamic blur repairs partial redraws', () => {
    const h = actors(), f = h.surface(); f.s.update(h.config);
    const overlay = f.s._overlay, guard = f.s._redrawGuard;
    assert(guard?.redrawGuard); assert(overlay.effects.has(guard));
    f.s.update({...h.config, mode: 'static'});
    assert.equal(f.s._redrawGuard, null); assert(!overlay.effects.has(guard));
    f.s.update(h.config); const next = f.s._overlay;
    assert(next.effects.has(f.s._redrawGuard)); f.s.destroy();
    assert(!next.effects.has(guard)); assert.equal(f.s._redrawGuard, null);
});
test('resources', 'mode changed while hidden is applied when mapped again', () => {
    const h = actors(), f = h.surface(); f.s.update(h.config);
    f.actor.mapped = false; f.s.update({...h.config, mode: 'static'});
    f.actor.mapped = true; f.actor.emit('notify::mapped');
    assert.equal(f.s._mode, 'static'); assert(f.s._manager); f.s.destroy();
});
test('resources', 'destroy releases all records after one cleanup failure', () => {
    const h = actors(), surfaces = new h.Surfaces(() => h.config);
    let retired = false;
    surfaces._records.set({}, {destroy() { throw new Error('first'); }});
    surfaces._records.set({}, {destroy() { retired = true; }});
    surfaces.destroy(); assert(retired); assert.equal(surfaces._records.size, 0);
});
test('resources', 'failed target setup does not prevent other surfaces', () => {
    const h = actors(), f = h.surface(), good = new h.Actor({name: 'good'});
    h.group.add_child(good); const surfaces = new h.Surfaces(() => h.config);
    surfaces._discover = () => new Map([[f.actor, 'panel'], [good, 'panel']]);
    const parent = f.actor.get_parent;
    let calls = 0;
    f.actor.get_parent = () => { if (++calls > 1) throw new Error('bad parent'); return parent.call(f.actor); };
    surfaces.refresh(); assert(surfaces._records.has(good)); assert(!surfaces._records.has(f.actor));
    surfaces.destroy(); f.s.destroy();
});
test('resources', 'a banner hidden by an open menu waits without redraws and returns with its glass', () => {
    const h = actors(), tray = new h.Actor({name: 'tray', clip_to_allocation: true}),
        bin = new h.Actor({name: 'banner-bin'}), banner = new h.Actor({name: 'banner'});
    h.group.add_child(tray); tray.add_child(bin);
    h.Main.messageTray = {_bannerBin: bin, _banner: banner};
    h.Main.panel = {};
    const surfaces = new h.Surfaces(() => ({...discovery(h), panelEnabled: false, calendarEnabled: true}));
    surfaces.enable(); bin.add_child(banner); h.settle(); surfaces.refresh(); h.laters.clear();
    const surface = surfaces._records.get(banner);
    assert.equal(surface._overlay.visible, true);
    tray.has_allocation = () => false; banner.has_allocation = () => false;
    banner.mapped = false; surface._geometryChanged();
    assert.equal(surface._overlay.visible, false);
    assert.equal(h.laters.size, 0, 'a hidden banner asks for no frame');
    surfaces.refresh();
    assert.equal(surfaces._records.get(banner), surface);
    assert.equal(h.laters.size, 0);
    tray.has_allocation = () => true; banner.has_allocation = () => true;
    banner.mapped = true; banner.emit('notify::mapped');
    for (const later of [...h.laters.values()]) later();
    assert.equal(surface._overlay.visible, true);
    surfaces.destroy(); delete h.Main.messageTray;
});
test('resources', 'a new banner is styled before its next frame, not when idle', () => {
    const h = actors(), bin = new h.Actor({name: 'banner-bin'});
    h.Main.messageTray = {_bannerBin: bin};
    const surfaces = new h.Surfaces(() => h.config);
    let discoveries = 0;
    surfaces._discover = () => { discoveries++; return new Map(); };
    surfaces.enable();
    const idle = h.timers.size, before = discoveries;
    bin.emit('child-added'); bin.emit('child-added');
    assert.equal(h.timers.size, idle, 'no idle refresh');
    assert.equal(h.laters.size, 1, 'one refresh before the next frame');
    const [[id, later]] = [...h.laters]; h.laters.delete(id);
    assert.equal(later(), false); assert.equal(discoveries, before + 1);
    bin.emit('child-removed'); assert.equal(h.laters.size, 1);
    surfaces.destroy();
    assert.equal(h.laters.size, 0, 'destroy drops the pending refresh');
    delete h.Main.messageTray;
});
test('resources', 'retired scan and refresh callbacks cannot recreate surfaces', () => {
    const h = actors(), surfaces = new h.Surfaces(() => h.config);
    let discoveries = 0;
    surfaces._discover = () => { discoveries++; return new Map(); };
    surfaces.enable(); surfaces._queueRefresh();
    const callbacks = [...h.timers.values()]; surfaces.destroy();
    const before = discoveries;
    callbacks.forEach(cb => cb()); surfaces.refresh(); surfaces._queueRefresh();
    assert.equal(discoveries, before); assert.equal(h.timers.size, 0);
});
test('resources', 'failed timer removal leaves retired callbacks inert', () => {
    const h = actors(), surfaces = new h.Surfaces(() => h.config);
    surfaces._discover = () => new Map(); surfaces.enable(); surfaces._queueRefresh();
    const callbacks = [...h.timers.values()]; h.failures.add('source-remove');
    surfaces.destroy();
    assert(callbacks.every(callback => callback() === false));
    assert.equal(surfaces._refreshId, 0);
});
test('styles', 'quick submenu classes retain external and preexisting styles', () => {
    const h = actors(), surfaces = new h.Surfaces(() => h.config), a = new h.Actor();
    a.classes.add('frosted-glass-quick-submenu'); a.classes.add('frosted-glass-light');
    surfaces._syncQuickSubmenus(new Set([a]), false);
    surfaces._syncQuickSubmenus(new Set(), false);
    assert(a.classes.has('frosted-glass-quick-submenu')); assert(a.classes.has('frosted-glass-light'));
    const b = new h.Actor(); surfaces._syncQuickSubmenus(new Set([b]), true);
    b.classes.delete('frosted-glass-light'); surfaces.destroy();
    assert(!b.classes.has('frosted-glass-light')); assert(!b.classes.has('frosted-glass-quick-submenu'));
});

test('material', 'an unchanged update neither restyles the tint nor repaints the blur', () => {
    const h = actors(), f = h.surface();
    f.s.update(h.config);
    let styles = 0, repaints = 0;
    const tint = f.s._tint, setStyle = tint.set_style.bind(tint);
    tint.set_style = value => { styles++; setStyle(value); };
    f.s._effect.queue_repaint = () => { repaints++; };
    for (let i = 0; i < 3; i++) f.s.update({...h.config});
    assert.equal(styles, 0); assert.equal(repaints, 0);
    f.s.update({...h.config, tintOpacity: 0.2});
    assert.equal(styles, 1); assert.equal(repaints, 1);
    f.s.destroy();
});
test('material', 'a layout class on the target reshapes its glass before the next frame', () => {
    const h = actors(), f = h.surface('panel');
    f.s.update(h.config);
    assert(f.s._tint.style.includes('border: 1px solid'));
    f.actor.classes.add('layout-switcher-minimal-panel');
    f.actor.emit('style-changed');
    assert.equal(h.laters.size, 1);
    const [[laterId, later]] = [...h.laters]; h.laters.delete(laterId); later();
    assert(f.s._tint.style.includes('border: none'));
    assert(f.s._tint.style.includes('border-radius: 0px'));
    f.s.destroy();
});

// Every kind of shell surface, all enabled; quick settings and the calendar
// read Main.panel, which these tests add only where they need it.
const discovery = h => ({...h.config, panelEnabled: true, dockEnabled: true, layoutMenusEnabled: true,
    quickSettingsEnabled: false, calendarEnabled: false, systemDialogsEnabled: true});
function dock(h) {
    const container = new h.Actor({name: 'dashtodockContainer'});
    const background = new h.Actor({name: 'dash-background'});
    background.classes.add('dash-background');
    container.add_child(background);
    return {container, background};
}
test('signals', 'enabled glass keeps no periodic timer at rest', () => {
    const h = actors(), surfaces = new h.Surfaces(() => discovery(h));
    surfaces.enable(); h.settle();
    assert.deepEqual(h.periodic, []);
    assert.equal(h.laters.size, 0);
    surfaces.destroy();
});
test('signals', 'a dock added to the stage gets the glass, and its overlay is no news', () => {
    const h = actors(), surfaces = new h.Surfaces(() => discovery(h));
    surfaces.enable(); h.settle();
    const {container, background} = dock(h);
    h.group.add_child(container);
    assert.equal(h.timers.size, 1, 'one refresh queued');
    h.settle();
    assert(surfaces._records.has(background));
    assert(h.group.children.some(actor => actor.name === 'frosted-glass-dash-to-dock'));
    container.destroy();
    h.settle();
    assert(!surfaces._records.has(background), 'the destroyed dock is forgotten');
    surfaces.destroy();
});
test('signals', 'a layout menu added to the stage gets the glass', () => {
    const h = actors(), surfaces = new h.Surfaces(() => discovery(h));
    surfaces.enable(); h.settle();
    const menu = new h.Actor({name: 'menu'}), content = new h.Actor({name: 'content'});
    menu.classes.add('community-menu'); content.classes.add('popup-menu-content');
    menu.add_child(content);
    h.group.add_child(menu); h.settle();
    assert(surfaces._records.has(content));
    surfaces.destroy();
});
test('signals', 'taskbar panels created again get the glass', () => {
    const h = actors(), surfaces = new h.Surfaces(() => discovery(h));
    const taskbar = new h.Actor({name: 'taskbar'});
    taskbar.panels = [];
    h.shellGlobal.dashToPanel = taskbar;
    const clip = new h.Actor({name: 'clip'});
    h.group.add_child(clip);
    surfaces.enable(); h.settle();
    // Panels move into chrome that is already on the stage.
    const panel = new h.Actor({name: 'dash-to-panel'});
    clip.add_child(panel);
    taskbar.panels = [panel];
    taskbar.emit('panels-created');
    assert.equal(h.timers.size, 1);
    h.settle();
    assert(surfaces._records.has(panel));
    // A new taskbar replaces the emitter; the old one is released.
    const next = new h.Actor({name: 'next-taskbar'});
    next.panels = [panel];
    h.shellGlobal.dashToPanel = next;
    h.group.add_child(new h.Actor({name: 'chrome'})); h.settle();
    assert.equal([...taskbar.signals.values()].filter(r => r.signal === 'panels-created').length, 0);
    next.emit('panels-created');
    assert.equal(h.timers.size, 1);
    surfaces.destroy();
    assert.equal(next.signals.size, 0);
    delete h.shellGlobal.dashToPanel;
});
test('signals', 'a quick toggle added later gets the submenu glass', () => {
    const h = actors();
    const box = new h.Actor({name: 'quick-settings-box'}), overlay = new h.Actor({name: 'qs-overlay'});
    box.classes.add('quick-settings');
    const menuActor = new h.Actor({name: 'qs-menu'});
    menuActor.add_child(box); menuActor.add_child(overlay);
    h.group.add_child(menuActor);
    h.Main.panel = new h.Actor({name: 'panel'});
    h.Main.panel.statusArea = {quickSettings: {menu: {actor: menuActor, _overlay: overlay}}};
    const surfaces = new h.Surfaces(() => ({...discovery(h), quickSettingsEnabled: true}));
    surfaces.enable(); h.settle();
    assert(surfaces._records.has(box));
    const submenu = new h.Actor({name: 'submenu'});
    submenu.classes.add('quick-toggle-menu');
    overlay.add_child(submenu);
    assert.equal(h.timers.size, 1);
    h.settle();
    assert(submenu.classes.has('frosted-glass-quick-submenu'));
    surfaces.destroy();
    assert(!submenu.classes.has('frosted-glass-quick-submenu'));
    assert.equal(overlay.signals.size, 0);
    delete h.Main.panel;
});
test('signals', 'a monitor change moves static glass to the new monitor', () => {
    const h = actors(), surfaces = new h.Surfaces(() => ({...discovery(h), mode: 'static'}));
    const {container, background} = dock(h);
    h.group.add_child(container);
    surfaces.enable(); h.settle();
    assert.equal(surfaces._records.get(background)._monitorIndex, 0);
    const second = {index: 1, x: 1280, y: 0, width: 1920, height: 1080};
    h.Main.layoutManager.monitors.push(second);
    h.Main.layoutManager.findMonitorForActor = () => second;
    h.Main.layoutManager.emit('monitors-changed');
    assert.equal(h.timers.size, 1);
    h.settle();
    assert.equal(surfaces._records.get(background)._monitorIndex, 1);
    surfaces.destroy();
});
test('signals', 'static glass takes the wallpaper of the monitor its target is laid out on', () => {
    const h = actors(), f = h.surface('date-menu');
    const second = {index: 1, x: 1280, y: 0, width: 1920, height: 1080};
    h.Main.layoutManager.monitors.push(second);
    h.Main.layoutManager.findMonitorForActor = actor =>
        h.Main.layoutManager.monitors[actor.get_transformed_position()[0] < 1280 ? 0 : 1];
    f.s.update({...h.config, mode: 'static'});
    assert.equal(f.s._monitorIndex, 0);
    f.actor.get_transformed_position = () => [1400, 30];
    f.actor.emit('notify::allocation');
    assert.equal(h.laters.size, 1);
    const [[id, later]] = [...h.laters]; h.laters.delete(id); later();
    assert.equal(f.s._monitorIndex, 1);
    assert.deepEqual(f.s._wallpaper.translation, [-120, -30]);
    f.actor.emit('notify::allocation');
    assert.equal(h.laters.size, 0, 'glass on the right monitor waits for nothing');
    f.s.destroy();
});
test('signals', 'a system dialog gets the glass', () => {
    const h = actors(), surfaces = new h.Surfaces(() => discovery(h));
    surfaces.enable(); h.settle();
    const dialog = new h.Actor({name: 'dialog'});
    dialog.classes.add('modal-dialog');
    h.Main.layoutManager.modalDialogGroup.add_child(dialog);
    h.settle();
    assert(surfaces._records.has(dialog));
    surfaces.destroy();
});
test('signals', 'disable releases every signal it watched', () => {
    const h = actors(), surfaces = new h.Surfaces(() => discovery(h));
    surfaces.enable(); h.settle();
    surfaces.destroy();
    for (const object of [h.group, h.Main.layoutManager, h.Main.layoutManager.modalDialogGroup])
        assert.equal(object.signals.size, 0, `${object.name} keeps a handler`);
    h.group.add_child(new h.Actor({name: 'late'}));
    assert.equal(h.timers.size, 0);
});
test('signals', 'logout releases the emitters that outlive the stage', () => {
    const h = actors(), surfaces = new h.Surfaces(() => discovery(h));
    h.shellGlobal.dashToPanel = Object.assign(new h.Actor({name: 'taskbar'}), {panels: []});
    surfaces.enable(); h.settle();
    h.group.emit('destroy');
    for (const object of [h.Main.layoutManager, h.shellGlobal.dashToPanel])
        assert.equal(object.signals.size, 0, `${object.name} keeps a handler`);
    surfaces.destroy();
});

function writer() {
    const processes = [];
    let spawnFailure = false, registrationFailure = false, waitFailure = false;
    const Styles = load('windowStyles.js', 'WindowStyles', {Gio: {
        SubprocessFlags: {STDERR_PIPE: 1}, Subprocess: {new(argv) {
            if (spawnFailure) throw new Error('spawn');
            const process = {argv, successful: true, stderr: '',
                communicate_utf8_async(_a, _b, callback) {
                    this.callback = callback;
                    if (registrationFailure) throw new Error('registration');
                },
                communicate_utf8_finish() { if (this.error) throw new Error('communication'); return [true, '', this.stderr]; },
                get_successful() { return this.successful; },
                force_exit() { this.stopped = true; this.successful = false; },
                wait_async(_cancel, callback) {
                    if (waitFailure) throw new Error('wait registration');
                    this.waitCallback = callback;
                },
                wait_finish() { if (this.waitError) throw new Error('wait'); },
                finishWait() { this.waitCallback(this, {}); },
                finish() { this.callback(this, {}); }};
            processes.push(process); return process;
        }},
    }});
    return {styles: new Styles('/test/helper.py'), processes, failSpawn: value => spawnFailure = value,
        failRegistration: value => registrationFailure = value, failWait: value => waitFailure = value};
}
for (const failure of ['exit', 'communication', 'spawn']) {
    test('writer', `${failure} failure retries only on a new request`, () => {
        const h = writer(), w = h.styles;
        if (failure === 'spawn') h.failSpawn(true);
        w.refresh(true, 40);
        if (failure !== 'spawn') {
            h.processes[0].successful = false;
            h.processes[0].error = failure === 'communication';
            h.processes[0].finish();
            if (failure === 'communication') h.processes[0].finishWait();
        }
        assert.equal(w._applied, null);
        assert.equal(h.processes.length, failure === 'spawn' ? 0 : 1, 'unbounded retry');
        h.failSpawn(false); w.refresh(true, 40);
        assert.equal(h.processes.length, failure === 'spawn' ? 1 : 2);
        h.processes.at(-1).finish();
        assert.equal(w._applied, JSON.stringify([true, 40, false]));
        w.refresh(true, 40); assert.equal(h.processes.length, failure === 'spawn' ? 1 : 2);
    });
}
test('writer', 'failed partial request invalidates previous success', () => {
    const h = writer(), w = h.styles;
    w.refresh(false); h.processes[0].finish();
    w.refresh(true); h.processes[1].successful = false; h.processes[1].finish();
    assert.equal(w._applied, null);
    w.destroy(); assert.equal(h.processes.length, 3); h.processes[2].finish();
});
test('writer', 'communication failure holds final disable until confirmed exit', () => {
    const h = writer(), w = h.styles;
    w.refresh(true); h.processes[0].error = true; h.processes[0].finish();
    w.destroy(); assert(w._busy); assert.equal(h.processes.length, 1);
    h.processes[0].finishWait(); assert.equal(h.processes.length, 2);
    assert(!h.processes[1].argv.includes('--enable'));
    h.processes[1].finish(); assert.equal(w._applied, JSON.stringify([false, 37, false]));
});
test('writer', 'final disable stays serialized behind failed enable', () => {
    const h = writer(), w = h.styles;
    w.refresh(true, 40); w.refresh(true, 65); w.destroy();
    assert.equal(h.processes.length, 1);
    h.processes[0].successful = false; h.processes[0].finish();
    assert.equal(h.processes.length, 2); assert(!h.processes[1].argv.includes('--enable'));
    h.processes[1].finish(); assert.equal(w._applied, JSON.stringify([false, 37, false]));
});
test('writer', 'latest explicit refresh during a failed request retries once', () => {
    const h = writer(), w = h.styles;
    w.refresh(true); for (let i = 0; i < 20; i++) w.refresh(true);
    h.processes[0].successful = false; h.processes[0].finish();
    assert.equal(h.processes.length, 2);
    h.processes[1].successful = false; h.processes[1].finish();
    assert.equal(h.processes.length, 2);
});
test('writer', 'spawned writer stays owned after communication registration fails', () => {
    const h = writer(), w = h.styles; h.failRegistration(true);
    w.refresh(true); assert(w._busy); assert(h.processes[0].stopped);
    h.failRegistration(false); w.destroy(); assert.equal(h.processes.length, 1);
    h.processes[0].finishWait(); assert.equal(h.processes.length, 2);
    h.processes[0].finish(); assert(w._busy, 'old completion released the new writer');
    h.processes[1].finish(); assert.equal(w._applied, JSON.stringify([false, 37, false]));
});
test('writer', 'failed exit observer is retried without starting concurrent writers', () => {
    const h = writer(), w = h.styles; h.failRegistration(true); h.failWait(true);
    w.refresh(true); assert(w._busy); assert(w._waitRetry);
    h.failRegistration(false); h.failWait(false); w.destroy();
    assert.equal(h.processes.length, 1); h.processes[0].finishWait();
    assert.equal(h.processes.length, 2); h.processes[1].finish();
});
test('writer', 'stderr warning on successful exit does not force a retry', () => {
    const h = writer(), w = h.styles; w.refresh(true);
    h.processes[0].stderr = 'diagnostic'; h.processes[0].finish(); w.refresh(true);
    assert.equal(h.processes.length, 1); assert.equal(w._applied, JSON.stringify([true, 37, false]));
});
test('resources', 'blurred wallpapers stay one pixel past their container', () => {
    const overscan = load('wallpaperOverscan.js', 'overscanWallpapers', {});
    const placed = new Map();
    const child = name => ({
        set_position(x, y) { placed.set(name, [x, y, ...(placed.get(name)?.slice(2) ?? [])]); },
        set_size(w, h) { placed.set(name, [...placed.get(name).slice(0, 2), w, h]); },
    });
    const signals = {}, children = [child('old')];
    const container = {width: 1920, height: 1080, get_children: () => children,
        connect(signal, callback) { signals[signal] = callback; }};
    overscan(container);
    assert.deepEqual(placed.get('old'), [-1, -1, 1922, 1082]);
    // BackgroundManager swaps in a new actor when the wallpaper changes.
    signals['child-added'](container, child('new'));
    assert.deepEqual(placed.get('new'), [-1, -1, 1922, 1082]);
    container.width = 1280; signals['notify::width']();
    assert.deepEqual(placed.get('old'), [-1, -1, 1282, 1082]);
});
let passed = 0, failed = 0;
for (const item of cases) {
    if (process.argv[2] && item.group !== process.argv[2]) continue;
    try { item.run(); passed++; console.log(`PASS ${item.name}`); }
    catch (error) { failed++; console.error(`FAIL ${item.name}: ${error.stack}`); }
}
console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
