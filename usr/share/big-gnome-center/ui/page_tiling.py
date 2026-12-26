# SPDX-License-Identifier: MIT
"""
ui/page_tiling.py — Big Tiling page.

Settings for the bundled Big Tiling extension (on-demand keyboard tiling),
with a live preview that reacts to every option before the user tries the
shortcuts on the desktop. The Shell extension owns the behavior; this page
only edits its GSettings and turns it on or off.

DEVELOPER NOTE - DO NOT name any variable `_` in this file.
"""

import math
from typing import List, Optional

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Adw, Gdk, Gio, GLib, Gtk

import app_shortcuts
from constants import tr
from ui.dialog_shortcut_capture import ShortcutCaptureDialog
from ui.dialog_startup_apps import StartupApplicationDialog, application_icon
from ui.extension_page_kit import ExtensionPage, install_css, keys, load_extension_settings
from ui.page_tiling_shell import TilingShellSection
from ui.tiling_preview import TilingPreview

TILING_UUID = "big-tiling@communitybig.org"
TILING_SCHEMA = "org.communitybig.big-tiling"
MUTTER_SCHEMA = "org.gnome.mutter"
PRIMARY_ONLY_KEY = "workspaces-only-on-primary"

_PRESET_COLORS = ["#A884FF", "#2082EB", "#FF6AC1", "#4FD6BE"]

_SWATCH_CSS = """
.bt-preview-card { padding: 12px; border-radius: 16px; }
.bt-swatch {
  min-width: 26px;
  min-height: 26px;
  padding: 0;
  border-radius: 999px;
  border: 2px solid transparent;
}
.bt-swatch.selected { border-color: @window_fg_color; }
""" + "".join(f".bt-swatch-{h[1:].lower()} {{ background: {h}; }}\n" for h in _PRESET_COLORS)


class TilingPage(ExtensionPage):
    """On-demand keyboard tiling settings with a live preview."""

    def __init__(self, pool, toast_cb) -> None:
        super().__init__(
            pool, toast_cb, TILING_UUID, load_extension_settings(TILING_UUID, TILING_SCHEMA)
        )
        self._swatches: List[Gtk.Button] = []
        self._tilingshell: Optional[TilingShellSection] = (
            TilingShellSection(self._settings, self.get_root, self._toast)
            if self._settings is not None
            else None
        )
        install_css("tiling", _SWATCH_CSS)
        self._build_page(
            "view-dual-symbolic",
            tr("Window tiling"),
            tr("Organize the windows of a workspace from the keyboard, only when you want"),
            tr("Install or update Big Gnome Center to make Big Tiling settings available."),
            self._page_groups,
        )

    def _page_groups(self):
        groups = [
            self._master_group(),
            self._preview_card(),
            self._shortcuts_group(),
            self._apps_group(),
            self._layout_group(),
            self._appearance_group(),
        ]
        if self._tilingshell is not None and self._tilingshell.available:
            groups.extend(self._tilingshell.build_groups())
            self._dependent.extend(self._tilingshell.dependent_widgets)
        return groups

    def _sync_sensitivity(self) -> None:
        super()._sync_sensitivity()
        if self._tilingshell is not None:
            active = self._master is not None and self._master.get_active()
            self._tilingshell.set_host_enabled(active)

    # ── layout ──────────────────────────────────────────────────────────────

    def _master_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup()
        group.add(
            self._master_row(
                tr("Enable Big Tiling"),
                tr("Super+T organizes the current workspace; press it again to release"),
                (
                    tr("Big Tiling enabled"),
                    tr("Big Tiling disabled"),
                    tr("Could not change Big Tiling: {message}"),
                ),
            )
        )
        group.add(self._mode_row())
        drag = Adw.SwitchRow(
            title=tr("Drag windows into place"),
            subtitle=tr(
                "A preview shows where the window lands: its place in the layout, on any "
                "monitor, or half, a quarter or the whole screen on a free workspace"
            ),
        )
        self._settings.bind("drag-snap", drag, "active", Gio.SettingsBindFlags.DEFAULT)
        self._dependent.append(drag)
        group.add(drag)
        monitors = self._monitors_row()
        if monitors is not None:
            group.add(monitors)
        return group

    def _monitors_row(self) -> Optional[Adw.SwitchRow]:
        """GNOME's own choice of workspaces on the main monitor or on all of
        them: on the main one only, the other monitors have nothing to tile.
        Shown while there is more than one monitor."""
        schema = Gio.SettingsSchemaSource.get_default().lookup(MUTTER_SCHEMA, True)
        display = Gdk.Display.get_default()
        if display is None or schema is None or not schema.has_key(PRIMARY_ONLY_KEY):
            return None
        row = Adw.SwitchRow(
            title=tr("Organize every monitor"),
            subtitle=tr(
                "GNOME keeps the workspaces on the main monitor, so windows on the others "
                "stay free. When on, every monitor has the workspaces."
            ),
        )
        self._mutter = Gio.Settings.new(MUTTER_SCHEMA)
        self._mutter.bind(
            PRIMARY_ONLY_KEY,
            row,
            "active",
            Gio.SettingsBindFlags.DEFAULT | Gio.SettingsBindFlags.INVERT_BOOLEAN,
        )
        monitors = display.get_monitors()
        row.set_visible(monitors.get_n_items() > 1)
        monitors.connect(
            "items-changed", lambda model, *_args: row.set_visible(model.get_n_items() > 1)
        )
        self._dependent.append(row)
        return row

    def _mode_row(self) -> Adw.ComboRow:
        """Default mode of the workspaces; Super+T changes one of them."""
        values = ["free", "tiled"]
        row = Adw.ComboRow(
            title=tr("Workspaces start"),
            subtitle=tr(
                "Super+T changes only the current workspace and the choice is kept. "
                "Changing this applies to every workspace."
            ),
            model=Gtk.StringList.new([tr("Free"), tr("Tiled")]),
        )
        current = self._settings.get_string("default-mode")
        row.set_selected(values.index(current) if current in values else 0)
        row.connect(
            "notify::selected",
            lambda widget, _prop: self._settings.set_string(
                "default-mode", values[min(widget.get_selected(), len(values) - 1)]
            ),
        )
        self._dependent.append(row)
        return row

    def _preview_card(self) -> Gtk.Widget:
        card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        card.add_css_class("card")
        card.add_css_class("bt-preview-card")

        self._preview = TilingPreview(self._settings)
        self._preview.set_status_callback(self._on_preview_status)
        card.append(self._preview)

        actions = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        actions.set_halign(Gtk.Align.CENTER)
        self._toggle_btn = self._demo_button(tr("Organize"), "Super+T", self._preview.toggle)
        actions.append(self._toggle_btn)
        actions.append(
            self._demo_button(tr("Swap"), "Super+Shift+→", lambda: self._preview.swap("right"))
        )
        actions.append(
            self._demo_button(tr("Move edge"), "Super+Alt+→", lambda: self._preview.resize("right"))
        )
        actions.append(
            self._demo_button(tr("Next window"), "Super+↓", lambda: self._preview.focus("down"))
        )
        card.append(actions)

        self._status = Gtk.Label(
            label=tr("Click the preview and try T, the arrows, Shift+arrows and Alt+arrows.")
        )
        self._status.add_css_class("dim-label")
        self._status.add_css_class("caption")
        self._status.set_wrap(True)
        self._status.set_justify(Gtk.Justification.CENTER)
        card.append(self._status)
        return card

    def _demo_button(self, label: str, keys: str, action) -> Gtk.Button:
        button = Gtk.Button(label=label)
        button.add_css_class("pill")
        button.set_tooltip_text(keys)
        button.connect("clicked", lambda _b: (action(), self._preview.grab_focus()))
        return button

    def _shortcuts_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(
            title=tr("Shortcuts"),
            description=tr(
                "They act on an organized workspace. Elsewhere the same keys keep "
                "GNOME's usual behavior."
            ),
        )
        # (title, subtitle, setting, what replaces the key: None, "arrows" or
        # "plusminus"). The keycaps show the keys set now, not the defaults.
        rows = [
            (
                tr("Organize or release the workspace"),
                tr("The focused window becomes the main one"),
                "toggle-tiling",
                None,
            ),
            (
                tr("Focus mode"),
                tr("Lifts the focused window to the center; the others stay organized"),
                "toggle-center",
                None,
            ),
            (tr("Move the focus"), "", "focus-left", "arrows"),
            (
                tr("Swap windows"),
                tr("Dragging a window onto another also swaps them"),
                "swap-left",
                "arrows",
            ),
            (
                tr("Resize"),
                tr("Moves the nearest edge; hold the keys to keep going"),
                "resize-left",
                "arrows",
            ),
            (
                tr("Wider or narrower"),
                tr("The neighbors make room. In focus mode, the centered window changes"),
                "grow-width",
                "plusminus",
            ),
            (
                tr("Taller or shorter"),
                tr("On a free workspace these keys resize the window around its center"),
                "grow-height",
                "plusminus",
            ),
            (
                tr("Close the window"),
                tr("On any workspace, organized or not"),
                "close-window",
                None,
            ),
        ]
        for title, subtitle, key, family in rows:
            row = Adw.ActionRow(title=title)
            if subtitle:
                row.set_subtitle(subtitle)
            self._show_setting_keys(row, key, family)
            group.add(row)
            self._dependent.append(row)
        return group

    def _show_setting_keys(self, row: Adw.ActionRow, key: str, family: Optional[str]) -> None:
        """Keycaps of the setting's first accelerator, kept up to date. For a
        family of keys (the four arrows, = and -) the modifiers come from
        the setting and the key is drawn as the family."""
        holder = Gtk.Box()
        holder.set_valign(Gtk.Align.CENTER)
        row.add_suffix(holder)

        def refresh(*_args) -> None:
            child = holder.get_first_child()
            if child is not None:
                holder.remove(child)
            accels = self._settings.get_strv(key)
            parts = app_shortcuts.parts(accels[0]) if accels else []
            if family and parts:
                parts = parts[:-1] + [family]
            holder.append(keys(*parts) if parts else Gtk.Label(label=tr("Off")))

        self._settings.connect(f"changed::{key}", refresh)
        refresh()

    # ── app shortcuts ───────────────────────────────────────────────────────

    def _apps_group(self) -> Adw.PreferencesGroup:
        self._apps = Adw.PreferencesGroup(
            title=tr("Open apps from the keyboard"),
            description=tr(
                "The key opens the app, or goes to its window on this workspace. "
                "Pressed on that window, it opens another one."
            ),
        )
        add = Gtk.Button(icon_name="list-add-symbolic")
        add.add_css_class("flat")
        add.set_valign(Gtk.Align.CENTER)
        add.set_tooltip_text(tr("Add a shortcut"))
        add.update_property([Gtk.AccessibleProperty.LABEL], [tr("Add a shortcut")])
        add.connect("clicked", lambda _b: self._choose_app())
        self._apps.set_header_suffix(add)
        self._dependent.append(self._apps)
        self._app_rows: List[Gtk.Widget] = []
        self._settings.connect(f"changed::{app_shortcuts.KEY}", lambda *_a: self._fill_apps())
        self._fill_apps()
        return self._apps

    def _fill_apps(self) -> None:
        for row in self._app_rows:
            self._apps.remove(row)
        self._app_rows = []
        shortcuts = app_shortcuts.read(self._settings)
        bindings = app_shortcuts.system_bindings(self._settings) if shortcuts else []
        entries = sorted(
            ((self._app_info(app_id), app_id, accel) for app_id, accel in shortcuts.items()),
            key=lambda e: e[0][0].casefold(),
        )
        for (name, icon, installed), app_id, accel in entries:
            row = Adw.ActionRow(title=name)
            used_by = app_shortcuts.find_conflict(accel, bindings, {}, app_id)
            if used_by:
                row.set_subtitle(
                    tr("Does not work: already used by {what}. Change the keys.").format(
                        what=used_by
                    )
                )
                row.add_css_class("warning")
            elif not installed:
                row.set_subtitle(tr("Not installed"))
            row.add_prefix(application_icon(icon))
            row.add_suffix(self._accel_keys(accel))
            change = Gtk.Button(icon_name="document-edit-symbolic")
            change.add_css_class("flat")
            change.set_valign(Gtk.Align.CENTER)
            change.set_tooltip_text(tr("Change the keys"))
            change.update_property([Gtk.AccessibleProperty.LABEL], [tr("Change the keys")])
            change.connect("clicked", lambda _b, i=app_id, n=name: self._capture(i, n))
            row.add_suffix(change)
            remove = Gtk.Button(icon_name="user-trash-symbolic")
            remove.add_css_class("flat")
            remove.set_valign(Gtk.Align.CENTER)
            remove.set_tooltip_text(tr("Remove the shortcut"))
            remove.update_property([Gtk.AccessibleProperty.LABEL], [tr("Remove the shortcut")])
            remove.connect("clicked", lambda _b, i=app_id: self._remove_app(i))
            row.add_suffix(remove)
            self._apps.add(row)
            self._app_rows.append(row)
        if not entries:
            empty = Adw.ActionRow(
                title=tr("No app shortcuts yet"),
                subtitle=tr("Use + to pick an app, then press its keys, for example Super+B"),
            )
            empty.add_prefix(Gtk.Image.new_from_icon_name("input-keyboard-symbolic"))
            self._apps.add(empty)
            self._app_rows.append(empty)

    @staticmethod
    def _app_info(app_id: str):
        """(name, icon, installed) for a desktop app id."""
        try:
            info = Gio.DesktopAppInfo.new(app_id)
        except (TypeError, GLib.Error):
            info = None
        if info is None:
            return app_id.removesuffix(".desktop"), "", False
        icon = info.get_icon()
        return info.get_display_name() or info.get_name(), icon.to_string() if icon else "", True

    @staticmethod
    def _accel_keys(accel: str) -> Gtk.Widget:
        return keys(*app_shortcuts.parts(accel))

    def _choose_app(self) -> None:
        dialog = StartupApplicationDialog(
            self._pool,
            set(app_shortcuts.read(self._settings)),
            lambda candidate: self._capture(candidate.desktop_id, candidate.name),
            title=tr("Pick an app"),
        )
        dialog.present(self.get_root())

    def _capture(self, app_id: str, name: str) -> None:
        bindings = app_shortcuts.system_bindings(self._settings)

        def conflict(accel: str):
            return app_shortcuts.find_conflict(
                accel,
                bindings,
                app_shortcuts.read(self._settings),
                app_id,
                app_name=lambda other: self._app_info(other)[0],
            )

        def saved(accel: str) -> None:
            shortcuts = app_shortcuts.read(self._settings)
            shortcuts[app_id] = accel
            app_shortcuts.write(self._settings, shortcuts)
            self._toast(
                tr("{app} opens with {keys}").format(
                    app=name, keys="+".join(app_shortcuts.parts(accel))
                )
            )

        ShortcutCaptureDialog(name, conflict, saved, lambda labels: keys(*labels)).present(
            self.get_root()
        )

    def _remove_app(self, app_id: str) -> None:
        shortcuts = app_shortcuts.read(self._settings)
        shortcuts.pop(app_id, None)
        app_shortcuts.write(self._settings, shortcuts)

    def _layout_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(title=tr("Layout"))
        rows = [
            self._scale_row(
                "master-ratio", tr("Main window width"), 20, 80, 5, "{:.0f}%", factor=100
            ),
            self._scale_row("gap-inner", tr("Space between windows"), 0, 40, 2, "{:.0f} px"),
            self._scale_row("gap-outer", tr("Space at the screen edges"), 0, 40, 2, "{:.0f} px"),
            self._step_row(),
            self._stack_row(),
            self._scale_row(
                "center-width", tr("Focus mode width"), 40, 95, 5, "{:.0f}%", factor=100
            ),
            self._scale_row(
                "center-height", tr("Focus mode height"), 40, 95, 5, "{:.0f}%", factor=100
            ),
        ]
        for row in rows:
            group.add(row)
            self._dependent.append(row)
        return group

    def _appearance_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(title=tr("Appearance"))
        border = Adw.SwitchRow(
            title=tr("Glowing border on the focused window"),
            subtitle=tr("Shows where the keyboard is acting"),
        )
        self._settings.bind("border-enabled", border, "active", Gio.SettingsBindFlags.DEFAULT)
        rows = [
            border,
            self._accent_row(),
            self._color_row(),
            self._scale_row("border-width", tr("Border width"), 1, 6, 1, "{:.0f} px"),
            self._scale_row("glow-radius", tr("Glow"), 0, 48, 2, "{:.0f} px"),
            self._scale_row("animation-time", tr("Animation"), 0, 500, 20, "{:.0f} ms"),
        ]
        for row in rows:
            group.add(row)
            self._dependent.append(row)
        return group

    # ── rows ────────────────────────────────────────────────────────────────

    def _scale_row(
        self,
        key: str,
        title: str,
        low: float,
        high: float,
        step: float,
        fmt: str,
        factor: float = 1.0,
    ) -> Adw.ActionRow:
        is_double = not math.isclose(factor, 1.0)
        row = Adw.ActionRow(title=title)
        box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        box.set_valign(Gtk.Align.CENTER)
        scale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, low, high, step)
        scale.set_draw_value(False)
        scale.set_size_request(220, -1)
        current = (
            self._settings.get_double(key) * factor if is_double else self._settings.get_int(key)
        )
        scale.set_value(current)
        value = Gtk.Label(label=fmt.format(current))
        value.set_width_chars(7)
        value.set_xalign(1)

        def on_change(widget: Gtk.Scale) -> None:
            raw = round(widget.get_value() / step) * step
            value.set_label(fmt.format(raw))
            if is_double:
                self._settings.set_double(key, raw / factor)
            else:
                self._settings.set_int(key, int(raw))

        handler = scale.connect("value-changed", on_change)

        def on_setting(*_args) -> None:
            # Changed elsewhere (another window, dconf): follow it, without
            # writing it back rounded to the slider's step.
            now = (
                self._settings.get_double(key) * factor
                if is_double
                else self._settings.get_int(key)
            )
            if abs(now - scale.get_value()) > step / 2:
                scale.handler_block(handler)
                scale.set_value(now)
                scale.handler_unblock(handler)
                value.set_label(fmt.format(now))

        self._settings.connect(f"changed::{key}", on_setting)
        scale.update_property([Gtk.AccessibleProperty.LABEL], [title])
        box.append(scale)
        box.append(value)
        row.add_suffix(box)
        return row

    def _step_row(self) -> Adw.ComboRow:
        values = [0.02, 0.05, 0.1]
        labels = ["2%", "5%", "10%"]
        row = Adw.ComboRow(
            title=tr("Resize step"),
            subtitle=tr("How much each press of Super+Alt+arrow moves an edge"),
            model=Gtk.StringList.new(labels),
        )
        current = self._settings.get_double("resize-step")
        nearest = min(range(len(values)), key=lambda i: abs(values[i] - current))
        row.set_selected(nearest)
        row.connect(
            "notify::selected",
            lambda widget, prop: self._settings.set_double(
                "resize-step", values[min(widget.get_selected(), len(values) - 1)]
            ),
        )
        return row

    def _stack_row(self) -> Adw.SpinRow:
        row = Adw.SpinRow.new_with_range(1, 8, 1)
        row.set_title(tr("Windows in the side column"))
        row.set_subtitle(tr("With more windows than this, the layout becomes an even grid"))
        self._settings.bind("max-stack", row, "value", Gio.SettingsBindFlags.DEFAULT)
        return row

    def _accent_row(self) -> Adw.SwitchRow:
        row = Adw.SwitchRow(title=tr("Follow system accent color"))
        self._settings.bind(
            "border-follow-accent", row, "active", Gio.SettingsBindFlags.DEFAULT
        )
        return row

    def _color_row(self) -> Adw.ActionRow:
        row = Adw.ActionRow(title=tr("Color"))
        box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        box.set_valign(Gtk.Align.CENTER)
        names = [tr("Lilac"), tr("Blue"), tr("Pink"), tr("Cyan")]
        for hex_value, name in zip(_PRESET_COLORS, names):
            button = Gtk.Button()
            button.add_css_class("bt-swatch")
            button.set_tooltip_text(name)
            button.update_property([Gtk.AccessibleProperty.LABEL], [name])
            button.add_css_class(f"bt-swatch-{hex_value[1:].lower()}")
            button.connect(
                "clicked",
                lambda _b, value=hex_value: self._settings.set_string("border-color", value),
            )
            button._bt_hex = hex_value
            self._swatches.append(button)
            box.append(button)

        self._color_button = Gtk.ColorDialogButton(dialog=Gtk.ColorDialog(with_alpha=False))
        self._color_button.update_property([Gtk.AccessibleProperty.LABEL], [tr("Custom color")])
        self._color_button.connect("notify::rgba", self._on_custom_color)
        box.append(self._color_button)
        row.add_suffix(box)
        # The chosen color stays saved, for when the accent is no longer followed.
        self._settings.bind(
            "border-follow-accent",
            box,
            "sensitive",
            Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN,
        )
        self._settings.connect("changed::border-color", lambda *_a: self._sync_color())
        self._sync_color()
        return row

    # ── handlers ────────────────────────────────────────────────────────────

    def _sync_color(self) -> None:
        current = self._settings.get_string("border-color").upper()
        for button in self._swatches:
            if button._bt_hex.upper() == current:
                button.add_css_class("selected")
            else:
                button.remove_css_class("selected")
        rgba = Gdk.RGBA()
        if rgba.parse(current):
            self._syncing_color = True
            self._color_button.set_rgba(rgba)
            self._syncing_color = False

    def _on_custom_color(self, button: Gtk.ColorDialogButton, _prop) -> None:
        if getattr(self, "_syncing_color", False):
            return
        rgba = button.get_rgba()
        value = "#{:02X}{:02X}{:02X}".format(
            round(rgba.red * 255), round(rgba.green * 255), round(rgba.blue * 255)
        )
        if value != self._settings.get_string("border-color").upper():
            self._settings.set_string("border-color", value)

    def _on_preview_status(self, code: str, name: str) -> None:
        messages = {
            "organized": tr("Organized. Shift+arrows swap windows and Alt+arrows resize them."),
            "released": tr("Released: each window went back to where it was."),
            "focus": tr("Focus: {name}").format(name=name),
            "swap": tr("{name} swapped places").format(name=name),
            "resize": tr("{name} resized").format(name=name),
            "none": tr("There is no window in that direction."),
            "need-tile": tr("Organize first with T (Super+T on the desktop)."),
        }
        self._status.set_label(messages.get(code, ""))
        self._toggle_btn.set_label(tr("Release") if self._preview.tiled else tr("Organize"))
