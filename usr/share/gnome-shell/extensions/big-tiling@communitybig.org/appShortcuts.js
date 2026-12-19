// SPDX-License-Identifier: GPL-3.0-or-later
//
// Keys that open apps, chosen in the Center. Each one opens its app, or goes
// to the app's window on the current workspace; pressed on its window, it
// opens another one.

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {validShortcuts, chooseAction} from './shortcutRules.js';

const MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;

export class AppShortcuts {
    constructor(settings, onMissing) {
        this._settings = settings;
        this._onMissing = onMissing;
        this._actions = new Map(); // grabbed action -> app id
    }

    enable() {
        global.display.connectObject('accelerator-activated',
            (_display, action) => this._onActivated(action), this);
        this._settings.connectObject('changed::app-shortcuts', () => this._grab(), this);
        this._grab();
    }

    disable() {
        this._settings.disconnectObject(this);
        global.display.disconnectObject(this);
        this._ungrab();
    }

    _grab() {
        this._ungrab();
        const raw = this._settings.get_value('app-shortcuts').deep_unpack();
        for (const [id, accel] of validShortcuts(raw)) {
            const action = global.display.grab_accelerator(accel, Meta.KeyBindingFlags.NONE);
            if (action === Meta.KeyBindingAction.NONE) {
                console.warn(`Big Tiling: ${accel} is already in use, ${id} has no shortcut`);
                continue;
            }
            Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), MODES);
            this._actions.set(action, id);
        }
    }

    _ungrab() {
        for (const action of this._actions.keys()) {
            global.display.ungrab_accelerator(action);
            Main.wm.allowKeybinding(Meta.external_binding_name_for_action(action), Shell.ActionMode.NONE);
        }
        this._actions.clear();
    }

    _onActivated(action) {
        const id = this._actions.get(action);
        if (id)
            this.open(id);
    }

    open(id) {
        const app = Shell.AppSystem.get_default().lookup_app(id);
        if (!app) {
            this._onMissing?.(id);
            return;
        }
        if (Main.overview.visible)
            Main.overview.hide();
        const ws = global.workspace_manager.get_active_workspace();
        // Most recently used first.
        const windows = app.get_windows().filter(w => !w.skip_taskbar);
        const here = windows.find(w => w.located_on_workspace(ws));
        const choice = chooseAction({
            starting: app.get_state() === Shell.AppState.STARTING,
            windows: windows.length,
            focused: windows.some(w => w.has_focus()),
            here: Boolean(here),
            canOpenNew: app.can_open_new_window(),
        });
        switch (choice) {
        case 'focus':
            Main.activateWindow(here);
            break;
        case 'new':
            app.open_new_window(-1);
            break;
        case 'launch':
        case 'activate':
            app.activate();
            break;
        }
        return choice;
    }
}
