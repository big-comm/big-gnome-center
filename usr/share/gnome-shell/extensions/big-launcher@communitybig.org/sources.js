// SPDX-License-Identifier: GPL-3.0-or-later
//
// What Big Launcher can find: installed apps (ordered by usage), open
// windows, system and desktop commands, and a calculator.

import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Screenshot from 'resource:///org/gnome/shell/ui/screenshot.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {positions, rank} from './matcher.js';
import {evaluate, format} from './calc.js';
import {accelLabel} from './labels.js';

const TILING_UUID = 'big-tiling@communitybig.org';
// Results kept for scrolling; the launcher shows a few lines of them.
const MAX_RESULTS = 200;
// Open windows shown among the most used apps when nothing is typed.
const WINDOWS_AT_REST = 1;

// The user's number locale as a BCP 47 tag ("pt_BR.UTF-8" -> "pt-BR").
function userLocale() {
    const name = GLib.get_language_names_with_category('LC_NUMERIC').find(n => /^[a-z]{2,3}(_[A-Z]{2})?$/.test(n.split(/[.@]/)[0]));
    return name ? name.split(/[.@]/)[0].replace('_', '-') : 'en';
}

// Search words in the user's language, from a translated "a;b;c" list.
const keywords = text => text.split(';').map(w => w.trim()).filter(Boolean);

function spawn(argv) {
    try {
        GLib.spawn_async(null, argv, null, GLib.SpawnFlags.SEARCH_PATH, null);
    } catch (e) {
        console.warn(`Big Launcher: could not run ${argv[0]}: ${e.message}`);
    }
}

export class Sources {
    constructor(settings, gettext) {
        this._settings = settings;
        this._ = gettext;
        this._apps = null;
        this._appSystem = Shell.AppSystem.get_default();
        this._usage = Shell.AppUsage.get_default();
        this._locale = userLocale();
        // What does not change while the launcher is open (see begin()).
        this._session = null;
    }

    enable() {
        this._appSystem.connectObject('installed-changed', () => {
            this._apps = null;
        }, this);
    }

    disable() {
        this._appSystem.disconnectObject(this);
        this._apps = null;
        this._session = null;
    }

    /**
     * The launcher opened: windows, commands and shortcuts are read once,
     * not on every key.
     */
    begin() {
        const tiling = this._tiling();
        this._session = {
            windows: this._windowItems(),
            commands: this._settings.get_boolean('show-commands') ? this._commands(tiling) : [],
            shortcuts: this._shortcuts(tiling),
        };
    }

    /** The launcher closed: let go of the windows it listed. */
    end() {
        this._session = null;
    }

    _current() {
        if (!this._session)
            this.begin();
        return this._session;
    }

    /** How many things the launcher can find right now (the "n/N" counter). */
    get total() {
        const {windows, commands} = this._current();
        return this._appItems().length + windows.length + commands.length;
    }

    /**
     * @param {string} query
     * @returns {object[]} items with name, icon/gicon, hint, highlight, activate(newWindow)
     */
    search(query) {
        const q = query.trim();
        const results = [];

        if (this._settings.get_boolean('show-calculator')) {
            const value = evaluate(q);
            if (value !== null) {
                const text = format(value, this._locale);
                results.push({
                    name: `= ${text}`,
                    iconName: 'accessories-calculator-symbolic',
                    hint: this._('enter copies'),
                    activate: () => St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text),
                });
            }
        }

        const {windows, commands} = this._current();
        if (!q) {
            const apps = this._mostUsed();
            return this._withShortcuts(results.concat(apps.slice(0, 5),
                windows.slice(0, WINDOWS_AT_REST), apps.slice(5)));
        }

        const pool = this._appItems().concat(windows, commands);
        const found = rank(q, pool, item => item, MAX_RESULTS - results.length)
            .map(item => ({...item, highlight: positions(q, item.name)}));
        return this._withShortcuts(results.concat(found));
    }

    // Big Tiling, when it is on: {extension, settings}, or null.
    _tiling() {
        try {
            const tiling = Main.extensionManager.lookup(TILING_UUID);
            if (tiling?.state !== ExtensionState.ACTIVE || !tiling.stateObj?.getSettings)
                return null;
            return {extension: tiling.stateObj, settings: tiling.stateObj.getSettings()};
        } catch {
            return null;
        }
    }

    /** A text setting of Big Tiling while it is on, or null. */
    tilingString(key) {
        return this._tilingValue(this._tiling(), key, (s, k) => s.get_string(k));
    }

    // A key of Big Tiling's settings. Reading a key a schema does not have
    // aborts GNOME Shell, and an older Big Tiling may lack it.
    _tilingValue(tiling, key, read) {
        try {
            return tiling?.settings.settings_schema.has_key(key) ? read(tiling.settings, key) : null;
        } catch {
            return null;
        }
    }

    _shortcuts(tiling) {
        return this._tilingValue(tiling, 'app-shortcuts', (s, k) => s.get_value(k).deep_unpack()) ?? {};
    }

    // Apps with a Big Tiling shortcut show its keys at the end of the line.
    _withShortcuts(items) {
        const {shortcuts} = this._current();
        return items.map(item => item.id && shortcuts[item.id]
            ? {...item, hint: accelLabel(shortcuts[item.id])} : item);
    }

    _mostUsed() {
        const items = this._appItems();
        const byId = new Map(items.map(i => [i.id, i]));
        const used = this._usage.get_most_used().map(app => byId.get(app.get_id())).filter(Boolean);
        const rest = items.filter(i => !used.includes(i));
        return used.concat(rest);
    }

    // Normal windows on any workspace, most recently used first.
    _windowItems() {
        const _ = this._;
        const tracker = Shell.WindowTracker.get_default();
        const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);
        return windows.filter(w => !w.skip_taskbar).map(w => {
            const app = tracker.get_window_app(w);
            const appName = app?.get_name() ?? '';
            const title = w.get_title() ?? '';
            const name = !appName || title === appName || !title ? appName || title : `${appName} — ${title}`;
            const ws = w.get_workspace();
            return {
                id: null,
                name,
                gicon: app?.get_icon() ?? null,
                iconName: 'focus-windows-symbolic',
                hint: ws ? _('workspace %d').format(ws.index() + 1) : '',
                extra: [title, appName],
                // The window may have closed while the launcher was open.
                activate: () => w.get_compositor_private() && Main.activateWindow(w),
            };
        });
    }

    _appItems() {
        if (!this._apps) {
            const infos = this._appSystem.get_installed().filter(info => {
                try {
                    return info.should_show();
                } catch {
                    return false;
                }
            });
            this._apps = infos.map(info => {
                const id = info.get_id();
                const keywords = info.get_keywords?.() ?? [];
                const generic = info.get_generic_name?.() ?? '';
                return {
                    id,
                    name: info.get_name(),
                    gicon: info.get_icon(),
                    hint: '',
                    extra: [generic, ...keywords, info.get_executable?.() ?? '', id.replace(/\.desktop$/, '')],
                    activate: newWindow => {
                        const app = this._appSystem.lookup_app(id);
                        if (newWindow && app?.can_open_new_window())
                            app.open_new_window(-1);
                        else
                            app?.activate();
                    },
                };
            });
            this._apps.sort((a, b) => this._usage.compare(a.id, b.id));
        }
        return this._apps.slice();
    }

    // Each command is found by its name and by English words plus the words
    // translators list for their language.
    _commands(tiling) {
        const _ = this._;
        const system = SystemActions.getDefault();
        const commands = [];
        if (tiling?.extension.toggleTiling) {
            const keys = this._tilingValue(tiling, 'toggle-tiling', (s, k) => s.get_strv(k)) ?? [];
            commands.push({
                name: _('Organize or release windows'),
                iconName: 'view-dual-symbolic',
                hint: keys.length ? accelLabel(keys[0]) : _('command'),
                extra: ['tiling', 'tile', 'windows', ...keywords(_('tiling;windows;organize'))],
                activate: () => tiling.extension.toggleTiling(),
            });
        }
        // Lockdown and the hardware decide what is allowed; the shell
        // throws when asked for an action that is not.
        const sys = (allowed, name, iconName, extra, fn, instant = false) => {
            if (allowed)
                commands.push({name, iconName, hint: _('command'), extra, activate: fn, instant});
        };
        sys(system.canLockScreen, _('Lock screen'), 'system-lock-screen-symbolic',
            ['lock', ...keywords(_('lock;screen'))], () => system.activateLockScreen());
        sys(system.canLogout, _('Log out'), 'system-log-out-symbolic',
            ['logout', 'session', ...keywords(_('log out;session;leave'))], () => system.activateLogout());
        sys(system.canSuspend, _('Suspend'), 'media-playback-pause-symbolic',
            ['suspend', 'sleep', ...keywords(_('suspend;sleep'))], () => system.activateSuspend());
        sys(system.canRestart, _('Restart'), 'system-reboot-symbolic',
            ['reboot', 'restart', ...keywords(_('restart;reboot'))], () => system.activateRestart());
        sys(system.canPowerOff, _('Power off'), 'system-shutdown-symbolic',
            ['shutdown', 'poweroff', ...keywords(_('power off;shut down'))], () => system.activatePowerOff());
        // GNOME's own action waits for the overview to close, and the
        // launcher has already closed it; the panel goes at once so it is
        // not in the shot.
        sys(true, _('Take a screenshot'), 'camera-photo-symbolic',
            ['screenshot', 'print', ...keywords(_('screenshot;capture'))],
            () => Screenshot.showScreenshotUI(),
            true);

        const panel = (name, id, iconName, extra) =>
            commands.push({
                name, iconName, hint: _('settings'), extra,
                activate: () => spawn(['gnome-control-center', id]),
            });
        panel(_('Wi-Fi'), 'wifi', 'network-wireless-symbolic',
            ['wifi', 'wireless', 'network', ...keywords(_('network;internet'))]);
        panel(_('Bluetooth'), 'bluetooth', 'bluetooth-active-symbolic',
            ['bluetooth', ...keywords(_('headphones;devices'))]);
        panel(_('Sound'), 'sound', 'audio-volume-high-symbolic',
            ['sound', 'audio', 'volume', ...keywords(_('sound;audio;volume'))]);
        panel(_('Displays'), 'display', 'video-display-symbolic',
            ['display', 'monitor', 'resolution', ...keywords(_('screen;monitor;resolution'))]);
        panel(_('Power'), 'power', 'battery-symbolic',
            ['power', 'battery', ...keywords(_('power;battery'))]);
        panel(_('Keyboard'), 'keyboard', 'input-keyboard-symbolic',
            ['keyboard', 'shortcuts', ...keywords(_('keyboard;shortcuts'))]);
        return commands;
    }
}
