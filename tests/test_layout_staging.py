"""A next-login target must not be presented as the live layout."""

import ast
from pathlib import Path
from types import SimpleNamespace

import pytest

from helper_client import HelperClient


@pytest.mark.parametrize(
    "offline,status",
    [(False, "Classic — Restart now"), (True, "Classic — Applies at the next login")],
)
def test_staged_apply_keeps_active_card_and_preferences(offline, status):
    path = Path(__file__).resolve().parents[1] / "usr/share/big-gnome-center/ui/page_layouts.py"
    tree = ast.parse(path.read_text())
    page = next(node for node in tree.body if isinstance(node, ast.ClassDef))
    method = next(
        node for node in page.body if isinstance(node, ast.FunctionDef) and node.name == "_done"
    )
    namespace = {
        "Optional": __import__("typing").Optional,
        "Path": Path,
        "LayoutApplier": SimpleNamespace(last_apply_staged=True, last_apply_offline=offline),
        "tr": lambda value: value,
    }
    exec(compile(ast.Module(body=[method], type_ignores=[]), str(path), "exec"), namespace)
    values = {"active_layout": "BigGnome"}
    statuses = []

    def save(key, value):
        values[key] = value
        return True

    target = SimpleNamespace(
        get_root=lambda: SimpleNamespace(),
        _active_layout="BigGnome",
        _prefs=SimpleNamespace(set=save, last_error=""),
        _set_status=lambda text, style: statuses.append(text),
        _toast=lambda text: None,
    )
    namespace["_done"](target, "Classic", True, "layout staged for the next session")
    assert target._active_layout == values["active_layout"] == "BigGnome"
    assert values["pending_layout"] == "Classic"
    assert values["last_apply_ok"] is False
    assert statuses == [status]


def test_runtime_confirmation_requires_live_enabled_runtime(monkeypatch):
    for reply, expected in [
        (None, ""),
        ("invalid", ""),
        ('{"runtime": null}', ""),
        ('{"runtime":{"layout":"Classic","enabled":false}}', ""),
        ('{"runtime":{"layout":"Classic","enabled":true}}', "Classic"),
    ]:
        monkeypatch.setattr(HelperClient, "_call", lambda *args: reply)
        assert HelperClient.active_runtime_layout() == expected


@pytest.mark.parametrize(
    "prefs,running,expected",
    [
        # An installer copied Minimal's settings beside a record naming BigGnome.
        ({"active_layout": "BigGnome"}, "Minimal", {"active_layout": "Minimal"}),
        ({}, "Minimal", {"active_layout": "Minimal"}),
        ({"active_layout": "BigGnome"}, "", {"active_layout": "BigGnome"}),
        ({"active_layout": "BigGnome"}, "Unknown", {"active_layout": "BigGnome"}),
        (
            {"active_layout": "BigGnome", "last_apply_ok": False},
            "Minimal",
            {"active_layout": "BigGnome", "last_apply_ok": False},
        ),
        (
            {"active_layout": "BigGnome", "pending_layout": "Classic"},
            "Minimal",
            {"active_layout": "BigGnome", "pending_layout": "Classic"},
        ),
        (
            {"active_layout": "BigGnome", "pending_layout": "Classic"},
            "Classic",
            {"active_layout": "Classic", "last_apply_ok": True},
        ),
    ],
)
def test_layout_record_follows_running_shell(monkeypatch, prefs, running, expected):
    from ui import page_layouts

    monkeypatch.setattr(
        page_layouts.HelperClient, "active_runtime_layout", staticmethod(lambda: running)
    )

    def save(key, value):
        prefs[key] = value
        return True

    page = SimpleNamespace(
        _active_layout=prefs.get("active_layout"),
        _prefs=SimpleNamespace(get=prefs.get, set=save, delete=prefs.pop),
    )
    page_layouts.LayoutsPage._reconcile_active_layout(page)
    assert prefs == expected
    assert page._active_layout == expected["active_layout"]


def test_staged_layout_keeps_settings_it_does_not_own(monkeypatch):
    from layout_applier import LayoutApplier

    monkeypatch.setattr(LayoutApplier, "_managed_extension_subdirs", lambda layouts_dir: ["dock"])
    base = (
        "[org/gnome/desktop/input-sources]\nsources=[('xkb', 'br')]\n\n"
        "[org/gnome/shell/extensions/dock]\nsize=48\nstale=true\n\n"
        "[org/gnome/shell/extensions/personal]\nkeep=1\n"
    )
    target = "[org/gnome/shell/extensions/dock]\nsize=32\n\n[org/gnome/shell]\nfavorite=1\n"
    merged = LayoutApplier._dconf_dump_values(LayoutApplier._merge_staged_layout(base, target))
    assert merged == {
        "/org/gnome/desktop/input-sources/sources": "[('xkb', 'br')]",
        "/org/gnome/shell/extensions/dock/size": "32",
        "/org/gnome/shell/extensions/personal/keep": "1",
        "/org/gnome/shell/favorite": "1",
    }


@pytest.mark.parametrize(
    "user,system,validation,error",
    [
        (None, None, None, "Missing required layout extension"),
        (None, '{"shell-version": ["50"]}', None, "incompatible"),
        (None, '{"shell-version": ["50", "51"]}', None, ""),
        ('{"shell-version": ["49"]}', '{"shell-version": ["51"]}', None, "incompatible"),
        ('{"shell-version": ["51.1"]}', None, None, ""),
        (None, '{"shell-version": ["50"]}', "true", ""),
        ("not json", None, None, "Cannot read"),
        ("[]", None, None, "incompatible"),
        ('{"shell-version": []}', None, "true", "incompatible"),
        ('{"shell-version": [51]}', None, None, "incompatible"),
        ('{"shell-version": "51"}', None, None, "incompatible"),
        ('{"shell-version": null}', None, None, "incompatible"),
    ],
)
def test_offline_validation_reads_extension_metadata(
    tmp_path, monkeypatch, user, system, validation, error
):
    """Expected values follow GNOME Shell's loader: user directory first, a
    non-empty list of version strings, and the major version unless the user
    disabled version validation."""
    import layout_applier

    uuid = "community-dock@communitybig.org"
    user_root = tmp_path / "user"
    system_root = tmp_path / "share/gnome-shell/extensions"
    monkeypatch.setattr(layout_applier, "EXT_USER_DIR", user_root)
    monkeypatch.setenv("XDG_DATA_DIRS", f"{tmp_path / 'empty'}:{tmp_path / 'share'}")
    for root, contents in ((user_root, user), (system_root, system)):
        if contents is not None:
            (root / uuid).mkdir(parents=True)
            (root / uuid / "metadata.json").write_text(contents)
    monkeypatch.setattr(layout_applier, "gnome_shell_version", lambda: (51, 1))
    monkeypatch.setattr(layout_applier, "dconf_read", lambda path: validation)
    data = f"[org/gnome/shell]\nenabled-extensions=['{uuid}']\n"
    ok, message = layout_applier.LayoutApplier._validate_structural_extensions(data, offline=True)
    assert ok is (not error)
    assert error in message


def test_offline_validation_refuses_unknown_shell_version(monkeypatch):
    import layout_applier

    monkeypatch.setattr(layout_applier, "gnome_shell_version", lambda: (0, 0))
    data = "[org/gnome/shell]\nenabled-extensions=['community-dock@communitybig.org']\n"
    ok, message = layout_applier.LayoutApplier._validate_structural_extensions(data, offline=True)
    assert not ok
    assert "GNOME Shell version" in message


def test_staged_layout_keeps_components_a_live_switch_keeps(monkeypatch):
    from layout_applier import LayoutApplier

    monkeypatch.setattr(LayoutApplier, "_managed_extension_subdirs", lambda layouts_dir: [])
    base = "[org/gnome/shell]\nenabled-extensions=['big-shot@communitybig.org', 'old@x']\n"
    target = "[org/gnome/shell]\nenabled-extensions=['dock@x']\n"
    merged = LayoutApplier._dconf_dump_values(LayoutApplier._merge_staged_layout(base, target))
    assert merged["/org/gnome/shell/enabled-extensions"] == (
        "['dock@x', 'big-shot@communitybig.org']"
    )


@pytest.mark.parametrize("staged", [False, True])
def test_restored_backup_says_when_it_applies(staged):
    path = Path(__file__).resolve().parents[1] / "usr/share/big-gnome-center/ui/dialog_backups.py"
    tree = ast.parse(path.read_text())
    dialog = next(node for node in tree.body if isinstance(node, ast.ClassDef))
    method = next(
        node
        for node in dialog.body
        if isinstance(node, ast.FunctionDef) and node.name == "_on_restore_done"
    )
    values = {"pending_layout": "Classic"}

    def delete(key):
        values.pop(key, None)
        return True

    namespace = {
        "LayoutApplier": SimpleNamespace(last_apply_staged=staged),
        "Settings": lambda: SimpleNamespace(delete=delete, last_error=""),
        "tr": lambda value: value,
    }
    exec(compile(ast.Module(body=[method], type_ignores=[]), str(path), "exec"), namespace)
    toasts, restored = [], []
    target = SimpleNamespace(
        _toast=toasts.append, _on_restored=lambda: restored.append(True), close=lambda: None
    )
    namespace["_on_restore_done"](target, True, "")
    if staged:
        assert toasts == ["Applies at the next login"]
        assert "pending_layout" not in values and not restored
    else:
        assert toasts == ["Backup restored"] and restored == [True]


def test_staged_layout_keeps_big_tiling_and_big_launcher(monkeypatch, tmp_path):
    """A layout applied at the next login leaves both extensions and their settings as they were."""
    import layout_applier
    from layout_applier import LayoutApplier

    tiling, launcher = "big-tiling@communitybig.org", "big-launcher@communitybig.org"
    current = tmp_path / "settings.gnome"
    current.write_text(
        "[org/gnome/shell]\n"
        f"enabled-extensions=['{tiling}', '{launcher}', 'dock@x']\n\n"
        "[org/communitybig/big-tiling]\ndefault-mode='tiled'\n\n"
        "[org/communitybig/big-launcher]\ncolor-source='wallpaper'\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(layout_applier, "SETTINGS_GNOME", current)
    monkeypatch.setattr(LayoutApplier, "_managed_extension_subdirs", lambda layouts_dir: [])

    target = "[org/gnome/shell]\nenabled-extensions=['other-dock@x']\n"
    target = LayoutApplier._preserve_layout_independent_settings(target)
    target = LayoutApplier._inject_helper_uuid(target, [tiling, launcher, "dock@x"])
    merged = LayoutApplier._dconf_dump_values(
        LayoutApplier._merge_staged_layout(current.read_text(encoding="utf-8"), target)
    )

    enabled = LayoutApplier._string_list(merged["/org/gnome/shell/enabled-extensions"])
    assert tiling in enabled and launcher in enabled
    assert "dock@x" not in enabled
    assert merged["/org/communitybig/big-tiling/default-mode"] == "'tiled'"
    assert merged["/org/communitybig/big-launcher/color-source"] == "'wallpaper'"
