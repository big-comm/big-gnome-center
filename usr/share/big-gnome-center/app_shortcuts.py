# SPDX-License-Identifier: MIT
"""
app_shortcuts.py — keys that open apps, kept by Big Tiling.

The setting is an a{ss} from desktop app id to accelerator. This module
reads and writes it, turns key presses into accelerators GNOME understands,
and finds which shortcut already uses a key.
"""

from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
from gi.repository import Gdk, Gio, GLib, Gtk

KEY = "app-shortcuts"

# GNOME schemas holding keyboard shortcuts.
GNOME_SCHEMAS = (
    "org.gnome.desktop.wm.keybindings",
    "org.gnome.mutter.keybindings",
    "org.gnome.mutter.wayland.keybindings",
    "org.gnome.shell.keybindings",
    "org.gnome.settings-daemon.plugins.media-keys",
)
CUSTOM_SCHEMA = "org.gnome.settings-daemon.plugins.media-keys.custom-keybinding"
LAUNCHER_UUID = "big-launcher@communitybig.org"
LAUNCHER_SCHEMA = "org.communitybig.big-launcher"
# GNOME keys Big Launcher takes while they equal its own.
LAUNCHER_TAKES = {"org.gnome.desktop.wm.keybindings": ("switch-input-source",)}
# Dock and panel extensions whose Super+number keys open apps while their
# "hot-keys" option is on. Their schemas ship only inside the extension.
HOTKEY_SCHEMAS = (
    ("community-dock@communitybig.org", "org.gnome.shell.extensions.dash-to-dock", "Dock"),
    ("community-panel@communitybig.org", "org.gnome.shell.extensions.dash-to-panel", "Panel"),
)

# Super, Control or Alt: Shift alone would take a key away from typing.
_REAL_MODIFIERS = (
    Gdk.ModifierType.SUPER_MASK
    | Gdk.ModifierType.CONTROL_MASK
    | Gdk.ModifierType.ALT_MASK
    | Gdk.ModifierType.META_MASK
    | Gdk.ModifierType.HYPER_MASK
)
_MODIFIER_KEYS = {
    Gdk.KEY_Shift_L,
    Gdk.KEY_Shift_R,
    Gdk.KEY_Control_L,
    Gdk.KEY_Control_R,
    Gdk.KEY_Alt_L,
    Gdk.KEY_Alt_R,
    Gdk.KEY_Meta_L,
    Gdk.KEY_Meta_R,
    Gdk.KEY_Super_L,
    Gdk.KEY_Super_R,
    Gdk.KEY_Hyper_L,
    Gdk.KEY_Hyper_R,
    Gdk.KEY_ISO_Level3_Shift,
    Gdk.KEY_Caps_Lock,
    Gdk.KEY_Num_Lock,
}


def read(settings: Gio.Settings) -> Dict[str, str]:
    return dict(settings.get_value(KEY).unpack())


def write(settings: Gio.Settings, shortcuts: Dict[str, str]) -> None:
    settings.set_value(KEY, GLib.Variant("a{ss}", dict(sorted(shortcuts.items()))))


def parse(accel: str) -> Optional[Tuple[int, int]]:
    """(keyval, modifiers) with a lowercase key, or None when invalid."""
    ok, keyval, mods = Gtk.accelerator_parse(accel or "")
    if not ok or not keyval:
        return None
    return Gdk.keyval_to_lower(keyval), int(mods & Gtk.accelerator_get_default_mod_mask())


def same(a: str, b: str) -> bool:
    pa, pb = parse(a), parse(b)
    return pa is not None and pa == pb


def has_real_modifier(accel: str) -> bool:
    parsed = parse(accel)
    return parsed is not None and bool(parsed[1] & int(_REAL_MODIFIERS))


def is_modifier_key(keyval: int) -> bool:
    return keyval in _MODIFIER_KEYS


def from_event(
    keyval: int, keycode: int, state: Gdk.ModifierType, display: Optional[Gdk.Display] = None
) -> str:
    """The accelerator for a key press. Shift+1 stays Shift+1, not "!"."""
    base = keyval
    display = display or Gdk.Display.get_default()
    if display is not None:
        found, unshifted, *_rest = display.translate_key(keycode, 0, 0)
        if found and unshifted:
            base = unshifted
    mods = state & Gtk.accelerator_get_default_mod_mask()
    return Gtk.accelerator_name(Gdk.keyval_to_lower(base), mods)


def parts(accel: str) -> List[str]:
    """Keycap labels, for example ["Super", "B"]."""
    parsed = parse(accel)
    if parsed is None:
        return []
    keyval, mods = parsed
    names = []
    for mask, name in (
        (Gdk.ModifierType.SUPER_MASK, "Super"),
        (Gdk.ModifierType.CONTROL_MASK, "Ctrl"),
        (Gdk.ModifierType.ALT_MASK, "Alt"),
        (Gdk.ModifierType.META_MASK, "Meta"),
        (Gdk.ModifierType.HYPER_MASK, "Hyper"),
        (Gdk.ModifierType.SHIFT_MASK, "Shift"),
    ):
        if mods & int(mask):
            names.append(name)
    key = Gtk.accelerator_get_label(keyval, 0) or Gdk.keyval_name(keyval) or "?"
    names.append(key.upper() if len(key) == 1 else key)
    return names


# ── who already uses a key ──────────────────────────────────────────────────


def _schema_bindings(
    settings: Gio.Settings, owner: Optional[str] = None, skip: Iterable[str] = ()
) -> List[Tuple[str, str]]:
    found = []
    schema = settings.props.settings_schema
    for key in schema.list_keys():
        if key in skip or schema.get_key(key).get_value_type().dup_string() != "as":
            continue
        label = owner or schema.get_key(key).get_summary() or key
        for accel in settings.get_strv(key):
            if accel:
                found.append((accel, label))
    return found


def _lookup(schema_id: str) -> Optional[Gio.SettingsSchema]:
    source = Gio.SettingsSchemaSource.get_default()
    return source.lookup(schema_id, True) if source else None


def _schema_dirs(uuid: str) -> List[Path]:
    share = Path(__file__).resolve().parents[1]
    rel = Path("gnome-shell/extensions") / uuid / "schemas"
    return [share / rel, Path("/usr/share") / rel, Path.home() / ".local/share" / rel]


def load_extension_settings(uuid: str, schema_id: str) -> Optional[Gio.Settings]:
    """Settings from the system schema, or from the extension's own copy;
    None when neither is installed."""
    default = Gio.SettingsSchemaSource.get_default()
    schema = default.lookup(schema_id, True) if default else None
    if schema is None:
        for directory in _schema_dirs(uuid):
            if not (directory / "gschemas.compiled").exists():
                continue
            try:
                source = Gio.SettingsSchemaSource.new_from_directory(str(directory), default, False)
            except GLib.Error:
                continue
            schema = source.lookup(schema_id, False)
            if schema is not None:
                break
    return Gio.Settings.new_full(schema, None, None) if schema else None


def system_bindings(
    tiling: Optional[Gio.Settings] = None, leave_out: Optional[Dict[str, Iterable[str]]] = None
) -> List[Tuple[str, str]]:
    """(accelerator, what it does) for the GNOME, Big Tiling and Big
    Launcher shortcuts. The app shortcuts are not included. `leave_out`
    maps a GNOME schema to keys not to count."""
    leave_out = leave_out or {}
    found: List[Tuple[str, str]] = []
    for schema_id in GNOME_SCHEMAS:
        if _lookup(schema_id) is None:
            continue
        settings = Gio.Settings.new(schema_id)
        found += _schema_bindings(settings, skip=leave_out.get(schema_id, ()))
        if schema_id.endswith("media-keys") and _lookup(CUSTOM_SCHEMA) is not None:
            for path in settings.get_strv("custom-keybindings"):
                custom = Gio.Settings.new_with_path(CUSTOM_SCHEMA, path)
                accel = custom.get_string("binding")
                if accel:
                    found.append((accel, custom.get_string("name") or accel))
    if tiling is not None:
        found += _schema_bindings(tiling, owner="Big Tiling")
    launcher = load_extension_settings(LAUNCHER_UUID, LAUNCHER_SCHEMA)
    if launcher is not None:
        found += _schema_bindings(launcher, owner="Big Launcher")
    for uuid, schema_id, owner in HOTKEY_SCHEMAS:
        settings = load_extension_settings(uuid, schema_id)
        if settings is None or not settings.props.settings_schema.has_key("hot-keys"):
            continue
        if settings.get_boolean("hot-keys"):
            found += _schema_bindings(settings, owner=owner)
    return found


def find_conflict(
    accel: str,
    bindings: Iterable[Tuple[str, str]],
    shortcuts: Dict[str, str],
    app_id: str,
    app_name=lambda app_id: app_id,
) -> Optional[str]:
    """What already uses `accel`, other than `app_id` itself."""
    for other_id, other in shortcuts.items():
        if other_id != app_id and same(accel, other):
            return app_name(other_id)
    for other, label in bindings:
        if same(accel, other):
            return label
    return None


# ── Big Launcher's own key ──────────────────────────────────────────────────

LAUNCHER_DEFAULT = "<Super>space"


def is_launcher_default(accels: Iterable[str]) -> bool:
    """Whether the launcher still opens with the default Super+Space."""
    accels = [a for a in accels if a]
    return len(accels) == 1 and same(accels[0], LAUNCHER_DEFAULT)


def launcher_conflict(
    accel: str,
    bindings: Iterable[Tuple[str, str]],
    shortcuts: Dict[str, str],
    current: Iterable[str],
    app_name=lambda app_id: app_id,
) -> Optional[str]:
    """What already uses `accel`, leaving out the launcher's current keys,
    which the new choice replaces."""
    current = [a for a in current if a]
    others = [
        (other, label)
        for other, label in bindings
        if not (label == "Big Launcher" and any(same(other, c) for c in current))
    ]
    return find_conflict(accel, others, shortcuts, "", app_name)
