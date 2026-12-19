# SPDX-License-Identifier: MIT
"""Asks for the keys of an app shortcut and checks that they are free."""

from typing import Callable, Optional

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Adw, Gdk, Gtk

import app_shortcuts
from constants import tr


class ShortcutCaptureDialog(Adw.Dialog):
    """Shows the keys as they are pressed; Save is offered only for free keys."""

    def __init__(
        self,
        app_name: str,
        conflict: Callable[[str], Optional[str]],
        on_saved: Callable[[str], None],
        keycaps: Callable[[list], Gtk.Widget],
    ) -> None:
        super().__init__()
        self._conflict = conflict
        self._on_saved = on_saved
        self._keycaps = keycaps
        self._accel = ""

        self.set_title(tr("Shortcut for {app}").format(app=app_name))
        self.set_content_width(460)

        toolbar = Adw.ToolbarView()
        header = Adw.HeaderBar()
        header.set_show_end_title_buttons(False)
        header.set_show_start_title_buttons(False)
        cancel = Gtk.Button(label=tr("Cancel"))
        cancel.connect("clicked", lambda _b: self.close())
        header.pack_start(cancel)
        self._save = Gtk.Button(label=tr("Save"))
        self._save.add_css_class("suggested-action")
        self._save.set_sensitive(False)
        self._save.connect("clicked", self._on_save)
        header.pack_end(self._save)
        toolbar.add_top_bar(header)

        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14)
        box.set_margin_start(24)
        box.set_margin_end(24)
        box.set_margin_top(18)
        box.set_margin_bottom(24)
        icon = Gtk.Image.new_from_icon_name("input-keyboard-symbolic")
        icon.set_pixel_size(48)
        icon.add_css_class("dim-label")
        box.append(icon)
        prompt = Gtk.Label(label=tr("Press the keys, for example Super+B"))
        prompt.add_css_class("title-4")
        prompt.set_wrap(True)
        box.append(prompt)
        self._keys_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
        self._keys_box.set_halign(Gtk.Align.CENTER)
        self._keys_box.set_size_request(-1, 34)
        box.append(self._keys_box)
        self._message = Gtk.Label(
            label=tr(
                "Use Super, Ctrl or Alt with a key. If nothing shows up, the system "
                "already uses those keys. Esc cancels."
            )
        )
        self._message.add_css_class("dim-label")
        self._message.set_wrap(True)
        self._message.set_justify(Gtk.Justification.CENTER)
        box.append(self._message)
        toolbar.set_content(box)
        self.set_child(toolbar)

        keys = Gtk.EventControllerKey()
        keys.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        keys.connect("key-pressed", self._on_key)
        self.add_controller(keys)

    def _show_keys(self, accel: str) -> None:
        child = self._keys_box.get_first_child()
        while child is not None:
            self._keys_box.remove(child)
            child = self._keys_box.get_first_child()
        labels = app_shortcuts.parts(accel)
        if labels:
            self._keys_box.append(self._keycaps(labels))

    def _on_key(self, controller, keyval: int, keycode: int, state: Gdk.ModifierType) -> bool:
        mods = state & Gtk.accelerator_get_default_mod_mask()
        if keyval == Gdk.KEY_Escape and not mods:
            self.close()
            return True
        if app_shortcuts.is_modifier_key(keyval):
            return True
        if keyval in (Gdk.KEY_Return, Gdk.KEY_KP_Enter) and not mods and self._accel:
            self._on_save(None)
            return True
        display = controller.get_widget().get_display()
        accel = app_shortcuts.from_event(keyval, keycode, state, display)
        self._show_keys(accel)
        self._accel = ""
        self._save.set_sensitive(False)
        self._message.remove_css_class("error")
        if not app_shortcuts.has_real_modifier(accel):
            self._message.set_label(tr("Hold Super, Ctrl or Alt together with the key."))
            self._message.add_css_class("error")
            return True
        used_by = self._conflict(accel)
        if used_by:
            self._message.set_label(tr("Already used by: {what}").format(what=used_by))
            self._message.add_css_class("error")
            return True
        self._accel = accel
        self._save.set_sensitive(True)
        self._message.set_label(tr("Free. Press Enter or Save."))
        return True

    def _on_save(self, _button) -> None:
        if not self._accel:
            return
        accel = self._accel
        self.close()
        self._on_saved(accel)
