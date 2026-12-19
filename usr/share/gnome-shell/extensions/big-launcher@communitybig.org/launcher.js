// SPDX-License-Identifier: GPL-3.0-or-later
//
// The Big Launcher panel, in the shape of the fuzzel picker from the
// OpenMandriva rice: a compact box with a "›" prompt, a block cursor, an
// "n/N" counter and a fixed number of lines. Colors come from the
// wallpaper (or from one accent color); moving the selection or typing
// leaves the cursor_warp trail behind.
//
// It lives inside GNOME Shell, so it opens instantly and needs no extra
// process. The rows are created once per opening and refilled as you type.

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {highlightMarkup, parseAccel} from './labels.js';
import {rgba} from './palette.js';
import {Trail} from './trail.js';

const OPEN_TIME = 160;
const CLOSE_TIME = 90;
const WIDTH = 430;
const ROW_HEIGHT = 30;
const LIST_PADDING = 6;
// The first of these that is installed. "monospace" itself cannot be
// trusted: on BigCommunity fontconfig maps it to DejaVu Sans.
const MONO_FAMILIES = ['JetBrains Mono', 'JetBrainsMono Nerd Font', 'Adwaita Mono', 'Noto Sans Mono', 'DejaVu Sans Mono'];
let monoStyle = null;

function fontStyle() {
    if (monoStyle === null) {
        let names = new Set();
        try {
            names = new Set(PangoCairo.FontMap.get_default().list_families().map(f => f.get_name()));
        } catch {
            // keep the generic family
        }
        const family = MONO_FAMILIES.find(f => names.has(f));
        // St reads one family plus a generic one; a longer list falls back to the UI font.
        monoStyle = family ? `font-family: "${family}", monospace;` : 'font-family: monospace;';
    }
    return monoStyle;
}
// Alpha of the trail's head: soft for the selection, bright for the cursor.
const ROW_HEAD = 0.38;
const CURSOR_HEAD = 0.82;
// Modifier names of accelerators -> Clutter masks.
const MODIFIER_MASKS = {
    super: Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK,
    ctrl: Clutter.ModifierType.CONTROL_MASK,
    alt: Clutter.ModifierType.MOD1_MASK,
    shift: Clutter.ModifierType.SHIFT_MASK,
};

export class Launcher {
    /**
     * @param {Gio.Settings} settings
     * @param {Sources} sources
     * @param {(s: string) => string} gettext
     * @param {() => object} palette current colors (see palette.js)
     */
    constructor(settings, sources, gettext, palette) {
        this._settings = settings;
        this._sources = sources;
        this._ = gettext;
        this._palette = palette;
        this._root = null;
        this._items = [];
        this._rows = [];
        this._selected = 0;
        this._top = 0;
    }

    get isOpen() {
        return this._root !== null;
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        if (this._root || Main.sessionMode.isLocked)
            return;
        if (Main.overview.visible)
            Main.overview.hide();
        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const c = this._palette();
        this._colors = c;
        this._lines = this._settings.get_int('max-results');
        this._trailOn = this._settings.get_boolean('cursor-trail');
        this._sources.begin();

        this._root = new St.Widget({
            reactive: true,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
            style: 'background-color: rgba(0, 0, 0, 0.22);',
        });
        this._root.connect('button-press-event', (_actor, event) => {
            if (event.get_source() === this._root)
                this.close();
            return Clutter.EVENT_PROPAGATE;
        });

        // The frame holds the trail below and the content above it.
        this._panel = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            width: Math.min(WIDTH * scale, monitor.width - 24 * scale),
            style: `background-color: ${c.ground}; border: 2px solid ${c.accent}; ` +
                `border-radius: 6px; box-shadow: 0 0 34px ${rgba(c.accent, 0.45)};`,
        });
        this._trail = new Trail();
        this._trail.setColors(c.accent, c.text);
        this._panel.add_child(this._trail.actor);

        const content = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style: 'padding: 12px 0 10px;',
        });
        this._panel.add_child(content);

        const query = new St.BoxLayout({
            style: `padding: 0 14px 10px; margin-bottom: 6px; border-bottom: 1px solid ${c.line}; spacing: 8px;`,
        });
        query.add_child(new St.Label({
            text: '›',
            y_align: Clutter.ActorAlign.CENTER,
            style: `${fontStyle()} font-size: 14px; color: ${c.accent}; text-shadow: 0 0 8px ${rgba(c.accent, 0.55)};`,
        }));
        this._entry = new St.Entry({
            hint_text: this._('apps, windows, commands, math'),
            can_focus: true,
            x_expand: true,
            style: `${fontStyle()} font-size: 14px; padding: 2px 0; border: none; border-radius: 0; ` +
                `background-color: transparent; box-shadow: none; color: ${c.text}; ` +
                `caret-color: ${c.accent}; caret-size: 8px; selection-background-color: ${rgba(c.accent, 0.35)};`,
        });
        this._entry.clutter_text.connect('text-changed', () => this._onTextChanged());
        this._entry.clutter_text.connect('key-press-event', (_a, event) => this._onKey(event));
        // On GNOME 51 Enter (alone or with Super) goes through the input method
        // and only shows up as "activate"; key-press-event never sees it. When
        // both arrive, the first one closes the launcher and _activate ignores
        // the second.
        this._entry.clutter_text.connect('activate', () => this._activate(this._selected, false));
        query.add_child(this._entry);
        this._count = new St.Label({
            y_align: Clutter.ActorAlign.CENTER,
            style: `${fontStyle()} font-size: 11px; color: ${c.muted};`,
        });
        query.add_child(this._count);
        content.add_child(query);

        this._list = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style: `padding: 0 ${LIST_PADDING}px; height: ${ROW_HEIGHT * this._lines}px;`,
        });
        content.add_child(this._list);
        this._rows = Array.from({length: this._lines}, (_v, slot) => this._makeRow(slot));
        this._empty = new St.Label({
            text: this._('nothing found'),
            visible: false,
            style: `${fontStyle()} font-size: 13px; padding: 6px 8px; color: ${c.muted};`,
        });
        this._list.add_child(this._empty);

        this._root.add_child(this._panel);
        Main.layoutManager.uiGroup.add_child(this._root);
        this._panel.set_position(
            Math.round((monitor.width - this._panel.width) / 2),
            Math.round(monitor.height * 0.24));

        this._grab = Main.pushModal(this._root, {actionMode: Shell.ActionMode.POPUP});
        this._entry.grab_key_focus();
        // A window that finishes opening can take the key focus away; typing
        // must keep reaching the search while the launcher is open.
        global.stage.connectObject('notify::key-focus', () => this._keepFocus(), this);
        this._root.connect('key-press-event', (_actor, event) => {
            this._entry.grab_key_focus();
            return this._entry.clutter_text.event(event, false);
        });
        this._cursorBox = null;
        this._update();

        this._panel.set_pivot_point(0.5, 0.4);
        this._panel.opacity = 0;
        this._panel.scale_x = 0.96;
        this._panel.scale_y = 0.96;
        this._panel.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            duration: OPEN_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // `now`: no fade, for an action that captures the screen.
    close(now = false) {
        if (!this._root)
            return;
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        const root = this._root;
        const panel = this._panel;
        global.stage.disconnectObject(this);
        this._trail?.destroy();
        this._trail = null;
        // While it fades, the panel no longer takes clicks or hovers: a fast
        // second click would launch the app twice.
        root.reactive = false;
        panel.reactive = false;
        for (const row of this._rows)
            row.button.reactive = false;
        this._root = null;
        this._rows = [];
        this._items = [];
        this._sources.end();
        if (now) {
            root.destroy();
            return;
        }
        panel.ease({
            opacity: 0,
            scale_x: 0.98,
            scale_y: 0.98,
            duration: CLOSE_TIME,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onStopped: () => root.destroy(),
        });
    }

    destroy() {
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        global.stage.disconnectObject(this);
        this._trail?.destroy();
        this._trail = null;
        this._root?.destroy();
        this._root = null;
        this._rows = [];
        this._items = [];
        this._sources.end();
    }

    _keepFocus() {
        const focus = global.stage.get_key_focus();
        // Only lost focus is taken back (a window that finished opening): a
        // password dialog over the launcher keeps its own.
        if (this._root && !focus)
            this._entry.grab_key_focus();
    }

    // ── rows ────────────────────────────────────────────────────────────

    _makeRow(slot) {
        const box = new St.BoxLayout({style: 'spacing: 10px;', x_expand: true});
        const icon = new St.Icon({icon_size: 20, y_align: Clutter.ActorAlign.CENTER});
        const name = new St.Label({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const tag = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(icon);
        box.add_child(name);
        box.add_child(tag);
        const button = new St.Button({child: box, can_focus: false, x_expand: true});
        button.connect('clicked', () => this._activate(this._top + slot, false));
        button.connect('notify::hover', () => {
            // The trail is for the keyboard; the mouse only moves the highlight.
            if (button.hover && this._top + slot !== this._selected)
                this._moveTo(this._top + slot, false);
        });
        this._list.add_child(button);
        const row = {button, icon, name, tag, slot};
        this._styleRow(row, false);
        return row;
    }

    _styleRow(row, on) {
        const c = this._colors;
        row.button.set_style(`${fontStyle()} height: ${ROW_HEIGHT}px; padding: 0 8px; border-radius: 4px;` +
            (on ? ` background-color: ${c.surface};` : ''));
        row.name.set_style(`${fontStyle()} font-size: 13px; color: ${on ? c.accent : c.text};` +
            (on ? ` text-shadow: 0 0 8px ${rgba(c.accent, 0.55)};` : ''));
        row.tag.set_style(`${fontStyle()} font-size: 11px; color: ${on ? rgba(c.accent, 0.75) : c.muted};`);
    }

    _fillRow(row, item) {
        row.button.visible = !!item;
        if (!item)
            return;
        if (item.gicon) {
            row.icon.gicon = item.gicon;
            row.icon.set_style(null);
        } else {
            row.icon.icon_name = item.iconName ?? 'application-x-executable-symbolic';
            row.icon.set_style(`color: ${this._colors.accent};`);
        }
        // Clutter drops a color that starts at the first character, so an
        // invisible word joiner (U+2060) comes first.
        row.name.clutter_text.set_markup(
            `\u2060${highlightMarkup(item.name, item.highlight ?? [], this._colors.match)}`);
        // St keeps the glow (text-shadow) drawn for the old text until the
        // style changes; _draw() styles the row again right after this.
        row.name.set_style(null);
        row.tag.text = item.hint ?? '';
    }

    _draw() {
        this._rows.forEach(row => {
            const index = this._top + row.slot;
            this._fillRow(row, this._items[index]);
            this._styleRow(row, index === this._selected);
        });
        this._empty.visible = this._items.length === 0;
    }

    _update() {
        if (!this._root)
            return;
        this._items = this._sources.search(this._entry.get_text());
        this._selected = 0;
        this._top = 0;
        this._count.text = `${this._items.length}/${this._sources.total}`;
        this._draw();
    }

    // ── movement and the trail ──────────────────────────────────────────

    _box(actor) {
        if (!actor?.mapped || actor.width <= 0)
            return null;
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return {x, y, w, h};
    }

    // From the list's geometry, measured before the rows are refilled: rows
    // have a fixed height, and right after a refill Clutter reports preferred
    // sizes instead of the allocation.
    _rowBox(index, list) {
        const slot = index - this._top;
        if (!list || slot < 0 || slot >= this._rows.length)
            return null;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const pad = LIST_PADDING * scale;
        const height = ROW_HEIGHT * scale;
        return {x: list.x + pad, y: list.y + slot * height, w: list.w - 2 * pad, h: height};
    }

    _cursorBoxNow() {
        const text = this._entry.clutter_text;
        if (!text.mapped)
            return null;
        let pos = text.get_cursor_position();
        if (pos < 0)
            pos = text.get_text().length;
        const [ok, cx, cy, lineHeight] = text.position_to_coords(pos);
        if (!ok)
            return null;
        const [tx, ty] = text.get_transformed_position();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return {x: tx + cx, y: ty + cy, w: 8 * scale, h: lineHeight};
    }

    _moveTo(index, trail = true) {
        if (!this._root || !this._items.length)
            return;
        const list = this._box(this._list);
        const from = this._rowBox(this._selected, list);
        const before = this._selected;
        const top = this._top;
        const n = this._items.length;
        this._selected = ((index % n) + n) % n;
        if (this._selected < this._top)
            this._top = this._selected;
        else if (this._selected >= this._top + this._lines)
            this._top = this._selected - this._lines + 1;
        if (this._top !== top) {
            this._draw();
        } else {
            // Same lines on screen: only the two rows that change get restyled.
            this._styleRow(this._rows[before - top], false);
            this._styleRow(this._rows[this._selected - top], true);
        }
        if (trail && this._trailOn)
            this._trail?.add(from, this._rowBox(this._selected, list), ROW_HEAD);
    }

    _onTextChanged() {
        const from = this._cursorBox;
        this._update();
        const to = this._cursorBoxNow();
        this._cursorBox = to;
        if (this._trailOn)
            this._trail?.add(from, to, CURSOR_HEAD);
    }

    _activate(index, newWindow) {
        if (!this._root)
            return;
        const item = this._items[index];
        this.close(item?.instant);
        if (!item)
            return;
        try {
            item.activate(newWindow);
        } catch (e) {
            console.warn(`Big Launcher: ${e.message}`);
        }
    }

    // The launcher's own key closes it. While it is open GNOME does not run
    // the keybinding (the panel is modal), so the key arrives here.
    _isOpenKey(event) {
        const sym = event.get_key_symbol();
        const state = event.get_state();
        return this._settings.get_strv('open-launcher').some(accel => {
            const parsed = parseAccel(accel);
            if (!parsed)
                return false;
            const keys = [Clutter[`KEY_${parsed.key}`], Clutter[`KEY_${parsed.key.toLowerCase()}`],
                Clutter[`KEY_${parsed.key.toUpperCase()}`]];
            if (!keys.includes(sym))
                return false;
            return Object.entries(MODIFIER_MASKS).every(([name, mask]) =>
                parsed.mods.includes(name) === ((state & mask) !== 0));
        });
    }

    _onKey(event) {
        const sym = event.get_key_symbol();
        const ctrl = (event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;
        if (this._isOpenKey(event)) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        switch (sym) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
        case Clutter.KEY_Tab:
            this._moveTo(this._selected + 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
        case Clutter.KEY_ISO_Left_Tab:
            this._moveTo(this._selected - 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Page_Down:
            this._moveTo(Math.min(this._items.length - 1, this._selected + this._lines));
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Page_Up:
            this._moveTo(Math.max(0, this._selected - this._lines));
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
            this._activate(this._selected, ctrl);
            return Clutter.EVENT_STOP;
        default:
            // Where the cursor is before the key edits the text: the trail starts here.
            this._cursorBox = this._cursorBoxNow();
            return Clutter.EVENT_PROPAGATE;
        }
    }
}
