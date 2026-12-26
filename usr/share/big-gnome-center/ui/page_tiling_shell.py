# SPDX-License-Identifier: MIT
"""
ui/page_tiling_shell.py — Embedded Tiling Shell v18.0 settings groups.

Rendered inside TilingPage ("Window tiling") and bound to
org.communitybig.big-tiling.tilingshell (plus org.communitybig.big-tiling's
tilingshell-enabled master toggle).

DEVELOPER NOTE - DO NOT name any variable `_` in this file.
"""

import json
import subprocess
from pathlib import Path
from typing import Callable, List, Optional, Tuple

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Adw, Gdk, Gio, GLib, Gtk

import app_shortcuts
from constants import tr
from ui.dialog_shortcut_capture import ShortcutCaptureDialog
from ui.extension_page_kit import keys, load_extension_settings

TILING_UUID = "big-tiling@communitybig.org"
TILINGSHELL_SCHEMA = "org.communitybig.big-tiling.tilingshell"
TILINGSHELL_DCONF_PATH = "/org/communitybig/big-tiling/tilingshell/"
TILINGSHELL_DBUS_NAME = "org.gnome.Shell"
TILINGSHELL_DBUS_PATH = "/org/communitybig/BigTiling/TilingShell"
TILINGSHELL_DBUS_IFACE = "org.communitybig.BigTiling.TilingShell"

EXCLUDED_EXPORT_KEYS = {
    "layouts-json",
    "last-version-name-installed",
    "overridden-settings",
}

ACTIVATION_OPTIONS = [
    ("-1", tr("None")),
    ("0", tr("Ctrl")),
    ("1", tr("Alt")),
    ("2", tr("Super")),
    ("3", tr("Right button")),
]

EDGE_MODES = [
    ("default", tr("Default")),
    ("adaptive", tr("Adaptive")),
    ("granular", tr("Granular")),
]

SHORTCUT_ITEMS: List[Tuple[str, str]] = [
    ("move-window-right", tr("Move focused window right")),
    ("move-window-left", tr("Move focused window left")),
    ("move-window-up", tr("Move focused window up")),
    ("move-window-down", tr("Move focused window down")),
    ("span-window-right", tr("Span focused window right")),
    ("span-window-left", tr("Span focused window left")),
    ("span-window-up", tr("Span focused window up")),
    ("span-window-down", tr("Span focused window down")),
    ("span-window-all-tiles", tr("Span all tiles")),
    ("untile-window", tr("Untile focused window")),
    ("untile-all-windows", tr("Untile all windows")),
    ("move-window-center", tr("Move window to center")),
    ("focus-window-right", tr("Focus window right")),
    ("focus-window-left", tr("Focus window left")),
    ("focus-window-up", tr("Focus window up")),
    ("focus-window-down", tr("Focus window down")),
    ("focus-window-next", tr("Focus next window")),
    ("focus-window-prev", tr("Focus previous window")),
    ("highlight-current-window", tr("Highlight focused window")),
    ("cycle-layouts", tr("Cycle layouts forward")),
    ("cycle-layouts-backward", tr("Cycle layouts backward")),
]


class TilingShellSection:
    """Builds and synchronizes all Libadwaita groups for embedded Tiling Shell."""

    def __init__(
        self,
        host_settings: Gio.Settings,
        get_root: Callable[[], Optional[Gtk.Widget]],
        toast_cb: Callable[[str], None],
    ) -> None:
        self._host = host_settings
        self._get_root = get_root
        self._toast = toast_cb
        self._ts: Optional[Gio.Settings] = load_extension_settings(TILING_UUID, TILINGSHELL_SCHEMA)
        self._sub_dependent: List[Gtk.Widget] = []
        self._all_dependent: List[Gtk.Widget] = []
        self._host_enabled = True
        self._syncing_color = False

    @property
    def available(self) -> bool:
        return self._ts is not None

    @property
    def dependent_widgets(self) -> List[Gtk.Widget]:
        return self._all_dependent

    def build_groups(self) -> List[Adw.PreferencesGroup]:
        if self._ts is None:
            return []
        self._sub_dependent = []
        self._all_dependent = []
        groups = [
            self._master_and_layouts_group(),
            self._appearance_group(),
            self._behavior_group(),
            self._edges_group(),
            self._suggestions_group(),
            self._shortcuts_group(),
            self._backup_group(),
        ]
        self._host.connect("changed::tilingshell-enabled", lambda *args: self._sync_enabled())
        self._sync_enabled()
        return groups

    def set_host_enabled(self, enabled: bool) -> None:
        self._host_enabled = enabled
        self._sync_enabled()

    def _sync_enabled(self) -> None:
        ts_on = self._host.get_boolean("tilingshell-enabled")
        effective = self._host_enabled and ts_on
        for widget in self._sub_dependent:
            widget.set_sensitive(effective)

    def _track(self, widget: Gtk.Widget, master_only: bool = False) -> Gtk.Widget:
        if master_only:
            self._all_dependent.append(widget)
        else:
            self._sub_dependent.append(widget)
        return widget

    # ── 1. Master + Layouts ─────────────────────────────────────────────────

    def _master_and_layouts_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(
            title=tr("Tiling Shell"),
            description=tr(
                "Snap Assistant, layout editor, active screen edges and window suggestions "
                "for free workspaces. Big Tiling stays in charge of Super+T workspaces."
            ),
        )
        master = Adw.SwitchRow(
            title=tr("Enable Tiling Shell"),
            subtitle=tr("Use the embedded Tiling Shell engine on free workspaces"),
        )
        self._host.bind("tilingshell-enabled", master, "active", Gio.SettingsBindFlags.DEFAULT)
        group.add(self._track(master, master_only=True))

        edit_row = Adw.ActionRow(
            title=tr("Edit layouts"),
            subtitle=tr("Open the visual layout editor on the desktop"),
            activatable=True,
        )
        edit_btn = Gtk.Button(label=tr("Open editor"))
        edit_btn.set_valign(Gtk.Align.CENTER)
        edit_btn.add_css_class("suggested-action")
        edit_btn.connect("clicked", lambda btn: self._open_layout_editor())
        edit_row.add_suffix(edit_btn)
        edit_row.set_activatable_widget(edit_btn)
        group.add(self._track(edit_row))

        actions_row = Adw.ActionRow(
            title=tr("Manage layouts"),
            subtitle=tr("Export, import or restore the default layouts JSON"),
        )
        btn_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        btn_box.set_valign(Gtk.Align.CENTER)
        exp_btn = Gtk.Button(label=tr("Export"))
        exp_btn.connect("clicked", lambda btn: self._export_layouts())
        imp_btn = Gtk.Button(label=tr("Import"))
        imp_btn.connect("clicked", lambda btn: self._import_layouts())
        rst_btn = Gtk.Button(label=tr("Reset"))
        rst_btn.add_css_class("destructive-action")
        rst_btn.connect("clicked", lambda btn: self._reset_layouts())
        btn_box.append(exp_btn)
        btn_box.append(imp_btn)
        btn_box.append(rst_btn)
        actions_row.add_suffix(btn_box)
        group.add(self._track(actions_row))
        return group

    # ── 2. Appearance ───────────────────────────────────────────────────────

    def _appearance_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(title=tr("Tiling Shell appearance"))
        group.add(
            self._track(
                self._switch_row(
                    "show-indicator",
                    tr("Show indicator in top bar"),
                    tr("Display the Tiling Shell layout selector menu in the top bar"),
                )
            )
        )
        group.add(self._track(self._spin_row("inner-gaps", tr("Inner gaps"), 0, 32, 1)))
        group.add(self._track(self._spin_row("outer-gaps", tr("Outer gaps"), 0, 32, 1)))

        blur_exp = Adw.ExpanderRow(
            title=tr("Blur"),
            subtitle=tr("Blur effects on the Snap Assistant and selected tile preview"),
        )
        blur_exp.add_row(
            self._switch_row("enable-blur-snap-assistant", tr("Blur Snap Assistant"))
        )
        blur_exp.add_row(
            self._switch_row("enable-blur-selected-tilepreview", tr("Blur tile preview"))
        )
        group.add(self._track(blur_exp))

        group.add(
            self._track(
                self._spin_row(
                    "snap-assistant-threshold",
                    tr("Snap Assistant threshold"),
                    0,
                    200,
                    2,
                    signed=True,
                    subtitle=tr("Distance to open, enlarge and close the Snap Assistant"),
                )
            )
        )

        border_exp = Adw.ExpanderRow(
            title=tr("Focused window border"),
            subtitle=tr("Highlight the focused window with a border"),
        )
        border_exp.add_row(self._switch_row("enable-window-border", tr("Enable window border")))
        border_exp.add_row(
            self._switch_row("enable-smart-window-border-radius", tr("Smart border radius"))
        )
        border_exp.add_row(self._spin_row("window-border-width", tr("Border width"), 1, 12, 1))
        border_exp.add_row(
            self._switch_row("window-use-custom-border-color", tr("Use custom border color"))
        )
        border_exp.add_row(self._color_row("window-border-color", tr("Border color")))
        group.add(self._track(border_exp))

        anim_exp = Adw.ExpanderRow(
            title=tr("Animations"),
            subtitle=tr("Animation durations for Snap Assistant and tile previews"),
        )
        anim_exp.add_row(
            self._spin_row(
                "snap-assistant-animation-time",
                tr("Snap Assistant animation (ms)"),
                0,
                1000,
                10,
            )
        )
        anim_exp.add_row(
            self._spin_row(
                "tile-preview-animation-time",
                tr("Tile preview animation (ms)"),
                0,
                1000,
                10,
            )
        )
        group.add(self._track(anim_exp))
        return group

    # ── 3. Behavior ─────────────────────────────────────────────────────────

    def _behavior_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(title=tr("Behavior"))
        rows = [
            self._switch_row(
                "enable-snap-assist",
                tr("Enable Snap Assistant"),
                tr("Drag a window to the top of the screen to choose a layout"),
            ),
            self._switch_row(
                "snap-assist-sync-layout",
                tr("Sync layout from Snap Assistant"),
                tr("Update the active desktop layout when snapping from the assistant"),
            ),
            self._switch_row(
                "enable-tiling-system",
                tr("Enable tiling system"),
                tr("Hold the activation key while dragging to tile over the active layout"),
            ),
            self._activation_key_row(
                "tiling-system-activation-key",
                tr("Tiling system activation key"),
                "0",
            ),
            self._activation_key_row(
                "tiling-system-deactivation-key",
                tr("Tiling system deactivation key"),
                "-1",
            ),
            self._switch_row(
                "enable-span-multiple-tiles",
                tr("Span multiple tiles"),
                tr("Hold the activation key to span a window across adjacent tiles"),
            ),
            self._activation_key_row(
                "span-multiple-tiles-activation-key",
                tr("Span multiple tiles key"),
                "1",
            ),
            self._switch_row(
                "enable-autotiling",
                tr("Auto-tile new windows"),
                tr("Place new windows into the best vacant tile on free workspaces"),
            ),
            self._switch_row(
                "resize-complementing-windows",
                tr("Resize complementing windows"),
                tr("Resize neighboring tiled windows together when dragging a shared edge"),
            ),
            self._switch_row(
                "restore-window-original-size",
                tr("Restore original window size"),
                tr("Give windows back their previous size when dragged out of a tile"),
            ),
            self._switch_row(
                "sync-layout-across-workspaces",
                tr("Sync layout across workspaces"),
                tr("Apply layout changes to all workspaces instead of only the active one"),
            ),
            self._switch_row(
                "raise-together",
                tr("Raise tiled windows together"),
                tr("Bring all tiled windows forward when one of them is raised"),
            ),
            self._switch_row(
                "raise-together-current-monitor-only",
                tr("Raise together on current monitor only"),
                tr("Limit raise-together to windows on the same monitor"),
            ),
            self._switch_row(
                "override-window-menu",
                tr("Add tiling actions to window menu"),
                tr("Show Snap Assistant layouts when right-clicking a window titlebar"),
            ),
            self._switch_row(
                "override-alt-tab",
                tr("Show tiled group in Alt+Tab"),
                tr("Include grouped tiled windows inside the Alt+Tab switcher"),
            ),
        ]
        for row in rows:
            group.add(self._track(row))
        return group

    # ── 4. Active screen edges ──────────────────────────────────────────────

    def _edges_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(title=tr("Active screen edges"))
        group.add(
            self._track(
                self._switch_row(
                    "active-screen-edges",
                    tr("Active screen edges"),
                    tr("Snap windows by dragging them to the edges or corners of the screen"),
                )
            )
        )
        group.add(
            self._track(
                self._switch_row(
                    "top-edge-maximize",
                    tr("Maximize at top edge"),
                    tr("Drag windows against the top edge to maximize them"),
                )
            )
        )
        group.add(
            self._track(
                self._spin_row(
                    "quarter-tiling-threshold",
                    tr("Quarter tiling threshold (%)"),
                    1,
                    40,
                    1,
                )
            )
        )
        group.add(self._track(self._spin_row("edge-tiling-offset", tr("Edge tiling offset"), 0, 32, 1)))
        group.add(self._track(self._edge_mode_row()))
        return group

    # ── 5. Window suggestions ───────────────────────────────────────────────

    def _suggestions_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(
            title=tr("Window suggestions"),
            description=tr("Suggest open windows to fill remaining empty tiles after snapping"),
        )
        for key, title in (
            ("enable-tiling-system-windows-suggestions", tr("Suggestions for tiling system")),
            ("enable-snap-assistant-windows-suggestions", tr("Suggestions for Snap Assistant")),
            ("enable-screen-edges-windows-suggestions", tr("Suggestions for active screen edges")),
        ):
            group.add(self._track(self._switch_row(key, title)))
        return group

    # ── 6. Shortcuts ────────────────────────────────────────────────────────

    def _shortcuts_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(title=tr("Tiling Shell shortcuts"))
        group.add(
            self._track(
                self._switch_row(
                    "enable-move-keybindings",
                    tr("Enable Tiling Shell shortcuts"),
                    tr("On free workspaces, use Tiling Shell keyboard shortcuts to tile and focus"),
                )
            )
        )
        group.add(
            self._track(
                self._switch_row(
                    "enable-wraparound-focus",
                    tr("Wraparound focus"),
                    tr("Wrap focus from the last window back to the first"),
                )
            )
        )
        group.add(
            self._track(
                self._switch_row(
                    "enable-directional-focus-tiled-only",
                    tr("Directional focus on tiled windows only"),
                    tr("Restrict directional focus shortcuts to tiled windows"),
                )
            )
        )
        row = Adw.ActionRow(
            title=tr("Customize shortcuts"),
            subtitle=tr("View and edit all Tiling Shell keyboard shortcuts"),
            activatable=True,
        )
        btn = Gtk.Button(label=tr("View and customize all shortcuts"))
        btn.set_valign(Gtk.Align.CENTER)
        btn.connect("clicked", lambda widget: self._open_shortcuts_dialog())
        row.add_suffix(btn)
        row.set_activatable_widget(btn)
        group.add(self._track(row))
        return group

    # ── 7. Import / Export / Reset ──────────────────────────────────────────

    def _backup_group(self) -> Adw.PreferencesGroup:
        group = Adw.PreferencesGroup(title=tr("Backup and reset"))
        row = Adw.ActionRow(
            title=tr("Tiling Shell settings"),
            subtitle=tr("Export or import settings via dconf, or restore all defaults"),
        )
        box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        box.set_valign(Gtk.Align.CENTER)
        exp_btn = Gtk.Button(label=tr("Export"))
        exp_btn.connect("clicked", lambda widget: self._export_settings())
        imp_btn = Gtk.Button(label=tr("Import"))
        imp_btn.connect("clicked", lambda widget: self._import_settings())
        rst_btn = Gtk.Button(label=tr("Reset"))
        rst_btn.add_css_class("destructive-action")
        rst_btn.connect("clicked", lambda widget: self._reset_settings())
        box.append(exp_btn)
        box.append(imp_btn)
        box.append(rst_btn)
        row.add_suffix(box)
        group.add(self._track(row))
        return group

    # ── Widget helpers ──────────────────────────────────────────────────────

    def _switch_row(self, key: str, title: str, subtitle: str = "") -> Adw.SwitchRow:
        row = Adw.SwitchRow(title=title)
        if subtitle:
            row.set_subtitle(subtitle)
        self._ts.bind(key, row, "active", Gio.SettingsBindFlags.DEFAULT)
        return row

    def _spin_row(
        self,
        key: str,
        title: str,
        low: int,
        high: int,
        step: int,
        signed: bool = False,
        subtitle: str = "",
    ) -> Adw.SpinRow:
        row = Adw.SpinRow.new_with_range(low, high, step)
        row.set_title(title)
        if subtitle:
            row.set_subtitle(subtitle)
        current = self._ts.get_int(key) if signed else self._ts.get_uint(key)
        row.set_value(current)

        def on_value(widget: Adw.SpinRow, prop) -> None:
            val = int(round(widget.get_value()))
            if signed:
                self._ts.set_int(key, val)
            else:
                self._ts.set_uint(key, max(0, val))

        handler = row.connect("notify::value", on_value)

        def on_setting(*args) -> None:
            now = self._ts.get_int(key) if signed else self._ts.get_uint(key)
            if int(round(row.get_value())) != now:
                row.handler_block(handler)
                row.set_value(now)
                row.handler_unblock(handler)

        self._ts.connect(f"changed::{key}", on_setting)
        return row

    def _activation_key_row(self, key: str, title: str, default_code: str) -> Adw.ComboRow:
        codes = [item[0] for item in ACTIVATION_OPTIONS]
        labels = [item[1] for item in ACTIVATION_OPTIONS]
        row = Adw.ComboRow(title=title, model=Gtk.StringList.new(labels))
        vals = self._ts.get_strv(key)
        current = vals[0] if vals else default_code
        row.set_selected(codes.index(current) if current in codes else 0)

        def on_selected(widget: Adw.ComboRow, prop) -> None:
            idx = min(widget.get_selected(), len(codes) - 1)
            self._ts.set_strv(key, [codes[idx]])

        handler = row.connect("notify::selected", on_selected)

        def on_setting(*args) -> None:
            updated = self._ts.get_strv(key)
            code = updated[0] if updated else default_code
            idx = codes.index(code) if code in codes else 0
            if row.get_selected() != idx:
                row.handler_block(handler)
                row.set_selected(idx)
                row.handler_unblock(handler)

        self._ts.connect(f"changed::{key}", on_setting)
        return row

    def _edge_mode_row(self) -> Adw.ComboRow:
        codes = [item[0] for item in EDGE_MODES]
        labels = [item[1] for item in EDGE_MODES]
        row = Adw.ComboRow(
            title=tr("Edge tiling mode"),
            subtitle=tr("Default (halves/quarters), Adaptive (by column) or Granular (exact tile)"),
            model=Gtk.StringList.new(labels),
        )
        current = self._ts.get_string("edge-tiling-mode")
        row.set_selected(codes.index(current) if current in codes else 0)

        def on_selected(widget: Adw.ComboRow, prop) -> None:
            idx = min(widget.get_selected(), len(codes) - 1)
            self._ts.set_string("edge-tiling-mode", codes[idx])

        handler = row.connect("notify::selected", on_selected)

        def on_setting(*args) -> None:
            code = self._ts.get_string("edge-tiling-mode")
            idx = codes.index(code) if code in codes else 0
            if row.get_selected() != idx:
                row.handler_block(handler)
                row.set_selected(idx)
                row.handler_unblock(handler)

        self._ts.connect("changed::edge-tiling-mode", on_setting)
        return row

    def _color_row(self, key: str, title: str) -> Adw.ActionRow:
        row = Adw.ActionRow(title=title)
        button = Gtk.ColorDialogButton(dialog=Gtk.ColorDialog(with_alpha=False))
        button.set_valign(Gtk.Align.CENTER)
        button.update_property([Gtk.AccessibleProperty.LABEL], [title])

        def sync(*args) -> None:
            rgba = Gdk.RGBA()
            if rgba.parse(self._ts.get_string(key)):
                self._syncing_color = True
                button.set_rgba(rgba)
                self._syncing_color = False

        def on_color(widget: Gtk.ColorDialogButton, prop) -> None:
            if self._syncing_color:
                return
            rgba = widget.get_rgba()
            value = "#{:02x}{:02x}{:02x}".format(
                round(rgba.red * 255),
                round(rgba.green * 255),
                round(rgba.blue * 255),
            )
            if value.lower() != self._ts.get_string(key).lower():
                self._ts.set_string(key, value)

        button.connect("notify::rgba", on_color)
        self._ts.connect(f"changed::{key}", sync)
        sync()
        row.add_suffix(button)
        return row

    # ── Actions ─────────────────────────────────────────────────────────────

    def _open_layout_editor(self) -> None:
        try:
            bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            bus.call_sync(
                TILINGSHELL_DBUS_NAME,
                TILINGSHELL_DBUS_PATH,
                TILINGSHELL_DBUS_IFACE,
                "openLayoutEditor",
                None,
                None,
                Gio.DBusCallFlags.NONE,
                1500,
                None,
            )
        except GLib.Error as err:
            self._toast(
                tr("Could not open the layout editor. Make sure Big Tiling is active: {msg}").format(
                    msg=err.message
                )
            )

    def _save_dialog(self, title: str, suggested: str, on_path: Callable[[Path], None]) -> None:
        root = self._get_root()
        if root is None:
            return
        dialog = Gtk.FileDialog(title=title, initial_name=suggested)

        def finish(dlg: Gtk.FileDialog, res) -> None:
            try:
                gfile = dlg.save_finish(res)
            except GLib.Error:
                return
            path = gfile.get_path() if gfile else None
            if path:
                on_path(Path(path))

        dialog.save(root, None, finish)

    def _open_dialog(self, title: str, on_path: Callable[[Path], None]) -> None:
        root = self._get_root()
        if root is None:
            return
        dialog = Gtk.FileDialog(title=title)

        def finish(dlg: Gtk.FileDialog, res) -> None:
            try:
                gfile = dlg.open_finish(res)
            except GLib.Error:
                return
            path = gfile.get_path() if gfile else None
            if path:
                on_path(Path(path))

        dialog.open(root, None, finish)

    def _export_layouts(self) -> None:
        def write(path: Path) -> None:
            try:
                data = self._ts.get_string("layouts-json")
                path.write_text(data, encoding="utf-8")
                self._toast(tr("Layouts exported"))
            except OSError as err:
                self._toast(tr("Could not export layouts: {msg}").format(msg=err))

        self._save_dialog(tr("Export layouts"), "tilingshell-layouts.json", write)

    def _import_layouts(self) -> None:
        def read(path: Path) -> None:
            try:
                raw = path.read_text(encoding="utf-8")
                parsed = json.loads(raw)
                if not isinstance(parsed, list) or not parsed:
                    raise ValueError(tr("Expected a non-empty JSON list of layouts"))
                self._ts.set_string("layouts-json", json.dumps(parsed))
                self._toast(tr("Layouts imported"))
            except (OSError, ValueError, json.JSONDecodeError) as err:
                self._toast(tr("Could not import layouts: {msg}").format(msg=err))

        self._open_dialog(tr("Import layouts"), read)

    def _reset_layouts(self) -> None:
        self._ts.reset("layouts-json")
        self._toast(tr("Default layouts restored"))

    def _export_settings(self) -> None:
        def write(path: Path) -> None:
            try:
                res = subprocess.run(
                    ["dconf", "dump", TILINGSHELL_DCONF_PATH],
                    capture_output=True,
                    text=True,
                    check=True,
                )
                lines = []
                for line in res.stdout.splitlines():
                    key_name = line.split("=", 1)[0].strip() if "=" in line else ""
                    if key_name in EXCLUDED_EXPORT_KEYS:
                        continue
                    lines.append(line)
                path.write_text("\n".join(lines) + "\n", encoding="utf-8")
                self._toast(tr("Tiling Shell settings exported"))
            except (OSError, subprocess.SubprocessError) as err:
                self._toast(tr("Could not export settings: {msg}").format(msg=err))

        self._save_dialog(tr("Export Tiling Shell settings"), "tilingshell-settings.dconf", write)

    def _import_settings(self) -> None:
        def read(path: Path) -> None:
            try:
                content = path.read_text(encoding="utf-8")
                subprocess.run(
                    ["dconf", "load", TILINGSHELL_DCONF_PATH],
                    input=content,
                    text=True,
                    check=True,
                )
                self._toast(tr("Tiling Shell settings imported"))
            except (OSError, subprocess.SubprocessError) as err:
                self._toast(tr("Could not import settings: {msg}").format(msg=err))

        self._open_dialog(tr("Import Tiling Shell settings"), read)

    def _reset_settings(self) -> None:
        schema = self._ts.props.settings_schema
        for key in schema.list_keys():
            if key in EXCLUDED_EXPORT_KEYS:
                continue
            self._ts.reset(key)
        self._toast(tr("Tiling Shell settings reset to defaults"))

    def _open_shortcuts_dialog(self) -> None:
        root = self._get_root()
        if root is None:
            return
        dialog = Adw.Dialog(title=tr("Tiling Shell shortcuts"))
        dialog.set_content_width(560)
        dialog.set_content_height(620)

        toolbar = Adw.ToolbarView()
        header = Adw.HeaderBar()
        toolbar.add_top_bar(header)

        scroll = Gtk.ScrolledWindow(vexpand=True)
        scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        clamp = Adw.Clamp(maximum_size=520)
        group = Adw.PreferencesGroup()
        group.set_margin_start(16)
        group.set_margin_end(16)
        group.set_margin_top(12)
        group.set_margin_bottom(16)

        for key, title in SHORTCUT_ITEMS:
            row = Adw.ActionRow(title=title)
            holder = Gtk.Box()
            holder.set_valign(Gtk.Align.CENTER)
            row.add_suffix(holder)

            def make_refresh(setting_key: str, box: Gtk.Box):
                def refresh(*args) -> None:
                    child = box.get_first_child()
                    while child is not None:
                        box.remove(child)
                        child = box.get_first_child()
                    accels = [a for a in self._ts.get_strv(setting_key) if a]
                    parts = app_shortcuts.parts(accels[0]) if accels else []
                    box.append(keys(*parts) if parts else Gtk.Label(label=tr("Off")))

                return refresh

            refresh_fn = make_refresh(key, holder)
            self._ts.connect(f"changed::{key}", refresh_fn)
            refresh_fn()

            def make_edit(setting_key: str, row_title: str):
                def open_capture(widget: Gtk.Button) -> None:
                    def on_saved(accel: str) -> None:
                        self._ts.set_strv(setting_key, [accel])

                    ShortcutCaptureDialog(
                        row_title,
                        lambda accel: None,
                        on_saved,
                        lambda parts_list: keys(*parts_list),
                    ).present(dialog)

                return open_capture

            def make_clear(setting_key: str):
                def clear(widget: Gtk.Button) -> None:
                    self._ts.set_strv(setting_key, [""])

                return clear

            edit_btn = Gtk.Button(icon_name="document-edit-symbolic")
            edit_btn.add_css_class("flat")
            edit_btn.set_valign(Gtk.Align.CENTER)
            edit_btn.set_tooltip_text(tr("Change the keys"))
            edit_btn.connect("clicked", make_edit(key, title))
            row.add_suffix(edit_btn)

            clear_btn = Gtk.Button(icon_name="edit-clear-symbolic")
            clear_btn.add_css_class("flat")
            clear_btn.set_valign(Gtk.Align.CENTER)
            clear_btn.set_tooltip_text(tr("Clear shortcut"))
            clear_btn.connect("clicked", make_clear(key))
            row.add_suffix(clear_btn)

            group.add(row)

        clamp.set_child(group)
        scroll.set_child(clamp)
        toolbar.set_content(scroll)
        dialog.set_child(toolbar)
        dialog.present(root)
