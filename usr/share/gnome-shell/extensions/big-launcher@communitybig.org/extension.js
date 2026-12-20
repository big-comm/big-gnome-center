// SPDX-License-Identifier: GPL-3.0-or-later
//
// Big Launcher: a keyboard launcher for Big GNOME, built into GNOME Shell.
// Super+Space (or the keys chosen in the Center) opens a search for apps, open windows, commands and quick
// calculations, in colors taken from the wallpaper.

import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {giveBack} from './labels.js';
import {Launcher} from './launcher.js';
import {paletteFromAccent} from './palette.js';
import {Sources} from './sources.js';
import {WallpaperPalette} from './wallpaper.js';

const DEFAULT_ACCENT = '#A884FF';

// GNOME shortcuts that share the launcher key. They are released while the
// extension is on and given back when it is turned off.
// Shift+Super+Space keeps switching the keyboard layout backwards.
const CONFLICTS = [
    ['org.gnome.desktop.wm.keybindings', ['switch-input-source']],
];

export default class BigLauncherExtension extends Extension {
    enable() {
        this.initTranslations();
        this._settings = this.getSettings();
        const gettext = text => this.gettext(text);
        this._sources = new Sources(this._settings, gettext);
        this._sources.enable();
        this._wallpaper = new WallpaperPalette(this._settings);
        this._wallpaper.enable();
        this._launcher = new Launcher(this._settings, this._sources, gettext, () => this._palette());
        this._releaseConflicts();
        // Other keys chosen in the Center: give Super+Space back to the
        // keyboard layout switch now, not only when the extension turns off.
        this._shortcutChanged = this._settings.connect('changed::open-launcher', () => this._releaseConflicts());
        Main.wm.addKeybinding('open-launcher', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._launcher.toggle());
    }

    disable() {
        Main.wm.removeKeybinding('open-launcher');
        if (this._shortcutChanged)
            this._settings.disconnect(this._shortcutChanged);
        this._shortcutChanged = null;
        this._restoreConflicts();
        this._launcher?.destroy();
        this._sources?.disable();
        this._wallpaper?.disable();
        this._wallpaper = null;
        this._launcher = null;
        this._sources = null;
        this._settings = null;
    }

    // The wallpaper's colors when chosen and already read; otherwise a
    // palette around the accent color.
    _palette() {
        if (this._settings.get_string('color-source') === 'wallpaper' && this._wallpaper?.palette)
            return this._wallpaper.palette;
        return paletteFromAccent(this._accent());
    }

    // Its own color, or Big Tiling's glow color when Big Tiling is on.
    _accent() {
        return this._settings.get_string('accent-color') ||
            this._sources.tilingString('border-color') || DEFAULT_ACCENT;
    }

    _releaseConflicts() {
        this._restoreConflicts();
        const ours = new Set(this._settings.get_strv('open-launcher').map(a => a.toLowerCase()));
        const saved = {};
        for (const [schema, keys] of CONFLICTS) {
            const settings = new Gio.Settings({schema_id: schema});
            for (const key of keys) {
                if (!settings.settings_schema.has_key(key))
                    continue;
                const current = settings.get_strv(key);
                const taken = current.filter(a => ours.has(a.toLowerCase()));
                if (!taken.length)
                    continue;
                // Recorded before the key is taken, so it can always come back.
                saved[`${schema}|${key}`] = {taken, order: current};
                this._settings.set_string('saved-conflicts', JSON.stringify(saved));
                settings.set_strv(key, current.filter(a => !ours.has(a.toLowerCase())));
            }
        }
    }

    _restoreConflicts() {
        let saved = {};
        try {
            saved = JSON.parse(this._settings.get_string('saved-conflicts') || '{}');
        } catch {
            saved = {};
        }
        // Only keys this extension takes are given back: the stored text is
        // not trusted to name a schema that exists.
        const known = new Set(CONFLICTS.flatMap(([schema, keys]) => keys.map(key => `${schema}|${key}`)));
        for (const [id, entry] of Object.entries(saved ?? {})) {
            if (!known.has(id))
                continue;
            const [schema, key] = id.split('|');
            const settings = new Gio.Settings({schema_id: schema});
            settings.set_strv(key, giveBack(settings.get_strv(key), entry));
        }
        this._settings.set_string('saved-conflicts', '');
    }
}
