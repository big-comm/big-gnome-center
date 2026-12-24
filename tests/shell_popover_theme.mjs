// SPDX-License-Identifier: MIT
// Light popovers follow panels created after enable, without a periodic scan.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const file = new URL(
    '../usr/share/gnome-shell/extensions/layout-switcher-runtime@communitybig.org/shellPopoverThemeIntegration.js',
    import.meta.url);
const source = fs.readFileSync(file, 'utf8')
    .replace(/^import .*;$/gm, '').replace(/^export /gm, '');

let nextId = 0;
class Emitter {
    constructor(name) {
        this.name = name;
        this.signals = new Map();
        this.classes = new Set();
        this.children = [];
    }

    connect(signal, callback) { this.signals.set(++nextId, {signal, callback}); return nextId; }
    disconnect(id) {
        if (this.disposed)
            throw new Error(`${this.name} has been already disposed`);
        this.signals.delete(id);
    }

    emit(signal, ...args) {
        for (const {signal: name, callback} of [...this.signals.values()])
            if (name === signal) callback(this, ...args);
    }

    get_children() { return [...this.children]; }
    get_style_class_name() { return [...this.classes].join(' '); }
    add_style_class_name(name) { this.classes.add(name); }
    remove_style_class_name(name) { this.classes.delete(name); }
    has_style_class_name(name) { return this.classes.has(name); }
}

function panel(name) {
    const quickSettings = new Emitter(`${name}-quick-settings`);
    const dateMenu = new Emitter(`${name}-date-menu`);
    return {quickSettings, dateMenu, statusArea: {
        quickSettings: {menu: {actor: quickSettings}},
        dateMenu: {menu: {actor: dateMenu, box: null}},
    }};
}

const idles = new Map();
const periodic = [];
const GLib = {
    PRIORITY_DEFAULT: 0,
    PRIORITY_DEFAULT_IDLE: 200,
    SOURCE_REMOVE: false,
    idle_add(_priority, callback) { idles.set(++nextId, callback); return nextId; },
    timeout_add(_priority, interval) { periodic.push(interval); return ++nextId; },
    timeout_add_seconds(_priority, seconds) { periodic.push(seconds * 1000); return ++nextId; },
    source_remove(id) { idles.delete(id); },
};
const settle = () => {
    for (const [id, callback] of [...idles]) {
        idles.delete(id);
        callback();
    }
};
class Settings extends Emitter {
    get_string() { return 'default'; }
}
const primary = panel('primary');
const Main = {uiGroup: new Emitter('ui-group'), panel: primary, messageTray: null};
const shellGlobal = {};
const Integration = vm.runInNewContext(`${source}\n;ShellPopoverThemeIntegration`, {
    Gio: {Settings}, GLib, Main, global: shellGlobal, console,
});
const LIGHT = 'layout-switcher-light-quick-settings';

const integration = new Integration();
integration.enable();
integration.apply('BigGnome');
assert(primary.quickSettings.has_style_class_name(LIGHT));
assert.deepEqual(periodic, [], 'no periodic scan');

// The taskbar sets its emitter, adds its chrome, then creates panels.
const taskbar = new Emitter('taskbar');
taskbar.panels = [];
shellGlobal.dashToPanel = taskbar;
Main.uiGroup.emit('child-added', new Emitter('clip-container'));
assert.equal(idles.size, 1, 'new chrome queues one refresh');
settle();
const second = panel('second');
taskbar.panels = [second];
taskbar.emit('panels-created');
assert.equal(idles.size, 1, 'recreated panels queue one refresh');
settle();
assert(second.quickSettings.has_style_class_name(LIGHT));
assert(second.dateMenu.has_style_class_name('layout-switcher-light-date-menu'));

// Disable releases every signal and the classes it added.
integration.destroy();
assert.equal(Main.uiGroup.signals.size, 0);
assert.equal(taskbar.signals.size, 0);
assert(!second.quickSettings.has_style_class_name(LIGHT));

// Logout disposes the stage with the runtime still enabled: the stage
// signals go while it lives, and later changes refresh nothing.
const bannerBin = new Emitter('banner-bin');
Main.messageTray = {_bannerBin: bannerBin};
const again = new Integration();
again.enable();
again.apply('BigGnome');
const refreshes = again.diagnostics().refreshCount;
Main.uiGroup.emit('destroy');
for (const emitter of [Main.uiGroup, bannerBin, taskbar])
    assert.equal(emitter.signals.size, 0, `${emitter.name} keeps a handler`);
Main.uiGroup.disposed = bannerBin.disposed = true;
Main.uiGroup.emit('child-removed', new Emitter('panel-box'));
settle();
assert.equal(again.diagnostics().refreshCount, refreshes);
again.destroy();

console.log('shell popover theme signals passed');
