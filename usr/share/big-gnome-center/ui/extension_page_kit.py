# SPDX-License-Identifier: MIT
"""
ui/extension_page_kit.py — pieces shared by the pages of bundled extensions.

Big Tiling and Big Launcher keep their behavior in GNOME Shell; their pages
here edit the extension's GSettings and show its keys as keycaps.

DEVELOPER NOTE - DO NOT name any variable `_` in this file.
"""

from typing import Callable, Iterable, List, Optional, Set, Tuple

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Adw, Gdk, Gio, GLib, Gtk

from app_shortcuts import load_extension_settings  # noqa: F401  (pages import it from here)
from constants import tr
from extension_manager import ExtMgr

KEYCAP_CSS = """
.bt-keycap {
  min-width: 18px;
  padding: 2px 8px;
  border-radius: 6px;
  font-family: monospace;
  font-size: 0.85em;
  font-weight: 600;
  background: alpha(@window_fg_color, 0.08);
  box-shadow: inset 0 -2px alpha(@window_fg_color, 0.18);
}
.bt-plus { opacity: 0.5; }
"""

_installed: Set[str] = set()


def install_css(name: str, css: str) -> None:
    """Adds a style sheet to the display once per name."""
    if name in _installed:
        return
    display = Gdk.Display.get_default()
    if display is None:
        return
    provider = Gtk.CssProvider()
    provider.load_from_string(css)
    Gtk.StyleContext.add_provider_for_display(
        display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    )
    _installed.add(name)


def keycap(text: str) -> Gtk.Label:
    label = Gtk.Label(label=text)
    label.add_css_class("bt-keycap")
    return label


def keys(*parts: str) -> Gtk.Box:
    """Keycaps joined by '+'; 'arrows' becomes the four arrow keys and
    'plusminus' the = and - keys."""
    install_css("keycaps", KEYCAP_CSS)
    box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=4)
    box.set_valign(Gtk.Align.CENTER)
    for index, part in enumerate(parts):
        if index:
            plus = Gtk.Label(label="+")
            plus.add_css_class("bt-plus")
            box.append(plus)
        if part == "arrows":
            for arrow in ("←", "↑", "↓", "→"):
                box.append(keycap(arrow))
        elif part == "plusminus":
            for key in ("=", "−"):
                box.append(keycap(key))
        else:
            box.append(keycap(part))
    return box


class ExtensionPage(Gtk.Box):
    """A page for one bundled extension: a header, a switch that turns the
    extension on or off, and rows that only apply while it is on."""

    def __init__(self, pool, toast_cb, uuid: str, settings: Optional[Gio.Settings]) -> None:
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=0)
        self._pool = pool
        self._toast = toast_cb
        self._uuid = uuid
        self._settings = settings
        self._dependent: List[Gtk.Widget] = []
        self._master: Optional[Adw.SwitchRow] = None

    def _build_page(
        self,
        icon_name: str,
        title: str,
        description: str,
        unavailable: str,
        groups: Callable[[], Iterable[Gtk.Widget]],
    ) -> None:
        scroll = Gtk.ScrolledWindow(vexpand=True)
        scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        clamp = Adw.Clamp(maximum_size=860, tightening_threshold=600)
        content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=22)
        content.set_margin_start(22)
        content.set_margin_end(22)
        content.set_margin_top(8)
        content.set_margin_bottom(22)
        clamp.set_child(content)
        scroll.set_child(clamp)
        self.append(scroll)

        header = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
        icon = Gtk.Image.new_from_icon_name(icon_name)
        icon.set_pixel_size(24)
        header.append(icon)
        labels = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
        heading = Gtk.Label(label=title, halign=Gtk.Align.START)
        heading.add_css_class("title-3")
        labels.append(heading)
        text = Gtk.Label(label=description, halign=Gtk.Align.START, wrap=True)
        text.add_css_class("dim-label")
        labels.append(text)
        header.append(labels)
        content.append(header)

        if self._settings is None:
            content.append(
                Adw.StatusPage(
                    icon_name="dialog-information-symbolic",
                    title=tr("Not available in this session"),
                    description=unavailable,
                )
            )
            return
        for group in groups():
            content.append(group)
        self._sync_sensitivity()

    def _master_row(
        self, title: str, subtitle: str, toggled: Tuple[str, str, str]
    ) -> Adw.SwitchRow:
        """The on/off switch. `toggled`: the enabled, disabled and failed
        ("{message}") toasts."""
        self._toggled = toggled
        self._master = Adw.SwitchRow(title=title, subtitle=subtitle)
        self._master.set_active(ExtMgr.is_enabled(self._uuid))
        self._master_handler = self._master.connect("notify::active", self._on_master_changed)
        return self._master

    def refresh(self) -> None:
        """The extension was turned on or off outside this page."""
        if self._master is None:
            return
        self._master.handler_block(self._master_handler)
        self._master.set_active(ExtMgr.is_enabled(self._uuid))
        self._master.handler_unblock(self._master_handler)
        self._sync_sensitivity()

    def _on_master_changed(self, row: Adw.SwitchRow, _prop) -> None:
        enable = row.get_active()
        self._sync_sensitivity()

        def task() -> None:
            ok, message = ExtMgr.set_enabled(self._uuid, enable)
            GLib.idle_add(self._finish_toggle, enable, ok, message)

        self._pool.submit(task)

    def _finish_toggle(self, enable: bool, ok: bool, message: str) -> bool:
        enabled, disabled, failed = self._toggled
        if ok:
            self._toast(enabled if enable else disabled)
        else:
            self._toast(failed.format(message=message))
            # Put the switch back without asking GNOME again.
            self.refresh()
        return GLib.SOURCE_REMOVE

    def _sync_sensitivity(self) -> None:
        active = self._master is not None and self._master.get_active()
        for row in self._dependent:
            row.set_sensitive(active)
