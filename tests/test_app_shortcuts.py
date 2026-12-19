# SPDX-License-Identifier: MIT
"""App shortcuts edited in the Center: accelerators and conflicts."""

import subprocess
from pathlib import Path

import pytest

gi = pytest.importorskip("gi")
gi.require_version("Gio", "2.0")
from gi.repository import Gio  # noqa: E402

import app_shortcuts  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
SCHEMA_DIR = ROOT / "usr/share/gnome-shell/extensions/big-tiling@communitybig.org/schemas"


def test_same_accelerator_in_different_spellings():
    assert app_shortcuts.same("<Super>b", "<super>B")
    assert app_shortcuts.same("<Primary><Alt>t", "<Control><Alt>t")
    assert not app_shortcuts.same("<Super>b", "<Super><Shift>b")
    assert not app_shortcuts.same("<Super>b", "nonsense<")


def test_a_real_modifier_is_required():
    assert app_shortcuts.has_real_modifier("<Super>b")
    assert app_shortcuts.has_real_modifier("<Control>F5")
    assert not app_shortcuts.has_real_modifier("<Shift>a")
    assert not app_shortcuts.has_real_modifier("b")
    assert not app_shortcuts.has_real_modifier("")


def test_keycap_labels():
    assert app_shortcuts.parts("<Super><Shift>b") == ["Super", "Shift", "B"]
    assert app_shortcuts.parts("<Primary><Alt>t") == ["Ctrl", "Alt", "T"]
    assert app_shortcuts.parts("") == []


def test_conflicts_name_what_uses_the_key():
    bindings = [("<Super>w", "Close window"), ("<Super>t", "Big Tiling")]
    shortcuts = {"firefox.desktop": "<Super>b", "nautilus.desktop": "<Super>f"}
    names = {"firefox.desktop": "Firefox"}

    def find(accel, app_id):
        return app_shortcuts.find_conflict(
            accel, bindings, shortcuts, app_id, app_name=lambda i: names.get(i, i)
        )

    assert find("<super>W", "x.desktop") == "Close window"
    assert find("<Super>b", "nautilus.desktop") == "Firefox"
    # Giving an app its own key again is not a conflict.
    assert find("<Super>b", "firefox.desktop") is None
    assert find("<Super>e", "x.desktop") is None


def test_read_and_write_the_setting(tmp_path):
    subprocess.run(
        ["glib-compile-schemas", "--targetdir", str(tmp_path), str(SCHEMA_DIR)], check=True
    )
    source = Gio.SettingsSchemaSource.new_from_directory(str(tmp_path), None, False)
    schema = source.lookup("org.communitybig.big-tiling", False)
    backend = Gio.memory_settings_backend_new()
    settings = Gio.Settings.new_full(schema, backend, None)

    assert app_shortcuts.read(settings) == {}
    app_shortcuts.write(settings, {"b.desktop": "<Super>b", "a.desktop": "<Super>a"})
    assert app_shortcuts.read(settings) == {"a.desktop": "<Super>a", "b.desktop": "<Super>b"}
    assert settings.get_value("app-shortcuts").get_type_string() == "a{ss}"
    assert settings.get_strv("close-window") == ["<Super>w"]


def test_big_tiling_keys_count_as_used(tmp_path):
    subprocess.run(
        ["glib-compile-schemas", "--targetdir", str(tmp_path), str(SCHEMA_DIR)], check=True
    )
    source = Gio.SettingsSchemaSource.new_from_directory(str(tmp_path), None, False)
    schema = source.lookup("org.communitybig.big-tiling", False)
    settings = Gio.Settings.new_full(schema, Gio.memory_settings_backend_new(), None)
    app_shortcuts.write(settings, {"a.desktop": "<Super>b"})

    found = app_shortcuts._schema_bindings(settings, owner="Big Tiling")
    accels = {accel for accel, _owner in found}
    assert "<Super>w" in accels and "<Super>t" in accels
    # The app shortcuts are checked apart, with the app's name.
    assert "<Super>b" not in accels
    assert all(owner == "Big Tiling" for _accel, owner in found)


def test_launcher_default_is_super_space_alone():
    assert app_shortcuts.is_launcher_default(["<Super>space"])
    assert app_shortcuts.is_launcher_default(["<super>space"])
    assert not app_shortcuts.is_launcher_default(["<Control><Alt>space"])
    assert not app_shortcuts.is_launcher_default([])
    assert not app_shortcuts.is_launcher_default(["<Super>space", "<Super>r"])


def test_launcher_keys_leave_out_its_own_current_keys():
    bindings = [
        ("<Shift><Super>space", "Switch to previous input source"),
        ("<Super>r", "Big Launcher"),
        ("<Super>l", "Lock screen"),
    ]
    shortcuts = {"org.gnome.TextEditor.desktop": "<Super>b"}

    def conflict(accel, current=("<Super>r",)):
        return app_shortcuts.launcher_conflict(accel, bindings, shortcuts, current)

    # Choosing the keys it already has again is not a conflict.
    assert conflict("<Super>r") is None
    assert conflict("<Super>l") == "Lock screen"
    assert conflict("<Super><Shift>space") == "Switch to previous input source"
    assert conflict("<Super>b") == "org.gnome.TextEditor.desktop"
    assert conflict("<Control><Alt>space") is None
    # With other current keys, Super+R counts as Big Launcher's again.
    assert conflict("<Super>r", current=("<Super>space",)) == "Big Launcher"


DOCK_DIR = ROOT / "usr/share/gnome-shell/extensions/community-dock@communitybig.org/schemas"
WM_SCHEMA = "org.gnome.desktop.wm.keybindings"


def _memory_settings(directory, schema_id):
    source = Gio.SettingsSchemaSource.new_from_directory(str(directory), None, False)
    return Gio.Settings.new_full(
        source.lookup(schema_id, False), Gio.memory_settings_backend_new(), None
    )


def test_dock_schema_is_found_in_the_extension_folder(tmp_path, monkeypatch):
    # The dock's schema is not installed system-wide, only beside the extension.
    subprocess.run(
        ["glib-compile-schemas", "--targetdir", str(tmp_path), str(DOCK_DIR)], check=True
    )
    monkeypatch.setattr(app_shortcuts, "_schema_dirs", lambda uuid: [tmp_path])
    found = app_shortcuts.load_extension_settings(
        "community-dock@communitybig.org", "org.gnome.shell.extensions.dash-to-dock"
    )
    assert found is not None
    assert found.props.settings_schema.has_key("hot-keys")
    assert app_shortcuts.load_extension_settings("none@local", "org.example.none") is None


def test_dock_hot_keys_count_as_used_while_on(tmp_path, monkeypatch):
    subprocess.run(
        ["glib-compile-schemas", "--targetdir", str(tmp_path), str(DOCK_DIR)], check=True
    )
    dock = _memory_settings(tmp_path, "org.gnome.shell.extensions.dash-to-dock")
    monkeypatch.setattr(app_shortcuts, "GNOME_SCHEMAS", ())
    monkeypatch.setattr(
        app_shortcuts,
        "load_extension_settings",
        lambda uuid, schema_id: dock if uuid.startswith("community-dock") else None,
    )

    def owners():
        return {owner for _accel, owner in app_shortcuts.system_bindings()}

    dock.set_boolean("hot-keys", False)
    assert "Dock" not in owners()
    dock.set_boolean("hot-keys", True)
    assert "Dock" in owners()


def test_the_key_the_launcher_takes_can_be_left_out(monkeypatch):
    default = Gio.SettingsSchemaSource.get_default()
    schema = default.lookup(WM_SCHEMA, True) if default else None
    if schema is None:
        pytest.skip("gsettings-desktop-schemas is not installed")
    backend = Gio.memory_settings_backend_new()
    monkeypatch.setattr(app_shortcuts, "GNOME_SCHEMAS", (WM_SCHEMA,))
    monkeypatch.setattr(app_shortcuts, "load_extension_settings", lambda uuid, schema_id: None)
    monkeypatch.setattr(
        app_shortcuts.Gio.Settings,
        "new",
        lambda schema_id: Gio.Settings.new_full(schema, backend, None),
    )
    Gio.Settings.new_full(schema, backend, None).set_strv("switch-input-source", ["<Super>space"])

    def accels(**kwargs):
        return [accel for accel, _label in app_shortcuts.system_bindings(**kwargs)]

    assert "<Super>space" in accels()
    assert "<Super>space" not in accels(leave_out=app_shortcuts.LAUNCHER_TAKES)
