# SPDX-License-Identifier: MIT
"""
ui/page_launcher.py — Big Launcher page.

Settings for the bundled Big Launcher extension (Super+Space search for
apps, commands and calculations, built into GNOME Shell). The Shell
extension owns the behavior; this page edits its GSettings and turns it on
or off.

DEVELOPER NOTE - DO NOT name any variable `_` in this file.
"""

from typing import Optional

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Adw, Gio, Gtk

import app_shortcuts
from constants import tr
from ui.dialog_shortcut_capture import ShortcutCaptureDialog
from ui.extension_page_kit import ExtensionPage, keys, load_extension_settings

LAUNCHER_UUID = "big-launcher@communitybig.org"
LAUNCHER_SCHEMA = "org.communitybig.big-launcher"
TILING_UUID = "big-tiling@communitybig.org"
TILING_SCHEMA = "org.communitybig.big-tiling"


class LauncherPage(ExtensionPage):
    """Big Launcher settings."""

    def __init__(self, pool, toast_cb) -> None:
        super().__init__(
            pool, toast_cb, LAUNCHER_UUID, load_extension_settings(LAUNCHER_UUID, LAUNCHER_SCHEMA)
        )
        self._build_page(
            "system-search-symbolic",
            tr("Launcher"),
            tr("Open apps, run commands and do quick math without leaving the keyboard"),
            tr("Install or update Big Gnome Center to make Big Launcher settings available."),
            lambda: (self._master_group(), self._search_group(), self._look_group()),
        )

    def _master_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup()
        self._master_group_widget = group
        group.add(
            self._master_row(
                tr("Enable Big Launcher"),
                tr("Built into GNOME Shell: no extra process, opens instantly"),
                (
                    tr("Big Launcher enabled"),
                    tr("Big Launcher disabled"),
                    tr("Could not change Big Launcher: {message}"),
                ),
            )
        )

        # Clicking the row picks other keys; the launcher then leaves Super+Space
        # to the keyboard layout switch.
        shortcut = Adw.ActionRow(title=tr("Open the launcher"), activatable=True)
        self._shortcut_keys = Gtk.Box(valign=Gtk.Align.CENTER)
        shortcut.add_suffix(self._shortcut_keys)
        self._shortcut_reset = Gtk.Button(
            icon_name="edit-undo-symbolic", tooltip_text=tr("Default"), valign=Gtk.Align.CENTER
        )
        self._shortcut_reset.add_css_class("flat")
        self._shortcut_reset.connect("clicked", self._on_shortcut_reset)
        shortcut.add_suffix(self._shortcut_reset)
        shortcut.add_suffix(Gtk.Image.new_from_icon_name("go-next-symbolic"))
        shortcut.connect("activated", self._on_shortcut_activated)
        # Not tied to the switch: the keys can be chosen before turning the
        # launcher on, so it never takes Super+Space from a layout switch.
        group.add(shortcut)
        self._settings.connect("changed::open-launcher", lambda *_args: self._refresh_shortcut())
        self._refresh_shortcut()
        return group

    def _refresh_shortcut(self) -> None:
        child = self._shortcut_keys.get_first_child()
        while child is not None:
            self._shortcut_keys.remove(child)
            child = self._shortcut_keys.get_first_child()
        accels = self._settings.get_strv("open-launcher")
        parts = app_shortcuts.parts(accels[0]) if accels else []
        self._shortcut_keys.append(keys(*parts) if parts else Gtk.Label(label=tr("Off")))
        is_default = app_shortcuts.is_launcher_default(accels)
        self._shortcut_reset.set_visible(not is_default)
        # The note about Super+Space is only true while the launcher uses it.
        self._master_group_widget.set_description(
            tr(
                "While it is on, Super+Space opens the launcher; Shift+Super+Space still "
                "switches the keyboard layout."
            )
            if is_default
            else None
        )

    def _on_shortcut_reset(self, _button) -> None:
        self._settings.reset("open-launcher")

    def _on_shortcut_activated(self, _row) -> None:
        tiling = load_extension_settings(TILING_UUID, TILING_SCHEMA)
        # The key it takes from the layout switch is not a conflict: it is
        # given back when the launcher moves to another key.
        bindings = app_shortcuts.system_bindings(tiling, leave_out=app_shortcuts.LAUNCHER_TAKES)
        shortcuts = app_shortcuts.read(tiling) if tiling is not None else {}
        current = self._settings.get_strv("open-launcher")

        def app_name(app_id: str) -> str:
            info = Gio.DesktopAppInfo.new(app_id)
            return info.get_name() if info else app_id

        def conflict(accel: str) -> Optional[str]:
            return app_shortcuts.launcher_conflict(accel, bindings, shortcuts, current, app_name)

        def saved(accel: str) -> None:
            self._settings.set_strv("open-launcher", [accel])
            self._toast(
                tr("{app} opens with {keys}").format(
                    app="Big Launcher", keys="+".join(app_shortcuts.parts(accel))
                )
            )

        dialog = ShortcutCaptureDialog(
            "Big Launcher", conflict, saved, lambda labels: keys(*labels)
        )
        dialog.present(self.get_root())

    def _search_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(title=tr("Search"))
        commands = Adw.SwitchRow(
            title=tr("Commands"),
            subtitle=tr("Organize windows, lock, log out, power and settings panels"),
        )
        self._settings.bind("show-commands", commands, "active", Gio.SettingsBindFlags.DEFAULT)
        calculator = Adw.SwitchRow(
            title=tr("Calculator"),
            subtitle=tr("Type 2+2 to see the result; Enter copies it"),
        )
        self._settings.bind("show-calculator", calculator, "active", Gio.SettingsBindFlags.DEFAULT)
        results = Adw.SpinRow.new_with_range(3, 15, 1)
        results.set_title(tr("Lines shown"))
        results.set_subtitle(tr("The other results scroll with the arrow keys"))
        self._settings.bind("max-results", results, "value", Gio.SettingsBindFlags.DEFAULT)
        for row in (commands, calculator, results):
            group.add(row)
            self._dependent.append(row)
        return group

    def _look_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(title=tr("Look"))
        colors = Adw.ComboRow(
            title=tr("Colors"),
            subtitle=tr("Read again whenever the wallpaper changes"),
        )
        sources = ["wallpaper", "tiling"]
        colors.set_model(
            Gtk.StringList.new([tr("From the wallpaper"), tr("From the window tiling glow")])
        )
        current = self._settings.get_string("color-source")
        colors.set_selected(sources.index(current) if current in sources else 0)
        colors.connect(
            "notify::selected",
            lambda row, _p: self._settings.set_string("color-source", sources[row.get_selected()]),
        )
        trail = Adw.SwitchRow(
            title=tr("Cursor trail"),
            subtitle=tr(
                "The selection and the text cursor leave a short glowing trail as they move"
            ),
        )
        self._settings.bind("cursor-trail", trail, "active", Gio.SettingsBindFlags.DEFAULT)
        for row in (colors, trail):
            group.add(row)
            self._dependent.append(row)
        return group
