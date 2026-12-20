# SPDX-License-Identifier: MIT
"""
Apply desktop layouts without resetting the live dconf root.

comm-gnome-config owns the shared persistence protocol. Its monitor, final
save and login loader use the same stable flock as this module. A durable
transaction protects the last committed snapshot before any live teardown.
Only a successful application commits the target generation. Incomplete
applications quarantine automatic saves until a successful retry or login.

settings.gnome remains a readable text export. Checksummed generations in
settings.gnome.state.json distinguish committed data from partial exports.
Login validates a recovery candidate before resetting dconf; live application
only resets keys in layout-owned extension branches. No global live reset,
unrelated extension teardown or automatic logout is permitted.

Keep the removable PID marker for compatibility with previous monitors.
The marker alone is not a writer lock or evidence of successful completion.

Per-machine dash-to-panel monitor keys are rewritten before application.
DEVELOPER NOTE: do not name a variable "_" in this file.
"""

import fcntl
import hashlib
import json
import logging
import os
import sys
import time
from functools import wraps
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Set, Tuple

from constants import EXT_USER_DIR, tr
from folder_accent import base_theme
from helper_client import (
    HELPER_UUID,
    LEGACY_HELPER_UUID,
    HelperClient,
    clipboard_migration_disabled,
)
from layout_persistence import SETTINGS_GNOME, open_store
from runtime_settings import RuntimeSettings
from settings_store import Settings
from shell_reloader import ShellReloader
from utils import atomic_write_text, dconf_read, gnome_shell_version, run_cmd

log = logging.getLogger("big-gnome-center")

_LAYOUT_MUTATION_LOCK_PATH = SETTINGS_GNOME.with_name("big-gnome-center-layout.lock")
_LAYOUT_HASH_FILE = SETTINGS_GNOME.parent / (SETTINGS_GNOME.name + ".big-gnome-center.sha256")
_DCONF_BATCH_HELPER = Path(__file__).with_name("dconf_batch.py")
SYNC_SERVICE = "dconf-sync-gnome.service"

# comm-gnome-config's QT-theme path watcher fires whenever
# ~/.config/dconf/user is touched (dconf load does that). The watcher
# itself only writes to ~/.config/Kvantum/* and ~/.config/kdeglobals
# (no dconf round-trip), but ``startgnome-community`` stops it during
# its own reset+load — we mirror that for consistency and to avoid the
# extra fs activity racing with our atomic write of settings.gnome.
QT_THEME_WATCHER = "sync-gnome-theme-to-qt.path"

# Lock honoured by comm-gnome-config's dconf-sync-monitor-gnome (≥ 26.05.07):
# while present, the watcher skips its dconf→file dump, so we can
# atomically write settings.gnome without it being clobbered.
_SYNC_LOCK_PATH = (
    Path(os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}") / "dconf-sync-gnome.lock"
)

# dash-to-panel stores some settings as JSON dicts keyed by monitor ID
# (e.g. ``"unknown-unknown"`` in VMs, ``"DEL-S2719DGF-..."`` on real
# hardware). Layout files were generated on a different machine, so the
# JSON keys won't match the local monitor IDs — dash-to-panel falls back
# to defaults briefly while it migrates the keys, producing a visible
# "default GNOME pill" at the bottom of the screen.
_DTP_BASE = "/org/gnome/shell/extensions/dash-to-panel"
_DTP_MONITOR_KEYED = (
    "panel-element-positions",
    "panel-positions",
    "panel-sizes",
    "panel-anchors",
    "panel-lengths",
)
_ARCMENU_UUID = "arcmenu@arcmenu.com"
_COMMUNITY_MENU_UUID = "community-menu@communitybig.org"
_COMMUNITY_PANEL_UUID = "community-panel@communitybig.org"
_PANEL_UUIDS = (_COMMUNITY_PANEL_UUID,)
_COMMUNITY_DOCK_UUID = "community-dock@communitybig.org"
_RUNTIME_UUID = "layout-switcher-runtime@communitybig.org"
_LEGACY_LIGHT_STYLE_UUID = "light-style@gnome-shell-extensions.gcampax.github.com"
_LEGACY_USER_THEME_UUID = "user-theme@gnome-shell-extensions.gcampax.github.com"
_LEGACY_GTK_THEME_UUID = "legacyschemeautoswitcher@joshimukul29.gmail.com"
_KIWI_UUID = "kiwi@kemma"
_FROSTED_GLASS_UUID = "frosted-glass@communitybig.org"
_APPINDICATOR_UUID = "appindicatorsupport@rgcjonas.gmail.com"
_COPYOUS_UUID = "copyous@boerdereinar.dev"
_BIG_CLIPBOARD_UUID = "big-clipboard@communitybig.org"
_BIG_SHOT_UUID = "big-shot@communitybig.org"
_BIG_TILING_UUID = "big-tiling@communitybig.org"
_BIG_LAUNCHER_UUID = "big-launcher@communitybig.org"
_FROSTED_GLASS_DEFAULT_OPACITY = 30
_RUNTIME_SETTINGS_SECTION = "/org/communitybig/layout-switcher/runtime"
_DOCK_PANEL_SETTINGS_SECTION = "/org/communitybig/panel-and-dock"
_DOCK_RUNTIME_LAYOUTS = frozenset({"BigGnome", "G-Unity"})
_GTK4_DING_UUID = "gtk4-ding@smedius.gitlab.com"
_BLUR_MY_SHELL_UUID = "blur-my-shell@aunetx"
# Global features the user turns on or off; a layout neither enables nor
# disables them, live or in the saved settings.gnome read at the next login.
# Big Tiling and Big Launcher keep their settings under /org/communitybig/,
# which layout switches do not touch.
_LAYOUT_INDEPENDENT_UUIDS = (_FROSTED_GLASS_UUID, _BIG_TILING_UUID, _BIG_LAUNCHER_UUID)
# comm-gnome-config resets dconf and loads settings.gnome at login, so a
# branch missing from the file written by a switch loses every value.
_LAYOUT_INDEPENDENT_SETTINGS_PREFIXES = (
    "/org/communitybig/frosted-glass",
    "/org/gnome/shell/extensions/gtk4-ding",
    "/org/communitybig/big-tiling",
    "/org/communitybig/big-launcher",
)
_GNOME50_OVERVIEW_BLUR_LAYOUTS = frozenset({"biggnome", "desk-ux", "g-unity"})
# Surfaces an original layout turns on from GNOME 51; Minimal ships without glass.
_ORIGINAL_GLASS_SURFACES = {
    "windows-enabled": False,
    "panel-enabled": True,
    "dock-enabled": True,
    "layout-menus-enabled": True,
    "quick-settings-enabled": False,
    "calendar-enabled": False,
    "system-dialogs-enabled": False,
    "overview-enabled": True,
}
_ORIGINAL_GLASS_LAYOUTS = frozenset({"biggnome", "classic", "desk-ux", "g-unity", "hybrid"})
_STRUCTURAL_EXTENSION_UUIDS = frozenset(
    {
        _ARCMENU_UUID,
        _COMMUNITY_MENU_UUID,
        _COMMUNITY_DOCK_UUID,
        _COMMUNITY_PANEL_UUID,
        _RUNTIME_UUID,
        _KIWI_UUID,
    }
)
# Appearance-owning extensions the in-shell helper force-reloads when they
# stay enabled across a switch, so they re-read their config and re-theme live.
_HELPER_RELOAD_UUIDS = frozenset(
    {
        "community-panel@communitybig.org",
        "community-dock@communitybig.org",
        _RUNTIME_UUID,
        "arcmenu@arcmenu.com",
        "community-menu@communitybig.org",
        "kiwi@kemma",
    }
)
# Dock/panel owners whose actor lingers after a plain disable(): when they
# LEAVE a layout the helper reloads-then-disables them so the dock/bar is
# destroyed cleanly (no ghost). Passed as the helper's teardown candidate set.
_HELPER_TEARDOWN_UUIDS = frozenset(
    {
        "community-dock@communitybig.org",
        "community-panel@communitybig.org",
        _RUNTIME_UUID,
    }
)
# External stateful components that remain live across layout switches. Their
# settings branches are excluded from the bulk dconf write. Layout-owned UI
# components must stop so they cannot observe a partially loaded layout.
_HELPER_PERSIST_UUIDS = frozenset(
    {
        _COPYOUS_UUID,
        _BIG_CLIPBOARD_UUID,
        _BIG_SHOT_UUID,
    }
)
# Settings branches that layouts must never reset. GSConnect is no longer
# bundled, but pairing data from existing installations must remain untouched.
_PROTECTED_PERSIST_SETTINGS_SUBDIRS = frozenset({"gsconnect", "gtk4-ding"})
_HELPER_PERSIST_SETTINGS_SUBDIRS = {
    _COPYOUS_UUID: "copyous",
    _BIG_CLIPBOARD_UUID: "copyous",
    _BIG_SHOT_UUID: "big-shot",
}
# Extensions that paint the GNOME *shell* stylesheet themselves (the panel,
# menus). Main.loadTheme() rebuilds the global St theme and clobbers their
# styling, so they must (re)apply AFTER it. The in-shell helper v3 already
# sequences this correctly; against an older helper (loadTheme last) the app
# reloads these once more after the apply so the bar isn't left un-themed
# (e.g. G-Unity losing Kiwi's dark panel).
_HELPER_SHELL_THEME_UUIDS = frozenset(
    {
        "kiwi@kemma",
    }
)
# First helper protocol version that loads the theme before re-enabling the
# appearance extensions; at/above this the post-reload workaround is a no-op.
_HELPER_THEME_ORDER_FIXED_VERSION = 3
# First helper protocol version with the clean-room switch (BeginSwitch /
# CompleteSwitch under a transition curtain). See _apply_via_helper_v7.
_HELPER_CLEANROOM_VERSION = 7
# Display names shown on the helper's transition curtain (proper nouns, not
# translated). Unknown stems fall back to a prettified stem.
_LAYOUT_DISPLAY_NAMES = {
    "biggnome": "BigGnome",
    "classic": "Classic",
    "desk-ux": "Desk UX",
    "g-unity": "G-Unity",
    "hybrid": "Hybrid",
    "minimal": "Minimal",
}
_LIVE_EXTENSION_STATES = {1, 8}
_SHELL_EXTENSION_SWITCH_KEYS = ("disabled-extensions", "enabled-extensions")
_INTERFACE_SECTION = "/org/gnome/desktop/interface"
_COLOR_SCHEME_KEY = (_INTERFACE_SECTION, "color-scheme")

# Settings branches owned by layouts from an earlier package version. They
# remain managed during migration even after their sections leave every dump,
# otherwise stale live dconf is dumped back into authoritative settings.gnome.
_LEGACY_MANAGED_EXTENSION_SUBDIRS = frozenset({"arcmenu", "blur-my-shell"})

_FRAGILE_LIVE_LEAVING = frozenset(
    {
        _ARCMENU_UUID,
        _COMMUNITY_MENU_UUID,
        _COMMUNITY_DOCK_UUID,
        _COMMUNITY_PANEL_UUID,
        _KIWI_UUID,
    }
)
_FRAGILE_LIVE_ENTERING = frozenset(
    {
        _COMMUNITY_PANEL_UUID,
    }
)
_EXTENSION_SETTINGS_SUBDIRS = {
    _ARCMENU_UUID: "/org/gnome/shell/extensions/arcmenu/",
    _COMMUNITY_MENU_UUID: "/org/gnome/shell/extensions/community-menu/",
    _COMMUNITY_DOCK_UUID: "/org/gnome/shell/extensions/dash-to-dock/",
    _COMMUNITY_PANEL_UUID: "/org/gnome/shell/extensions/dash-to-panel/",
}

# Extensions that should not be disabled during generic leave cleanup.
_NO_DISABLE = frozenset()


def _serialized_layout_switch(method):
    """Reject overlapping application writers before preflight or mutation."""

    @wraps(method)
    def guarded(*args, **kwargs):
        try:
            _LAYOUT_MUTATION_LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
            lock = _LAYOUT_MUTATION_LOCK_PATH.open("a", encoding="utf-8")
        except OSError as exc:
            return False, f"cannot open layout mutation lock: {exc}"
        # Keep the inode stable. Closing releases flock even on exceptions.
        with lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return False, "a layout switch is already in progress"
            except OSError as exc:
                return False, f"cannot acquire layout mutation lock: {exc}"
            return method(*args, **kwargs)

    return guarded


class LayoutApplier:
    """Aplica layout em sessão viva: write atômico em settings.gnome +
    best-effort dconf load. Coordena com o watcher do comm-gnome-config
    via lock file. Não usa dconf reset (perigoso com Shell rodando)."""

    # DBus DisableExtension is synchronous — the extension is fully disabled
    # when the call returns. The gap lets the GLib event loop drain any
    # pending idle callbacks queued by the extension's disable() body before
    # we move on; some dock and panel extensions need more than 20 ms.
    _DISABLE_STEP_SEC = 0.1
    _SETTLE_SEC = 0.5  # final settle after last disable, before dconf load
    _MIN_DUMP_BYTES = 100
    _SHELL_DBUS_TIMEOUT_SEC = 6
    _SHELL_RELOAD_TIMEOUT_SEC = 8
    _MAX_DISABLE_DBUS_TIMEOUTS = 3
    _DTP_REENABLE_SETTLE_SEC = 1.5
    _DISABLE_CONFIRM_TIMEOUT_SEC = 2.0

    # ── Helpers de infraestrutura ────────────────────────────────────────────

    # Cache for ``_has_user_unit`` results within a single apply. Each lookup
    # spawns a ``systemctl --user cat`` (~50–150 ms); the cache makes the
    # four lookups per apply (sync service + qt theme watcher, twice each)
    # collapse to two. Reset at the start of every ``load_dconf_safely``.
    _unit_cache: Dict[str, bool] = {}

    # True when the last successful apply ran the clean-room protocol
    # (helper v7): live state == fresh-session state, so the UI can skip
    # the "restart the session for the 100% clean state" toast.
    last_apply_cleanroom: bool = False
    last_apply_staged: bool = False
    last_apply_offline: bool = False

    @classmethod
    def _has_user_unit(cls, unit: str) -> bool:
        """True if a systemd --user unit exists on this machine (cached)."""
        cached = cls._unit_cache.get(unit)
        if cached is not None:
            return cached
        ok, _ = run_cmd(
            ["systemctl", "--user", "cat", unit],
            timeout=5,
        )
        cls._unit_cache[unit] = ok
        return ok

    @classmethod
    def _qt_theme_watcher(cls, action: str) -> None:
        """start/stop do sync-gnome-theme-to-qt.path (silencioso se ausente).

        The QT theme path watcher fires every time ``~/.config/dconf/user``
        is modified — and our ``dconf load`` modifies it many times in
        sequence. Letting it fire repeatedly during the apply means N
        spawns of ``sync-gnome-theme-to-qt.sh`` racing against Kvantum /
        kdeglobals writes. Cheaper to stop the path watcher for the apply
        window and re-run the script once at the end.
        """
        if not cls._has_user_unit(QT_THEME_WATCHER):
            return
        run_cmd(
            ["systemctl", "--user", action, QT_THEME_WATCHER],
            timeout=10,
        )

    @classmethod
    def _refresh_sync_monitor(cls) -> None:
        """Retire pre-upgrade writers before capturing or changing any settings."""
        ok, detail = run_cmd(["systemctl", "--user", "try-restart", SYNC_SERVICE], timeout=15)
        if not ok:
            raise OSError(f"cannot refresh dconf synchronization: {detail}")

    @classmethod
    def _sync_monitor(cls, action: str) -> bool:
        """Pause or resume the persistence monitor around the live mutation."""
        if not cls._has_user_unit(SYNC_SERVICE):
            return False
        ok, detail = run_cmd(["systemctl", "--user", action, SYNC_SERVICE], timeout=15)
        if not ok:
            raise OSError(f"cannot {action} dconf synchronization: {detail}")
        return True

    @staticmethod
    def _sync_lock_acquire() -> None:
        """
        Create the watcher-coordination lock file. Compatible with
        comm-gnome-config ≥ 26.05.07; older versions silently ignore
        the file (so this is a no-op for them — they'll dump the live
        dconf normally, picking up settings.gnome via the next change).
        Publish the complete PID atomically; raise OSError on failure.
        """
        atomic_write_text(_SYNC_LOCK_PATH, f"{os.getpid()}\n")

    @staticmethod
    def _sync_lock_release() -> None:
        """Remove the watcher-coordination lock. Idempotent."""
        try:
            _SYNC_LOCK_PATH.unlink(missing_ok=True)
        except OSError as exc:
            log.debug("could not remove sync lock: %s", exc)

    @staticmethod
    def _renew_settings_freshness() -> None:
        """
        Bump ``settings.gnome``'s mtime so comm-gnome-config's watcher counts
        its freshness window from apply *completion*, not from the early write
        at the start of the apply (the live switch spends seconds after the
        file is written). Without this the watcher's freshness guard has mostly
        elapsed by the time the apply finishes and the next dconf change would
        dump live residue over the clean layout file. Content is unchanged so
        its hash marker still matches.
        """
        try:
            os.utime(SETTINGS_GNOME, None)
        except OSError as exc:
            log.debug("could not renew settings.gnome mtime: %s", exc)

    @classmethod
    def _inject_helper_uuid(
        cls,
        data: str,
        persistent_uuids: Optional[Iterable[str]] = None,
        active_helper_uuid: str = "",
        available_uuids: Optional[Iterable[str]] = None,
    ) -> str:
        """
        Keep the helper enabled first and preserve layout-independent features.

        During an in-place UUID upgrade, retain the loaded legacy helper until
        logout. The new UUID is already persisted and takes over next login.
        """
        data = cls._migrate_layout_component_uuids(
            data,
            available_uuids=available_uuids,
        )
        data = cls._retire_blur_my_shell(data)
        shell_values = cls._section_key_values(data, "/org/gnome/shell")
        independent = set(_LAYOUT_INDEPENDENT_UUIDS)
        enabled = cls._string_list(shell_values.get("enabled-extensions"))
        enabled = [
            uuid for uuid in enabled if uuid not in {HELPER_UUID, LEGACY_HELPER_UUID} | independent
        ]
        persistent = {uuid for uuid in (persistent_uuids or ()) if uuid}
        for uuid in _LAYOUT_INDEPENDENT_UUIDS:
            if uuid in persistent and uuid not in enabled:
                enabled.append(uuid)
        required = [HELPER_UUID]
        if active_helper_uuid == LEGACY_HELPER_UUID:
            required.insert(0, LEGACY_HELPER_UUID)
        enabled = [*required, *enabled]
        disabled = cls._string_list(shell_values.get("disabled-extensions"))
        disabled = [
            uuid for uuid in disabled if uuid not in {HELPER_UUID, LEGACY_HELPER_UUID} | independent
        ]
        enabled_set = set(enabled)
        disabled = [uuid for uuid in disabled if uuid not in enabled_set]
        data = cls._replace_or_add_dconf_key(
            data,
            "/org/gnome/shell",
            "enabled-extensions",
            cls._quote_string_list(enabled),
        )
        if "disabled-extensions" not in shell_values:
            return data
        return cls._replace_or_add_dconf_key(
            data,
            "/org/gnome/shell",
            "disabled-extensions",
            cls._quote_string_list(disabled),
        )

    @classmethod
    def _migrate_layout_component_uuids(
        cls,
        data: str,
        available_uuids: Optional[Iterable[str]] = None,
    ) -> str:
        """Replace legacy component UUIDs in bundled and saved layouts."""
        shell_values = cls._section_key_values(data, "/org/gnome/shell")
        if not shell_values:
            return data

        available = set(available_uuids) if available_uuids is not None else None

        def migrate(values: List[str]) -> List[str]:
            migrated: List[str] = []
            for uuid in values:
                current = HelperClient.resolve_component_uuid(uuid, available)
                if current not in migrated:
                    migrated.append(current)
            return migrated

        enabled_input = cls._string_list(shell_values.get("enabled-extensions"))
        disabled_input = cls._string_list(shell_values.get("disabled-extensions"))
        enabled = migrate(enabled_input)
        disabled = migrate(clipboard_migration_disabled(enabled_input, disabled_input))
        if _BIG_CLIPBOARD_UUID in disabled:
            enabled = [uuid for uuid in enabled if uuid != _BIG_CLIPBOARD_UUID]
        disabled = [uuid for uuid in disabled if uuid not in enabled]

        out = data
        if "enabled-extensions" in shell_values:
            out = cls._replace_or_add_dconf_key(
                out,
                "/org/gnome/shell",
                "enabled-extensions",
                cls._quote_string_list(enabled),
            )
        if "disabled-extensions" in shell_values:
            out = cls._replace_or_add_dconf_key(
                out,
                "/org/gnome/shell",
                "disabled-extensions",
                cls._quote_string_list(disabled),
            )
        return out

    @classmethod
    def _retire_blur_my_shell(cls, data: str) -> str:
        """Remove Blur My Shell only from legacy profiles that enable it."""
        shell_values = cls._section_key_values(data, "/org/gnome/shell")
        enabled = cls._string_list(shell_values.get("enabled-extensions"))
        if _BLUR_MY_SHELL_UUID not in enabled:
            return data

        enabled = [uuid for uuid in enabled if uuid != _BLUR_MY_SHELL_UUID]
        disabled = [
            uuid
            for uuid in cls._string_list(shell_values.get("disabled-extensions"))
            if uuid != _BLUR_MY_SHELL_UUID
        ]
        disabled.append(_BLUR_MY_SHELL_UUID)
        out = cls._replace_or_add_dconf_key(
            data,
            "/org/gnome/shell",
            "enabled-extensions",
            cls._quote_string_list(enabled),
        )
        return cls._replace_or_add_dconf_key(
            out,
            "/org/gnome/shell",
            "disabled-extensions",
            cls._quote_string_list(disabled),
        )

    @classmethod
    def _validate_structural_extensions(
        cls, data: str, *, offline: bool = False
    ) -> Tuple[bool, str]:
        """Reject layouts whose panel, dock, or menu cannot run."""
        shell_values = cls._section_key_values(data, "/org/gnome/shell")
        target = set(cls._string_list(shell_values.get("enabled-extensions")))
        required = sorted(target & _STRUCTURAL_EXTENSION_UUIDS)
        if not required:
            return True, ""

        if offline:
            # No Shell to ask (System Recovery): judge the files it loads at login.
            major = gnome_shell_version()[0]
            if not major:
                return False, "Cannot read the GNOME Shell version"
            validation = dconf_read("/org/gnome/shell/disable-extension-version-validation")
            check_version = validation != "true"
            data_dirs = os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share"
            roots = [EXT_USER_DIR]
            roots += [
                Path(path) / "gnome-shell/extensions" for path in data_dirs.split(":") if path
            ]
            missing, incompatible = [], []
            for uuid in required:
                metadata_path = next(
                    (
                        root / uuid / "metadata.json"
                        for root in roots
                        if (root / uuid / "metadata.json").is_file()
                    ),
                    None,
                )
                if metadata_path is None:
                    missing.append(uuid)
                    continue
                try:
                    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
                except (OSError, ValueError) as exc:
                    return False, f"Cannot read layout extension {uuid}: {exc}"
                versions = metadata.get("shell-version") if isinstance(metadata, dict) else None
                # Shell loads only a non-empty list of version strings.
                if not (
                    isinstance(versions, list)
                    and versions
                    and all(isinstance(version, str) for version in versions)
                ):
                    incompatible.append(uuid)
                elif check_version and str(major) not in {v.split(".")[0] for v in versions}:
                    incompatible.append(uuid)
        else:
            states = ShellReloader.list_extensions_state()
            if not states:
                return True, ""
            missing = [uuid for uuid in required if uuid not in states]
            incompatible = [uuid for uuid in required if states.get(uuid) == 4]

        if missing:
            return False, "Missing required layout extension: " + ", ".join(missing)
        if incompatible:
            return False, (
                "Required layout extension is incompatible with this GNOME Shell: "
                + ", ".join(incompatible)
            )
        return True, ""

    @classmethod
    def _apply_via_helper(
        cls, data: str, *, layouts_dir: Optional[Path] = None
    ) -> Tuple[bool, str]:
        """
        Apply ``data`` through the in-shell helper extension.

        Loads the layout's dconf VALUES (everything except the shell
        enabled/disabled-extensions switch keys) so each extension reads its
        correct config when the helper enables/reloads it, then hands the
        target enabled list + the appearance-owning reload set to the helper,
        which performs the switch inside gnome-shell (no cross-process race,
        live re-theme via Main.loadTheme).
        """
        data = cls._rewrite_shell_theme_mode(data, prefer_dark=None)
        settings_data, _switch = cls._split_shell_extension_switch_keys(data)
        ok, msg = run_cmd(["dconf", "load", "/"], stdin_text=settings_data, timeout=20)
        if not ok:
            log.warning("dconf load (values) failed: %s", msg)
            return False, f"dconf load failed: {msg}"

        # dconf load is additive (a merge), so an extension keeps stale keys
        # from the previous layout (e.g. dash-to-dock keeps g-unity's LEFT
        # position when switching to biggnome's centered dock). Clear the
        # extension keys not present in the target so each extension reads an
        # exact config when the helper enables/reloads it.
        cls._reset_orphan_keys(data, layouts_dir=layouts_dir)

        shell_values = cls._section_key_values(data, "/org/gnome/shell")
        target_enabled = cls._string_list(shell_values.get("enabled-extensions"))

        target_enabled = [
            uuid
            for uuid in target_enabled
            if uuid
            not in {
                _LEGACY_LIGHT_STYLE_UUID,
                _LEGACY_USER_THEME_UUID,
                _LEGACY_GTK_THEME_UUID,
            }
        ]

        # Keep selected system indicators stable across switches. Anything
        # currently enabled that is known to be persistent stays in the target,
        # so the helper never disables or re-enables it.
        currently_enabled = set(cls._enabled_extensions())
        for uuid in _HELPER_PERSIST_UUIDS:
            if uuid in currently_enabled and uuid not in target_enabled:
                target_enabled.append(uuid)

        if HELPER_UUID not in target_enabled:
            target_enabled = [*target_enabled, HELPER_UUID]

        reload_uuids = [u for u in target_enabled if u in _HELPER_RELOAD_UUIDS]
        ok, info = HelperClient.apply_layout(
            target_enabled,
            reload=reload_uuids,
            teardown=list(_HELPER_TEARDOWN_UUIDS),
        )
        if not ok:
            log.warning("helper apply failed: %s", info)
            return False, info

        # Self-heal: a target extension stuck in ERROR (state 3) from an earlier
        # glitch won't recover from a plain enable — the layout would look
        # broken (its feature missing). trulyReload clears the dead module.
        states = ShellReloader.list_extensions_state()
        for uuid in target_enabled:
            if states.get(uuid) == 3:
                log.info("self-heal: reloading ERROR extension %s", uuid)
                HelperClient.reload_extension(uuid)

        # Theme-order workaround for an old helper (v2): it calls Main.loadTheme()
        # after enabling appearance extensions. Reload the remaining Shell-style
        # owners so their styling lands on top.
        if HelperClient.helper_version() < _HELPER_THEME_ORDER_FIXED_VERSION:
            for uuid in target_enabled:
                if uuid in _HELPER_SHELL_THEME_UUIDS:
                    log.info("theme-order: re-asserting Shell styling %s", uuid)
                    HelperClient.reload_extension(uuid)

        log.info("helper apply ok: %s", info)
        return True, info

    @staticmethod
    def _layout_display_label(stem: str) -> str:
        """Human-readable layout name for the helper's transition curtain."""
        return _LAYOUT_DISPLAY_NAMES.get(stem, stem.replace("-", " ").title())

    @classmethod
    def _inject_runtime_active_layout(cls, data: str, layout_id: str) -> str:
        """Persist the active profile for the focused Shell runtime."""
        if not layout_id:
            return data
        layout = cls._layout_display_label(layout_id)
        return cls._replace_or_add_dconf_key(
            data,
            _RUNTIME_SETTINGS_SECTION,
            "active-layout",
            cls._quote_gvariant_string(layout),
        )

    @classmethod
    def _reset_original_runtime_overrides(cls, data: str, layout_id: str) -> str:
        """Remove target-layout customizations when applying its original profile."""
        if not layout_id:
            return data
        layout = cls._layout_display_label(layout_id)
        try:
            runtime = RuntimeSettings()
            serialized = runtime.serialized_overrides_without_layout(layout)
        except Exception as exc:
            log.warning("cannot reset runtime overrides for %s: %s", layout, exc)
            return data
        for key, value in serialized.items():
            data = cls._replace_or_add_dconf_key(
                data,
                _RUNTIME_SETTINGS_SECTION,
                key,
                value,
            )
        if layout in _DOCK_RUNTIME_LAYOUTS:
            data = cls._replace_or_add_dconf_key(
                data,
                _DOCK_PANEL_SETTINGS_SECTION,
                "panel-opacity",
                f"uint32 {int(runtime.default(layout, 'panel-opacity'))}",
            )
            data = cls._replace_or_add_dconf_key(
                data,
                _DOCK_PANEL_SETTINGS_SECTION,
                "panel-visibility",
                cls._quote_gvariant_string(
                    runtime.default(layout, "panel-visibility"),
                ),
            )
        return data

    @classmethod
    def _managed_extension_subdirs(
        cls,
        layouts_dir: Optional[Path] = None,
    ) -> List[str]:
        """Branches owned by bundled layouts and retained legacy migrations.

        Snapshot contents do not confer ownership. Protected branches retain
        user data even if a bundled profile happens to declare them.
        """
        prefix = "[org/gnome/shell/extensions/"
        texts = []
        if layouts_dir is None:
            layouts_dir = Path(__file__).with_name("layouts")
        if layouts_dir.is_dir():
            for path in sorted(layouts_dir.glob("*.txt")):
                try:
                    texts.append(path.read_text(encoding="utf-8"))
                except OSError as exc:
                    log.debug("managed-subdirs: cannot read %s: %s", path, exc)
        subdirs: Set[str] = set(_LEGACY_MANAGED_EXTENSION_SUBDIRS)
        for text in texts:
            for line in text.splitlines():
                line = line.strip()
                if not line.startswith(prefix) or not line.endswith("]"):
                    continue
                inner = line[len(prefix) : -1]
                subdir = inner.split("/", 1)[0].strip()
                if subdir:
                    subdirs.add(subdir)
        persist_stems = {
            *_PROTECTED_PERSIST_SETTINGS_SUBDIRS,
            *_HELPER_PERSIST_SETTINGS_SUBDIRS.values(),
            HELPER_UUID.split("@", 1)[0],
        }
        return sorted(s for s in subdirs if s not in persist_stems)

    @staticmethod
    def _capture_persisted_settings() -> Dict[Path, Optional[str]]:
        """Capture exact text/existence before writing; unreadable files fail closed."""
        previous = {}
        for path in (SETTINGS_GNOME, _LAYOUT_HASH_FILE):
            try:
                previous[path] = path.read_bytes().decode("utf-8")
            except FileNotFoundError:
                previous[path] = None
        return previous

    @staticmethod
    def _restore_persisted_settings(previous: Dict[Path, Optional[str]]) -> Tuple[bool, str]:
        """Restore settings before their marker, without rotating the shared .bak."""
        for path, data in previous.items():
            try:
                if data is None:
                    path.unlink(missing_ok=True)
                else:
                    atomic_write_text(path, data)
            except Exception as exc:
                # Do not restore the old marker if the target file remains.
                message = f"{path.name}: {exc}"
                log.warning("settings.gnome recovery failed: %s", message)
                return False, message
        return True, ""

    @classmethod
    def _recover_legacy_helper_handoff(
        cls,
        target_enabled: Iterable[str],
    ) -> Tuple[bool, str]:
        """Finish a switch whose legacy helper vanished during handoff."""
        # An explicit layout apply completes the UUID migration. Never let the
        # replacement helper re-enable its predecessor while both extension
        # payloads are installed: they export the same D-Bus object and the
        # ownership race tears freshly-created layout actors down.
        target = [
            HELPER_UUID,
            *[
                uuid
                for uuid in target_enabled
                if uuid and uuid not in {HELPER_UUID, LEGACY_HELPER_UUID}
            ],
        ]
        if not HelperClient.wait_for_active_uuid(HELPER_UUID):
            return False, "new helper did not acquire the D-Bus interface"

        ok, info = HelperClient.apply_layout(target)
        if not ok:
            return False, info

        states = ShellReloader.list_extensions_state()
        for uuid in target:
            if uuid in _STRUCTURAL_EXTENSION_UUIDS and states.get(uuid) == 3:
                HelperClient.reload_extension(uuid)
        states = ShellReloader.list_extensions_state()
        failed = [
            uuid for uuid in target if uuid in _STRUCTURAL_EXTENSION_UUIDS and states.get(uuid) != 1
        ]
        if failed:
            return False, "layout components failed after helper handoff: " + ", ".join(failed)
        return True, info

    @classmethod
    def _apply_via_helper_v7(
        cls,
        data: str,
        layout_label: str = "",
        layout_label_from: str = "",
        layouts_dir: Optional[Path] = None,
        icon_from: str = "",
        icon_to: str = "",
    ) -> Tuple[bool, str]:
        """
        Clean-room switch (helper protocol v7).

        A login always renders a layout perfectly because it applies an
        ABSOLUTE state: ``dconf reset`` + ``load``, then every extension
        builds from scratch in order with nothing listening. This reproduces
        that inside the session, under the helper's fullscreen curtain:

          1. ``BeginSwitch``  — curtain up, every managed extension torn down
             (awaited, reverse load order; system indicators persist)
          2. apply the exact external dconf delta while nothing is live
          3. ``CompleteSwitch`` — colorScheme repair, one ``loadTheme()``,
             target set enabled in layout order (awaited), panel style
             recompute, checkmark, curtain down

        The durable persistence transaction is owned by ``load_dconf_safely``.
        This method keeps the proven build-80 two-phase Shell protocol small:
        stop everything, apply absolute settings, then start the target order.
        """
        info = HelperClient.ping_info()
        if info.get("busy"):
            return False, "a layout switch is already in progress"
        source_helper_uuid = info.get("uuid") or HelperClient.active_uuid()

        data = cls._rewrite_shell_theme_mode(data, prefer_dark=None)
        settings_data, _switch = cls._split_shell_extension_switch_keys(data)

        shell_values = cls._section_key_values(data, "/org/gnome/shell")
        target_enabled = cls._string_list(shell_values.get("enabled-extensions"))

        target_enabled = [
            uuid
            for uuid in target_enabled
            if uuid
            not in {
                _LEGACY_LIGHT_STYLE_UUID,
                _LEGACY_USER_THEME_UUID,
                _LEGACY_GTK_THEME_UUID,
            }
        ]

        # Keep selected system components in the final target. BeginSwitch
        # still stops every live extension exactly once.
        currently_enabled = set(cls._enabled_extensions())
        for uuid in _HELPER_PERSIST_UUIDS:
            if uuid in currently_enabled and uuid not in target_enabled:
                target_enabled.append(uuid)
        managed_subdirs = cls._managed_extension_subdirs(layouts_dir)
        # Helper FIRST: the final dconf write of enabled-extensions defines
        # the next login's load order, and with the helper loaded before
        # everything else the Shell's rebase cascade can never touch it.
        target_enabled = [
            HELPER_UUID,
            *[u for u in target_enabled if u not in {HELPER_UUID, LEGACY_HELPER_UUID}],
        ]

        # Capture values before teardown; failed reads must not authorize resets.
        try:
            ok_dump, dump = run_cmd(["dconf", "dump", "/"], timeout=15)
            if not ok_dump:
                raise RuntimeError(f"cannot capture dconf recovery values: {dump}")
            previous_values = cls._dconf_dump_values(dump)
        except Exception as exc:
            return False, str(exc)

        persist = [*_HELPER_PERSIST_UUIDS, HELPER_UUID]
        ok, msg = HelperClient.begin_switch(
            persist,
            layout_label,
            label_from=layout_label_from,
            icon_from=icon_from,
            icon_to=icon_to,
        )
        if not ok:
            # Teardown may have started before failure. Request helper recovery.
            log.warning("helper BeginSwitch failed: %s", msg)
            HelperClient.abort_switch()
            return False, msg

        # Preserve build 80's clean-room lifecycle, but mutate only values
        # that differ. A full dconf load emits enough change notifications to
        # deadlock GNOME 51's GJS finalizer with dconf's weak-reference worker
        # after repeated switches.
        target_values = cls._dconf_dump_values(settings_data)
        touched: Set[str] = set()
        try:
            ok_delta, msg_delta, touched = cls._apply_dconf_delta(
                previous_values,
                target_values,
                managed_subdirs,
            )
            if not ok_delta:
                raise RuntimeError(f"dconf delta failed: {msg_delta}")
        except Exception as exc:
            log.warning("clean-room dconf phase failed: %s — aborting", exc)
            recovered, recovery = cls._restore_dconf_values(previous_values, touched)
            HelperClient.abort_switch()
            if not recovered:
                return False, f"{exc}; dconf recovery failed: {recovery}"
            return False, str(exc)

        touched.update(f"/org/gnome/shell/{key}" for key in _SHELL_EXTENSION_SWITCH_KEYS)
        ok, steps = HelperClient.complete_switch(target_enabled)
        if not ok and source_helper_uuid == LEGACY_HELPER_UUID:
            log.info("legacy helper left during CompleteSwitch; finishing with new helper")
            ok, recovery = cls._recover_legacy_helper_handoff(target_enabled)
            if ok:
                steps = f"legacy helper handoff recovered: {recovery}"
            else:
                steps = f"{steps}; helper handoff failed: {recovery}"
        if not ok:
            log.warning("helper CompleteSwitch failed: %s", steps)
            restored, recovery = cls._restore_dconf_values(previous_values, touched)
            aborted = HelperClient.abort_switch()
            errors = [steps]
            if not restored:
                errors.append(f"dconf recovery failed: {recovery}")
            if not aborted:
                errors.append("helper abort did not confirm recovery")
            return False, "; ".join(errors)

        # Extension manager calls already persist final membership. Rewriting
        # the same keys here starts a second Shell reconciliation on GNOME 51
        # and can race GJS finalizers with dconf's weak-reference worker.

        # Kiwi's patched focus policy may have been installed after its JS
        # module was loaded. A plain disable/enable reuses that cached module,
        # leaving the old window-demands-attention handler connected. Force a
        # true module reload when the target layout disables forced focus.
        kiwi_values = cls._section_key_values(data, "/org/gnome/shell/extensions/kiwi")
        if (
            _KIWI_UUID in target_enabled
            and kiwi_values.get("focus-launched-windows") == "false"
            and not HelperClient.reload_extension(_KIWI_UUID)
        ):
            log.warning("could not reload Kiwi's focus policy; a new login may be required")

        # Self-heal: a target extension stuck in ERROR (state 3) won't recover
        # from a plain enable — trulyReload clears the dead module.
        states = ShellReloader.list_extensions_state()
        for uuid in target_enabled:
            if states.get(uuid) == 3:
                log.info("self-heal: reloading ERROR extension %s", uuid)
                HelperClient.reload_extension(uuid)

        log.info("clean-room apply ok: %s", steps)
        cls.last_apply_cleanroom = True
        return True, steps

    @staticmethod
    def _parse_target_enabled_extensions(text: str) -> Set[str]:
        """
        Extract the ``enabled-extensions`` UUID set from a dconf dump
        string (the layout text). Returns an empty set if the key isn't
        present or can't be parsed.

        Used to predict which extensions the new layout wants enabled,
        so we can decide which extensions are STAYING vs LEAVING and
        treat them differently during the switch (see
        ``_disable_extensions_in_order`` callsite).
        """
        import ast

        section = ""
        for raw in text.splitlines():
            stripped = raw.strip()
            if not stripped:
                continue
            if stripped.startswith("[") and stripped.endswith("]"):
                section = "/" + stripped[1:-1].strip("/")
                continue
            if section != "/org/gnome/shell" or "=" not in stripped:
                continue
            key, _, value = stripped.partition("=")
            if key.strip() != "enabled-extensions":
                continue
            try:
                lst = ast.literal_eval(value.strip())
            except (ValueError, SyntaxError):
                return set()
            return {u for u in lst if isinstance(u, str) and u}
        return set()

    @staticmethod
    def _split_shell_extension_switch_keys(text: str) -> Tuple[str, str]:
        """
        Return ``(settings_text, switch_text)``.

        ``settings_text`` is the dconf dump without
        ``/org/gnome/shell/{enabled,disabled}-extensions``. ``switch_text``
        contains only those keys, ordered disabled first then enabled.

        GNOME Shell enables extensions as soon as ``enabled-extensions`` is
        written. Loading that key before the extension's own branch is fully
        loaded lets dash-to-panel start from stale/mixed settings. Loading
        all settings first and the switch keys last makes extension startup
        deterministic.
        """
        section = ""
        out: List[str] = []
        values: Dict[str, str] = {}

        for raw in text.splitlines(keepends=True):
            line = raw.rstrip("\r\n")
            stripped = line.strip()
            if stripped.startswith("[") and stripped.endswith("]"):
                section = "/" + stripped[1:-1].strip("/")
                out.append(raw)
                continue

            if section == "/org/gnome/shell" and "=" in line:
                key, _, value = line.partition("=")
                clean_key = key.strip()
                if clean_key in _SHELL_EXTENSION_SWITCH_KEYS:
                    values[clean_key] = value.strip()
                    continue

            out.append(raw)

        if not values:
            return text, ""

        switch_lines = ["[org/gnome/shell]"]
        for key in _SHELL_EXTENSION_SWITCH_KEYS:
            value = values.get(key)
            if value is not None:
                switch_lines.append(f"{key}={value}")
        return "".join(out), "\n".join(switch_lines) + "\n"

    @staticmethod
    def _read_dconf_value(path: str) -> Optional[str]:
        """Read one dconf key, keeping the raw GVariant text."""
        ok, raw = run_cmd(["dconf", "read", path], timeout=5)
        if not ok:
            return None
        raw = (raw or "").strip()
        return raw or None

    @staticmethod
    def _gvariant_string(raw: Optional[str]) -> str:
        """Return a Python string from a simple dconf string value."""
        if not raw:
            return ""
        import ast

        try:
            parsed = ast.literal_eval(raw)
        except (ValueError, SyntaxError):
            return raw.strip().strip("'")
        return parsed if isinstance(parsed, str) else ""

    @staticmethod
    def _string_list(value: Optional[str]) -> List[str]:
        """Parse a dconf string-array literal, preserving order."""
        if not value:
            return []
        import ast

        try:
            parsed = ast.literal_eval(value.strip())
        except (ValueError, SyntaxError):
            return []
        if not isinstance(parsed, list):
            return []
        return [item for item in parsed if isinstance(item, str) and item]

    @staticmethod
    def _quote_string_list(values: Iterable[str]) -> str:
        """Render a dconf-compatible string array."""
        return repr([value for value in values if value])

    @staticmethod
    def _quote_gvariant_string(value: str) -> str:
        """Render a simple GVariant string."""
        return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"

    @staticmethod
    def _replace_or_add_dconf_key(text: str, section_path: str, key: str, value: str) -> str:
        """Replace or add one key in a dconf dump string."""
        clean_section = "/" + section_path.strip("/")
        header = "[" + clean_section.strip("/") + "]"
        lines = text.splitlines()
        out: List[str] = []
        section = ""
        in_section = False
        section_seen = False
        replaced = False
        inserted = False

        for raw in lines:
            stripped = raw.strip()
            if stripped.startswith("[") and stripped.endswith("]"):
                if in_section and not replaced and not inserted:
                    out.append(f"{key}={value}")
                    inserted = True
                section = "/" + stripped[1:-1].strip("/")
                in_section = section == clean_section
                if in_section:
                    section_seen = True
                out.append(raw)
                continue

            if in_section and "=" in raw:
                line_key, separator, value_part = raw.partition("=")
                if line_key.strip() == key and not replaced:
                    out.append(f"{line_key}{separator}{value}")
                    replaced = True
                    continue
                if line_key.strip() == key:
                    continue

            out.append(raw)

        if section_seen and not replaced and not inserted:
            out.append(f"{key}={value}")
        elif not section_seen:
            if out and out[-1].strip():
                out.append("")
            out.extend([header, f"{key}={value}"])

        joined = "\n".join(out)
        if text.endswith("\n") or not joined.endswith("\n"):
            joined += "\n"
        return joined

    @staticmethod
    def _remove_dconf_key(text: str, section_path: str, key: str) -> str:
        """Remove one key from a dconf dump string."""
        clean_section = "/" + section_path.strip("/")
        lines = text.splitlines()
        out: List[str] = []
        section = ""

        for raw in lines:
            stripped = raw.strip()
            if stripped.startswith("[") and stripped.endswith("]"):
                section = "/" + stripped[1:-1].strip("/")
                out.append(raw)
                continue

            if section == clean_section and "=" in raw:
                line_key, _separator, _value = raw.partition("=")
                if line_key.strip() == key:
                    continue

            out.append(raw)

        joined = "\n".join(out)
        if text.endswith("\n") or not joined.endswith("\n"):
            joined += "\n"
        return joined

    @staticmethod
    def _remove_dconf_section(text: str, section_path: str) -> str:
        """Remove one complete section from a dconf dump string."""
        clean_section = "/" + section_path.strip("/")
        lines = text.splitlines()
        out: List[str] = []
        section = ""

        for raw in lines:
            stripped = raw.strip()
            if stripped.startswith("[") and stripped.endswith("]"):
                section = "/" + stripped[1:-1].strip("/")
            if section != clean_section:
                out.append(raw)

        while len(out) > 1 and not out[-1].strip() and not out[-2].strip():
            out.pop()
        joined = "\n".join(out)
        if text.endswith("\n") or not joined.endswith("\n"):
            joined += "\n"
        return joined

    @staticmethod
    def _section_key_values(text: str, section_path: str) -> Dict[str, str]:
        """Return raw key values for one section from a dconf dump."""
        clean_section = "/" + section_path.strip("/")
        section = ""
        values: Dict[str, str] = {}
        for raw in text.splitlines():
            stripped = raw.strip()
            if stripped.startswith("[") and stripped.endswith("]"):
                section = "/" + stripped[1:-1].strip("/")
                continue
            if section != clean_section or "=" not in raw:
                continue
            key, _separator, value = raw.partition("=")
            values[key.strip()] = value.strip()
        return values

    @staticmethod
    def _dconf_subtree_blocks(text: str, prefix: str) -> List[str]:
        """Return complete section blocks below one dconf path."""
        clean_prefix = "/" + prefix.strip("/")
        blocks: List[str] = []
        current: List[str] = []
        selected = False

        for raw in text.splitlines(keepends=True):
            stripped = raw.strip()
            if stripped.startswith("[") and stripped.endswith("]"):
                if selected and current:
                    blocks.append("".join(current))
                section = "/" + stripped[1:-1].strip("/")
                selected = section == clean_prefix or section.startswith(clean_prefix + "/")
                current = [raw] if selected else []
                continue
            if selected:
                current.append(raw)

        if selected and current:
            blocks.append("".join(current))
        return blocks

    @staticmethod
    def _remove_dconf_subtree(text: str, prefix: str) -> str:
        """Remove complete section blocks below one dconf path."""
        clean_prefix = "/" + prefix.strip("/")
        out: List[str] = []
        selected = False

        for raw in text.splitlines(keepends=True):
            stripped = raw.strip()
            if stripped.startswith("[") and stripped.endswith("]"):
                section = "/" + stripped[1:-1].strip("/")
                selected = section == clean_prefix or section.startswith(clean_prefix + "/")
            if not selected:
                out.append(raw)
        return "".join(out)

    @staticmethod
    def _read_clipboard_settings() -> str:
        ok, dump = run_cmd(
            ["dconf", "dump", "/org/gnome/shell/extensions/copyous/"],
            timeout=15,
        )
        if not ok:
            raise RuntimeError(f"cannot preserve clipboard settings: {dump}")
        return dump

    @classmethod
    def _preserve_clipboard_settings(cls, data: str) -> str:
        """Restore layout presentation while preserving clipboard data preferences."""
        prefix = "/org/gnome/shell/extensions/copyous/"
        values = {
            prefix + key.lstrip("/"): value
            for key, value in cls._dconf_dump_values(cls._read_clipboard_settings()).items()
        }
        presentation = cls._dconf_dump_values(data)
        for key in (
            "clipboard-orientation",
            "clipboard-position-horizontal",
            "clipboard-position-vertical",
            "show-at-pointer",
            "show-at-cursor",
            "item-width",
            "item-height",
            "dynamic-item-height",
            "show-header",
            "header-controls-visibility",
            "auto-hide-search",
            "file-item/file-preview-visibility",
            "link-item/link-preview-orientation",
        ):
            path = prefix + key
            if path in presentation:
                values[path] = presentation[path]
        return (
            cls._remove_dconf_subtree(data, prefix).rstrip()
            + "\n\n"
            + cls._serialize_dconf_values(values)
        )

    @classmethod
    def _preserve_layout_independent_settings(cls, data: str) -> str:
        """Keep global feature settings out of layout-owned snapshots."""
        try:
            current = SETTINGS_GNOME.read_text(encoding="utf-8")
        except OSError as exc:
            log.debug("cannot read current settings for global feature migration: %s", exc)
            return data

        for prefix in _LAYOUT_INDEPENDENT_SETTINGS_PREFIXES:
            blocks = cls._dconf_subtree_blocks(current, prefix)
            data = cls._remove_dconf_subtree(data, prefix).rstrip() + "\n"
            if blocks:
                data += "\n" + "\n".join(block.rstrip() for block in blocks) + "\n"
        return data

    @classmethod
    def _apply_user_component_overrides(cls, data: str, *, original: bool = False) -> str:
        """Preserve original menu defaults; retain the global Super preference."""
        prefs = Settings()
        menu_state = None if original else prefs.get("community_menu_enabled")
        overrides = ((_COMMUNITY_MENU_UUID, menu_state),)
        shell = cls._section_key_values(data, "/org/gnome/shell")
        enabled = cls._string_list(shell.get("enabled-extensions"))
        disabled = cls._string_list(shell.get("disabled-extensions"))
        changed = False

        for uuid, state in overrides:
            if not isinstance(state, bool):
                continue
            enabled = [item for item in enabled if item != uuid]
            disabled = [item for item in disabled if item != uuid]
            if state:
                enabled.append(uuid)
            else:
                disabled.append(uuid)
            changed = True

        if changed:
            data = cls._replace_or_add_dconf_key(
                data,
                "/org/gnome/shell",
                "enabled-extensions",
                cls._quote_string_list(enabled),
            )
            if "disabled-extensions" in shell:
                data = cls._replace_or_add_dconf_key(
                    data,
                    "/org/gnome/shell",
                    "disabled-extensions",
                    cls._quote_string_list(disabled),
                )

        super_opens_menu = prefs.get("super_key_opens_menu")
        if isinstance(super_opens_menu, bool):
            data = cls._replace_or_add_dconf_key(
                data,
                "/org/gnome/shell/extensions/community-menu",
                "super-key-opens-menu",
                "true" if super_opens_menu else "false",
            )
        return data

    @classmethod
    def _apply_gnome50_overview_default(cls, data: str, layout_id: str) -> str:
        """Apply the overview-only default owned by original GNOME 50 layouts."""
        enabled = layout_id in _GNOME50_OVERVIEW_BLUR_LAYOUTS
        data = cls._replace_or_add_dconf_key(
            data,
            "/org/communitybig/frosted-glass",
            "overview-enabled",
            "true" if enabled else "false",
        )
        return cls._set_frosted_glass_enabled(data, enabled)

    @classmethod
    def _apply_original_glass_surfaces(cls, data: str, layout_id: str) -> str:
        """Apply the Frosted Glass surfaces an original layout ships with from GNOME 51."""
        enabled = layout_id in _ORIGINAL_GLASS_LAYOUTS
        if enabled:
            for key, value in _ORIGINAL_GLASS_SURFACES.items():
                data = cls._replace_or_add_dconf_key(
                    data,
                    "/org/communitybig/frosted-glass",
                    key,
                    "true" if value else "false",
                )
        return cls._set_frosted_glass_enabled(data, enabled)

    @classmethod
    def _set_frosted_glass_enabled(cls, data: str, enabled: bool) -> str:
        """Switch Frosted Glass and its extension on or off together."""
        data = cls._replace_or_add_dconf_key(
            data,
            "/org/communitybig/frosted-glass",
            "enabled",
            "true" if enabled else "false",
        )
        shell = cls._section_key_values(data, "/org/gnome/shell")
        extensions = [
            uuid
            for uuid in cls._string_list(shell.get("enabled-extensions"))
            if uuid != _FROSTED_GLASS_UUID
        ]
        if enabled:
            extensions.append(_FROSTED_GLASS_UUID)
        return cls._replace_or_add_dconf_key(
            data,
            "/org/gnome/shell",
            "enabled-extensions",
            cls._quote_string_list(extensions),
        )

    @classmethod
    def _apply_original_frosted_glass_defaults(cls, data: str) -> str:
        """Reset product-owned Frosted Glass defaults for an original layout."""
        return cls._replace_or_add_dconf_key(
            data,
            "/org/communitybig/frosted-glass",
            "glass-opacity",
            str(_FROSTED_GLASS_DEFAULT_OPACITY),
        )

    @staticmethod
    def _prefers_dark(values: Dict[Tuple[str, str], str]) -> Optional[bool]:
        """Infer current light/dark preference from live theme keys."""
        color_scheme = LayoutApplier._gvariant_string(
            values.get((_INTERFACE_SECTION, "color-scheme"))
        )
        gtk_theme = LayoutApplier._gvariant_string(values.get((_INTERFACE_SECTION, "gtk-theme")))
        icon_theme = LayoutApplier._gvariant_string(values.get((_INTERFACE_SECTION, "icon-theme")))

        if color_scheme == "prefer-dark":
            return True
        if color_scheme in {"prefer-light", "default"}:
            has_dark_theme = any(
                token in (gtk_theme + " " + icon_theme).lower()
                for token in ("-dark", "_dark", " dark", "night", "black")
            )
            return True if has_dark_theme else False

        names = (gtk_theme + " " + icon_theme).lower()
        if any(token in names for token in ("-dark", "_dark", " dark", "night", "black")):
            return True
        if gtk_theme or icon_theme:
            return False
        return None

    @classmethod
    def _current_color_scheme_value(cls) -> Optional[str]:
        """Read the user's effective color-scheme as raw GVariant text."""
        section, key = _COLOR_SCHEME_KEY
        value = cls._read_dconf_value(f"{section}/{key}")
        if value is not None:
            return value

        ok, raw = run_cmd(
            ["gsettings", "get", "org.gnome.desktop.interface", "color-scheme"],
            timeout=5,
        )
        raw = (raw or "").strip()
        return raw if ok and raw else None

    @classmethod
    def _rewrite_shell_theme_mode(
        cls,
        text: str,
        *,
        prefer_dark: Optional[bool],
    ) -> str:
        """Retire external Shell theme extensions from old layout states."""
        del prefer_dark
        shell_values = cls._section_key_values(text, "/org/gnome/shell")
        enabled = cls._string_list(shell_values.get("enabled-extensions"))
        disabled = cls._string_list(shell_values.get("disabled-extensions"))

        def add_once(values: List[str], uuid: str) -> None:
            if uuid not in values:
                values.append(uuid)

        legacy = {_LEGACY_LIGHT_STYLE_UUID, _LEGACY_USER_THEME_UUID, _LEGACY_GTK_THEME_UUID}
        enabled = [uuid for uuid in enabled if uuid not in legacy]
        disabled = [uuid for uuid in disabled if uuid not in legacy]
        for uuid in (_LEGACY_LIGHT_STYLE_UUID, _LEGACY_USER_THEME_UUID, _LEGACY_GTK_THEME_UUID):
            add_once(disabled, uuid)

        text = cls._remove_dconf_section(
            text,
            "/org/gnome/shell/extensions/user-theme",
        )
        text = cls._replace_or_add_dconf_key(
            text,
            "/org/gnome/shell",
            "disabled-extensions",
            cls._quote_string_list(disabled),
        )
        return cls._replace_or_add_dconf_key(
            text,
            "/org/gnome/shell",
            "enabled-extensions",
            cls._quote_string_list(enabled),
        )

    @classmethod
    def _preserve_user_color_scheme(
        cls,
        text: str,
        *,
        force_shell_dark: bool = False,
    ) -> str:
        """
        Preserve the live user color mode across every layout switch.

        Layout files never own the application's current light/dark choice.
        Always read the effective session value so changes made outside Layout
        Switcher are preserved too. Layouts with a fixed dark Shell keep their
        panel and menu structure while GTK applications remain light.
        """
        value = cls._current_color_scheme_value()
        if value is None:
            return cls._rewrite_shell_theme_mode(text, prefer_dark=None)
        prefer_dark = cls._prefers_dark({_COLOR_SCHEME_KEY: value})
        shell_dark = force_shell_dark or prefer_dark

        # ``default`` means light applications with GNOME's native dark Shell.
        # It prevents Light Style from replacing the structural Shell CSS used
        # by G-Unity, BigGnome, Desk UX and Minimal.
        if force_shell_dark and not prefer_dark:
            value = "'default'"

        section, key = _COLOR_SCHEME_KEY
        out = cls._replace_or_add_dconf_key(text, section, key, value)
        return cls._rewrite_shell_theme_mode(
            out,
            prefer_dark=shell_dark,
        )

    @classmethod
    def _adjust_gtk_theme_for_scheme(cls, text: str) -> str:
        """Select the adw-gtk3 variant matching the preserved color mode."""
        interface = cls._section_key_values(text, _INTERFACE_SECTION)
        current = cls._gvariant_string(interface.get("gtk-theme"))
        if current not in {"adw-gtk3", "adw-gtk3-dark"}:
            return text

        scheme = cls._gvariant_string(interface.get("color-scheme"))
        target = "'adw-gtk3-dark'" if scheme == "prefer-dark" else "'adw-gtk3'"
        return cls._replace_or_add_dconf_key(
            text,
            _INTERFACE_SECTION,
            "gtk-theme",
            target,
        )

    @classmethod
    def _adjust_icon_theme_for_scheme(
        cls,
        text: str,
        *,
        light_variant: bool = False,
    ) -> str:
        """
        Select the matching Papient icon variant for the target layout.

        Every layout uses ``-dark`` in dark mode. Classic/Hybrid use ``-light``
        in light mode; the other four use the unsuffixed base theme.
        Unrelated/custom icon designs are untouched.
        """
        values = cls._section_key_values(text, _INTERFACE_SECTION)
        icon = base_theme(cls._gvariant_string(values.get("icon-theme")) or "")
        variants = {
            "bigicons-papient",
            "bigicons-papient-dark",
            "bigicons-papient-light",
        }
        if icon not in variants:
            return text
        # Only 'prefer-dark' is dark here: 'default' means LIGHT apps (the
        # dark-shell reading of 'default' applies to the Shell, not to apps).
        scheme = cls._gvariant_string(values.get("color-scheme"))
        if not scheme:
            scheme = cls._gvariant_string(cls._current_color_scheme_value() or "''")
        target = (
            "'bigicons-papient-dark'"
            if scheme == "prefer-dark"
            else ("'bigicons-papient-light'" if light_variant else "'bigicons-papient'")
        )
        return cls._replace_or_add_dconf_key(text, _INTERFACE_SECTION, "icon-theme", target)

    # dash-to-panel window-title label colors in LIGHT mode: the focused
    # window label sits on the blue focus highlight (white text), while the
    # unfocused/minimized labels sit directly on the light bar — DTP's
    # 'inherit' resolves to WHITE for both, unreadable for the unfocused
    # ones. Explicit per-state colors fix the contrast.
    _DTP_LABEL_LIGHT_COLORS = {
        "group-apps-label-font-color": "'#ffffff'",  # focused, on blue
        "group-apps-label-font-color-minimized": "'#000000'",  # unfocused, on bar
    }

    @classmethod
    def _adjust_dtp_label_colors_for_scheme(cls, text: str) -> str:
        """
        Black window-title labels in light mode (classic): only ``inherit``
        values are rewritten, so custom-designed label colors (hybrid) are
        never touched; a dark preference keeps ``inherit`` (white on dark is
        correct).
        """
        section = _DTP_BASE
        values = cls._section_key_values(text, section)
        targets = {
            key: color
            for key, color in cls._DTP_LABEL_LIGHT_COLORS.items()
            if cls._gvariant_string(values.get(key)) == "inherit"
        }
        if not targets:
            return text
        # Only 'prefer-dark' is dark here: 'default' means light apps/bar.
        interface = cls._section_key_values(text, _INTERFACE_SECTION)
        scheme = cls._gvariant_string(interface.get("color-scheme"))
        if not scheme:
            scheme = cls._gvariant_string(cls._current_color_scheme_value() or "''")
        if scheme == "prefer-dark":
            return text
        for key, color in targets.items():
            text = cls._replace_or_add_dconf_key(text, section, key, color)
        return text

    @staticmethod
    def _dconf_dump_values(text: str) -> Dict[str, str]:
        """Keep serialized GVariant values, including typed empty arrays."""
        values: Dict[str, str] = {}
        section = None
        for raw in text.splitlines():
            line = raw.strip()
            if not line or line.startswith(("#", ";")):
                continue
            if line.startswith("[") and line.endswith("]"):
                section = line[1:-1].strip("/")
                continue
            key, separator, value = line.partition("=")
            if section is not None and separator and key.strip():
                path = "/" + "/".join(part for part in (section, key.strip()) if part)
                values[path] = value
        return values

    @staticmethod
    def _serialize_dconf_values(values: Dict[str, str]) -> str:
        """Serialize full dconf key paths without touching unrelated values."""
        sections: Dict[str, List[str]] = {}
        for path, value in sorted(values.items()):
            section, separator, key = path.rpartition("/")
            if not separator or not key:
                raise ValueError(f"invalid dconf key path: {path}")
            sections.setdefault(section.lstrip("/"), []).append(f"{key}={value}")
        if not sections:
            return ""
        return (
            "\n\n".join(
                f"[{section or '/'}]\n" + "\n".join(lines) for section, lines in sections.items()
            )
            + "\n"
        )

    @staticmethod
    def _dconf_delta(
        previous: Dict[str, str],
        target: Dict[str, str],
        managed_subdirs: Iterable[str],
    ) -> Tuple[List[str], Dict[str, str]]:
        """Return the exact minimum reset/write set for a layout target."""
        prefixes = tuple(f"/org/gnome/shell/extensions/{subdir}/" for subdir in managed_subdirs)
        resets = sorted(
            path
            for path in previous
            if prefixes and path.startswith(prefixes) and path not in target
        )
        changed = {path: value for path, value in target.items() if previous.get(path) != value}
        return resets, changed

    @classmethod
    def _apply_dconf_delta(
        cls,
        previous: Dict[str, str],
        target: Dict[str, str],
        managed_subdirs: Iterable[str],
    ) -> Tuple[bool, str, Set[str]]:
        """Apply the minimum external dconf mutation in one worker."""
        resets, changed = cls._dconf_delta(previous, target, managed_subdirs)
        touched = set(resets) | set(changed)
        if not touched:
            return True, "", touched

        command = [sys.executable, str(_DCONF_BATCH_HELPER)]
        for path in resets:
            command.extend(("--reset", path))
        try:
            ok, message = run_cmd(
                command,
                stdin_text=cls._serialize_dconf_values(changed),
                timeout=60,
            )
        except Exception as exc:
            ok, message = False, str(exc)
        return ok, message, touched

    @staticmethod
    def _restore_dconf_values(previous: Dict[str, str], touched: Set[str]) -> Tuple[bool, str]:
        """Restore only attempted writes; never reset a whole database/branch."""
        errors = []
        sections: Dict[str, List[str]] = {}
        for path in sorted(touched):
            if path in previous:
                section, separator, key = path.rpartition("/")
                section = section.lstrip("/")
                sections.setdefault(section, []).append(f"{key}={previous[path]}")
                continue
            try:
                ok, message = run_cmd(["dconf", "reset", path], timeout=10)
            except Exception as exc:
                ok, message = False, str(exc)
            if not ok:
                errors.append(f"{path}: {message}")

        if sections:
            text = (
                "\n\n".join(
                    f"[{section or '/'}]\n" + "\n".join(lines)
                    for section, lines in sections.items()
                )
                + "\n"
            )
            try:
                ok, message = run_cmd(["dconf", "load", "/"], stdin_text=text, timeout=30)
            except Exception as exc:
                ok, message = False, str(exc)
            if not ok:
                errors.append(f"restore values: {message}")
        if errors:
            log.warning("dconf recovery incomplete: %s", "; ".join(errors))
        return not errors, "; ".join(errors)

    @staticmethod
    def _parse_dconf_dump_paths(text: str) -> Set[str]:
        """
        Parse a dconf dump and return the set of full key paths it contains.

        Format::

            [section/path]
            key1=value1
            key2=value2

        A line ``key=value`` under section ``[a/b]`` produces ``/a/b/key``.
        Blank lines and lines without ``=`` (other than section headers)
        are ignored.
        """
        paths: Set[str] = set()
        section = ""
        for raw in text.splitlines():
            line = raw.rstrip("\r")
            stripped = line.strip()
            if not stripped:
                continue
            if stripped.startswith("[") and stripped.endswith("]"):
                section = "/" + stripped[1:-1].strip("/")
                continue
            if "=" not in line:
                continue
            key, _, _value = line.partition("=")
            key = key.strip()
            if not key or not section:
                continue
            paths.add(f"{section}/{key}")
        return paths

    @classmethod
    def _reset_orphan_keys(
        cls,
        target_text: str,
        *,
        skip_subdirs: Optional[Iterable[str]] = None,
        layouts_dir: Optional[Path] = None,
    ) -> int:
        """
        Reset keys present in live dconf but absent from ``target_text``,
        restricted to layout-owned extension branches.

        Why this exists: ``dconf load`` is purely additive — it sets keys in
        its input but never clears keys that are absent. A later layout can
        otherwise inherit stale extension state from the previous layout.

        Personal extensions and protected persistent data are excluded.
        If a managed extension branch is
        fully absent from the target layout, reset the whole branch. If
        the branch still exists, reset only the stale keys before loading
        the target text. ``dconf load`` is a merge operation; without the
        per-key reset, settings from another layout can survive forever
        even though the new TXT does not define them.

        Returns the number of keys reset.
        """
        ok, dump = run_cmd(["dconf", "dump", "/"], timeout=15)
        if not ok or not dump:
            return 0
        live_paths = cls._parse_dconf_dump_paths(dump)
        target_paths = cls._parse_dconf_dump_paths(target_text)
        skipped = {p for p in (skip_subdirs or ()) if p}
        managed_prefixes = tuple(
            f"/org/gnome/shell/extensions/{subdir}/"
            for subdir in cls._managed_extension_subdirs(layouts_dir)
        )
        orphans = {
            p
            for p in (live_paths - target_paths)
            if p.startswith(managed_prefixes) and not any(p.startswith(skip) for skip in skipped)
        }
        if not orphans:
            return 0

        # Group by extension subdir (/org/gnome/shell/extensions/<uuid>/).
        # Whole-branch reset is used only when the extension branch is fully
        # absent from the target. For branches that remain in the target,
        # reset stale keys individually so the layout TXT is exact.
        ext_base = "/org/gnome/shell/extensions/"

        def ext_subdir(path: str) -> Optional[str]:
            if not path.startswith(ext_base):
                return None
            rest = path[len(ext_base) :]
            slash = rest.find("/")
            if slash < 0:
                return None
            return ext_base + rest[:slash] + "/"

        live_by_subdir: Dict[str, Set[str]] = {}
        for p in live_paths:
            sd = ext_subdir(p)
            if sd:
                live_by_subdir.setdefault(sd, set()).add(p)
        orphan_by_subdir: Dict[str, Set[str]] = {}
        for p in orphans:
            sd = ext_subdir(p)
            if sd:
                orphan_by_subdir.setdefault(sd, set()).add(p)

        n = 0
        for sd in sorted(orphan_by_subdir):
            orph_keys = orphan_by_subdir[sd]
            if orph_keys == live_by_subdir.get(sd, set()):
                ok2, _msg = run_cmd(["dconf", "reset", "-f", sd], timeout=10)
                if ok2:
                    n += len(orph_keys)
                continue

            for path in sorted(orph_keys):
                ok2, _msg = run_cmd(["dconf", "reset", path], timeout=10)
                if ok2:
                    n += 1
        if n:
            log.info("reset %d orphan key(s) before load", n)
        return n

    @classmethod
    def _merge_staged_layout(
        cls, base: str, target: str, layouts_dir: Optional[Path] = None
    ) -> str:
        """The state the live switch's dconf delta leaves on ``base``, as text."""
        previous = cls._dconf_dump_values(base)
        resets, changed = cls._dconf_delta(
            previous,
            cls._dconf_dump_values(target),
            cls._managed_extension_subdirs(layouts_dir),
        )
        merged = {path: value for path, value in previous.items() if path not in resets}
        merged.update(changed)
        # The live switch keeps these components enabled whatever the target says.
        enabled_key = "/org/gnome/shell/enabled-extensions"
        enabled = cls._string_list(merged.get(enabled_key))
        kept = [
            uuid
            for uuid in cls._string_list(previous.get(enabled_key))
            if uuid in _HELPER_PERSIST_UUIDS and uuid not in enabled
        ]
        if kept:
            merged[enabled_key] = cls._quote_string_list([*enabled, *kept])
        return cls._serialize_dconf_values(merged)

    @staticmethod
    def _extension_settings_subdir(uuid: str) -> Optional[str]:
        """Best-effort dconf settings branch for one Shell extension UUID."""
        if not uuid:
            return None
        known = _EXTENSION_SETTINGS_SUBDIRS.get(uuid)
        if known:
            return known
        stem = uuid.split("@", 1)[0].strip()
        if not stem:
            return None
        return f"/org/gnome/shell/extensions/{stem}/"

    # Extensions that own visual state (CSS, panel actors, theme
    # references) and don't recover it cleanly from a plain
    # Disable→Enable cycle. We ReloadExtension these after the dconf
    # load so they re-init their JS module from scratch — same effect
    # as a logout, but per-extension. Other UUIDs (gsconnect, pamac,
    # appindicators, etc.) restore fine via Shell's auto-enable path.
    #
    _RELOAD_AFTER_LOAD = ()

    @classmethod
    def _reload_visual_extensions(cls, uuids: Iterable[str]) -> None:
        """
        Call ReloadExtension via DBus for visually-stateful UUIDs.

        Only acts on UUIDs in the intersection of ``uuids`` and
        ``_RELOAD_AFTER_LOAD``, preserving the order declared in
        ``_RELOAD_AFTER_LOAD`` (NOT alphabetical). Sleeps briefly between
        reloads so each extension's enable() body finishes before the
        next reload starts (same rationale as ``_DISABLE_STEP_SEC``).
        """
        present = {u for u in uuids if u}
        for uuid in cls._RELOAD_AFTER_LOAD:
            if uuid not in present:
                continue
            ok = ShellReloader.reload_extension(
                uuid,
                timeout=cls._SHELL_RELOAD_TIMEOUT_SEC,
            )
            if not ok:
                log.warning("ReloadExtension failed or timed out for %s", uuid)
                continue
            time.sleep(cls._DISABLE_STEP_SEC)

    @classmethod
    def _dash_to_panel_live_state(cls, panel_uuid: str = _COMMUNITY_PANEL_UUID) -> Optional[bool]:
        """Return True/False when Shell reports panel state, None on DBus failure."""
        state = ShellReloader.get_extension_state(
            panel_uuid,
            timeout=cls._SHELL_DBUS_TIMEOUT_SEC,
        )
        if state is None:
            return None
        return state in _LIVE_EXTENSION_STATES

    @classmethod
    def _set_enabled_extensions(cls, uuids: Iterable[str]) -> bool:
        """Write GNOME Shell's enabled extension list, preserving caller order."""
        seen: Set[str] = set()
        ordered = []
        for uuid in uuids:
            if not uuid or uuid in seen:
                continue
            ordered.append(uuid)
            seen.add(uuid)
        ok, msg = run_cmd(
            [
                "dconf",
                "write",
                "/org/gnome/shell/enabled-extensions",
                cls._quote_string_list(ordered),
            ],
            timeout=5,
        )
        if not ok:
            log.warning("could not write enabled-extensions: %s", msg)
        return ok

    @classmethod
    def _restart_dash_to_panel_after_load(
        cls,
        desired_uuids: Iterable[str],
        panel_uuid: str = _COMMUNITY_PANEL_UUID,
    ) -> bool:
        """
        Rebuild dash-to-panel after its target settings are fully loaded.

        Shell can report DTP as ``enabled=true`` while its extension state is
        DISABLED. A plain EnableExtension is then a no-op because the UUID is
        already in ``enabled-extensions``. Remove it from the list first, let
        Shell process the unload, then ask Shell to enable it again.
        """
        desired = []
        seen: Set[str] = set()
        for uuid in desired_uuids:
            if not uuid or uuid in seen:
                continue
            desired.append(uuid)
            seen.add(uuid)
        if panel_uuid not in seen:
            desired.append(panel_uuid)

        without_dtp = [uuid for uuid in desired if uuid != panel_uuid]
        if not cls._set_enabled_extensions(without_dtp):
            return False
        time.sleep(cls._DISABLE_STEP_SEC)

        ok, msg = ShellReloader.enable_extension_dbus(
            panel_uuid,
            enable=True,
            timeout=cls._SHELL_DBUS_TIMEOUT_SEC,
        )
        if not ok:
            log.warning(
                "post-load EnableExtension failed for %s: %s",
                panel_uuid,
                msg,
            )
            return False
        time.sleep(cls._DTP_REENABLE_SETTLE_SEC)

        live = cls._dash_to_panel_live_state(panel_uuid)
        if live is not False:
            return True

        log.warning("%s did not enter a live state after EnableExtension", panel_uuid)
        if not cls._set_enabled_extensions(desired):
            return False
        time.sleep(cls._DTP_REENABLE_SETTLE_SEC)

        ok, msg = ShellReloader.enable_extension_dbus(
            panel_uuid,
            enable=True,
            timeout=cls._SHELL_DBUS_TIMEOUT_SEC,
        )
        if not ok:
            log.warning(
                "fallback EnableExtension failed for %s: %s",
                panel_uuid,
                msg,
            )
            return False
        time.sleep(cls._DTP_REENABLE_SETTLE_SEC)

        live = cls._dash_to_panel_live_state(panel_uuid)
        return live is not False

    @classmethod
    def _enable_extensions_after_load(cls, uuids: Iterable[str]) -> bool:
        ordered = []
        seen = set()
        for uuid in uuids:
            if not uuid or uuid in seen:
                continue
            ordered.append(uuid)
            seen.add(uuid)

        success = True
        for uuid in ordered:
            ok, msg = ShellReloader.enable_extension_dbus(
                uuid,
                enable=True,
                timeout=cls._SHELL_DBUS_TIMEOUT_SEC,
            )
            if not ok:
                log.warning("post-load EnableExtension failed for %s: %s", uuid, msg)
                success = False
                continue

            time.sleep(
                cls._DTP_REENABLE_SETTLE_SEC if uuid in _PANEL_UUIDS else cls._DISABLE_STEP_SEC
            )
            state = ShellReloader.get_extension_state(
                uuid,
                timeout=cls._SHELL_DBUS_TIMEOUT_SEC,
            )
            if state is not None and state not in _LIVE_EXTENSION_STATES:
                log.warning("%s did not enter a live state after EnableExtension", uuid)
                success = False

        return success

    @classmethod
    def _wait_extension_not_live(cls, uuid: str) -> bool:
        """Wait until Shell reports the extension out of live states."""
        deadline = time.monotonic() + cls._DISABLE_CONFIRM_TIMEOUT_SEC
        while time.monotonic() < deadline:
            state = ShellReloader.get_extension_state(
                uuid,
                timeout=cls._SHELL_DBUS_TIMEOUT_SEC,
            )
            if state is None or state not in _LIVE_EXTENSION_STATES:
                return True
            time.sleep(cls._DISABLE_STEP_SEC)
        state = ShellReloader.get_extension_state(
            uuid,
            timeout=cls._SHELL_DBUS_TIMEOUT_SEC,
        )
        return state is None or state not in _LIVE_EXTENSION_STATES

    @classmethod
    def _wait_extension_live(cls, uuid: str) -> bool:
        """Wait until Shell reports the extension in a live state."""
        deadline = time.monotonic() + cls._DISABLE_CONFIRM_TIMEOUT_SEC
        while time.monotonic() < deadline:
            state = ShellReloader.get_extension_state(
                uuid,
                timeout=cls._SHELL_DBUS_TIMEOUT_SEC,
            )
            if state is None or state in _LIVE_EXTENSION_STATES:
                return True
            time.sleep(cls._DISABLE_STEP_SEC)
        state = ShellReloader.get_extension_state(
            uuid,
            timeout=cls._SHELL_DBUS_TIMEOUT_SEC,
        )
        return state is None or state in _LIVE_EXTENSION_STATES

    @classmethod
    def _remove_enabled_extension_from_switch_data(cls, data: str, uuid: str) -> str:
        if not data or not uuid:
            return data
        shell_values = cls._section_key_values(data, "/org/gnome/shell")
        if "enabled-extensions" not in shell_values:
            return data
        enabled = [u for u in cls._string_list(shell_values["enabled-extensions"]) if u != uuid]
        return cls._replace_or_add_dconf_key(
            data,
            "/org/gnome/shell",
            "enabled-extensions",
            cls._quote_string_list(enabled),
        )

    @classmethod
    def _disable_extension_in_switch_data(cls, data: str, uuid: str) -> str:
        if not data or not uuid:
            return data
        shell_values = cls._section_key_values(data, "/org/gnome/shell")
        enabled = [u for u in cls._string_list(shell_values.get("enabled-extensions")) if u != uuid]
        disabled = [
            u for u in cls._string_list(shell_values.get("disabled-extensions")) if u != uuid
        ]
        disabled.append(uuid)
        out = cls._replace_or_add_dconf_key(
            data,
            "/org/gnome/shell",
            "enabled-extensions",
            cls._quote_string_list(enabled),
        )
        return cls._replace_or_add_dconf_key(
            out,
            "/org/gnome/shell",
            "disabled-extensions",
            cls._quote_string_list(disabled),
        )

    @classmethod
    def _disable_extensions_in_order(
        cls,
        uuids: Iterable[str],
        *,
        sort: bool = True,
        force_uuids: Optional[Iterable[str]] = None,
    ) -> bool:
        """
        Disable each extension via DBus with a small delay between calls.

        ``sort=True`` keeps the old stable UUID order for generic batches.
        ``sort=False`` preserves caller order for batches already ordered
        by GNOME Shell load order.

        We do NOT use ``gsettings set ... disable-user-extensions=true``
        for this because that triggers an async cascade where the Shell
        disables extensions in implementation-defined (non-deterministic)
        order and runs them concurrently. That race caused gnome-shell
        SIGSEGV on real layout transitions: ``copyous`` ``disable()``
        called ``theme.destroy()``, which fired a signal handler bound
        inside dash-to-panel's ``enable()``; the handler then read
        ``Me.settings.get_string()`` on dash-to-panel — but DTP had
        already been torn down, so ``Me.settings`` was null. JS errors
        cascaded into disposed-object accesses and the Shell crashed
        back to GDM.

        Sorted UUIDs put ``copyous@…`` before ``dash-to-panel@…``
        (``c`` < ``d``), so cross-extension callbacks during ``copyous``'s
        teardown still see a live DTP. The 0.1s gap lets each extension's
        ``disable()`` body run to completion before the next one starts.

        Returns False if the Shell DBus path timed out repeatedly and
        the caller should skip further extension DBus work in this apply.
        """
        force_set = {u for u in (force_uuids or ()) if u}

        def can_disable(uuid: str) -> bool:
            return bool(uuid) and (uuid not in _NO_DISABLE or uuid in force_set)

        if sort:
            ordered_uuids = sorted({u for u in uuids if can_disable(u)})
        else:
            ordered_uuids = []
            seen = set()
            for uuid in uuids:
                if not can_disable(uuid) or uuid in seen:
                    continue
                ordered_uuids.append(uuid)
                seen.add(uuid)

        timeout_count = 0
        for uuid in ordered_uuids:
            states = ShellReloader.list_extensions_state()
            if states:
                state = states.get(uuid)
                if state is not None and state not in _LIVE_EXTENSION_STATES:
                    log.info(
                        "skipping DisableExtension for non-live %s (state=%s)",
                        uuid,
                        state,
                    )
                    continue

            ok, msg = ShellReloader.enable_extension_dbus(
                uuid,
                enable=False,
                timeout=cls._SHELL_DBUS_TIMEOUT_SEC,
            )
            if ok:
                timeout_count = 0
                time.sleep(cls._DISABLE_STEP_SEC)
                if not cls._wait_extension_not_live(uuid):
                    log.warning("%s still live after DisableExtension", uuid)
                continue

            log.warning("DisableExtension failed for %s: %s", uuid, msg)
            if "timed out" not in (msg or "").lower():
                continue

            timeout_count += 1
            if timeout_count >= cls._MAX_DISABLE_DBUS_TIMEOUTS:
                log.warning(
                    "aborting extension disable phase after %d DBus timeouts",
                    timeout_count,
                )
                return False
        return True

    @staticmethod
    def _leaving_extensions_in_disable_order(
        before_uuids: Iterable[str],
        leaving: Set[str],
    ) -> List[str]:
        """
        Disable leaving extensions from newest to oldest Shell load order.

        GNOME Shell rebases later extensions when an earlier extension is
        disabled. Reversing the active order removes later leaving
        extensions first, so paired layouts such as Hybrid -> G-Unity do
        not disable dash-to-panel once via ArcMenu's rebase and again via
        our direct call.
        """
        leaving_set = {u for u in leaving if u}
        ordered = []
        seen = set()
        for uuid in reversed(list(before_uuids or ())):
            if uuid in leaving_set and uuid not in seen:
                ordered.append(uuid)
                seen.add(uuid)
        ordered.extend(sorted(leaving_set - seen))
        return ordered

    @classmethod
    def _persist_to_settings_file(cls, data: str) -> Tuple[bool, str]:
        """
        Atomically write ``data`` (the layout text) to
        ``~/.config/dconf/settings.gnome``.

        The layout file is the single source of truth for the desktop
        state, so the persisted file is a verbatim copy of it (with DTP
        monitor keys already rewritten to local IDs by the caller).
        Atomic via ``.tmp`` + rename, with a ``.bak`` of the previous
        version, mirroring ``dconf-sync-monitor-gnome``'s behaviour.
        """
        if not data or len(data) < cls._MIN_DUMP_BYTES:
            return False, "layout text is empty/tiny"

        try:
            SETTINGS_GNOME.parent.mkdir(parents=True, exist_ok=True)
            if SETTINGS_GNOME.exists() and SETTINGS_GNOME.stat().st_size > 0:
                bak = SETTINGS_GNOME.parent / (SETTINGS_GNOME.name + ".bak")
                try:
                    bak.write_bytes(SETTINGS_GNOME.read_bytes())
                except Exception as exc:
                    log.debug("could not create .bak: %s", exc)
            atomic_write_text(SETTINGS_GNOME, data)
            digest = hashlib.sha256(data.encode("utf-8")).hexdigest()
            try:
                atomic_write_text(
                    _LAYOUT_HASH_FILE,
                    f"{digest}  {SETTINGS_GNOME.name}\n",
                )
            except Exception as exc:
                log.warning("could not write Big Gnome Center hash marker: %s", exc)
            return True, str(SETTINGS_GNOME)
        except Exception as exc:
            return False, f"write failed: {exc}"

    @staticmethod
    def _enabled_extensions() -> List[str]:
        """Lê ``/org/gnome/shell/enabled-extensions`` como lista de UUIDs."""
        ok, raw = run_cmd(["dconf", "read", "/org/gnome/shell/enabled-extensions"], timeout=5)
        if not ok or not raw:
            return []
        # dconf returns a GVariant string like ['uuid@a', 'uuid@b']
        try:
            import ast

            val = ast.literal_eval(raw)
            return [u for u in val if isinstance(u, str) and u]
        except (ValueError, SyntaxError) as exc:
            log.debug("parse enabled-extensions failed: %s -> %s", raw, exc)
            return []

    @staticmethod
    def _parse_dtp_json(raw: str) -> dict:
        """
        Parse dash-to-panel's monitor-keyed JSON-string dconf value.
        Returns ``{}`` on failure. The dconf wire format is
        ``'{"key":...}'`` (single-quoted GVariant string with JSON inside).
        """
        if not raw:
            return {}
        s = raw.strip()
        # Strip GVariant single-quote wrapping
        if len(s) >= 2 and s[0] == "'" and s[-1] == "'":
            s = s[1:-1]
        try:
            d = json.loads(s)
        except json.JSONDecodeError:
            return {}
        return d if isinstance(d, dict) else {}

    @classmethod
    def _read_dtp_monitor_keys(cls) -> Set[str]:
        """
        Discover the local machine's dash-to-panel monitor IDs.

        Strategy: query mutter via DBus for the real (vendor, serial) of
        each connected monitor and reconstruct the id the same way DTP does
        (``f"{vendor}-{serial}"`` when both present, else the connector name,
        else the numeric index). Falls back to reading existing dconf keys
        if mutter is unreachable — but mutter is the source of truth, since
        dconf may carry stale ``unknown-unknown`` entries from a previous
        layout generated on a VM with no EDID, which won't match the actual
        identifier DTP computes at runtime.

        Must be called *before* the ``dconf load``, since the rewrite
        is what makes the loaded data carry local-machine IDs.
        """
        keys = cls._read_dtp_monitor_ids_from_mutter()
        if keys:
            return keys
        # Fallback to whatever dconf already has.
        keys = set()
        for k in _DTP_MONITOR_KEYED:
            ok, raw = run_cmd(["dconf", "read", f"{_DTP_BASE}/{k}"], timeout=5)
            if not ok:
                continue
            d = cls._parse_dtp_json(raw)
            keys.update(d.keys())
        return keys

    @classmethod
    def _read_dtp_monitor_ids_from_mutter(cls) -> Set[str]:
        """
        Ask org.gnome.Mutter.DisplayConfig.GetCurrentState for the connected
        monitors and reconstruct the dash-to-panel monitor id format.

        DTP source (panelSettings.js): ``id = vendor && serial ? f"{vendor}-{serial}"
        : connector || index``. We replicate that logic here so the keys we
        write to dconf match exactly what DTP will look up at runtime.
        """
        ok, raw = run_cmd(
            [
                "gdbus",
                "call",
                "--session",
                "--dest",
                "org.gnome.Mutter.DisplayConfig",
                "--object-path",
                "/org/gnome/Mutter/DisplayConfig",
                "--method",
                "org.gnome.Mutter.DisplayConfig.GetCurrentState",
            ],
            timeout=cls._SHELL_DBUS_TIMEOUT_SEC,
        )
        if not ok or not raw:
            return set()
        # Each physical monitor appears as a 4-tuple
        # ('connector', 'vendor', 'product', 'serial') inside the GVariant.
        import re

        ids: Set[str] = set()
        pattern = re.compile(r"\('([^']*)',\s*'([^']*)',\s*'([^']*)',\s*'([^']*)'\)")
        for idx, match in enumerate(pattern.finditer(raw)):
            connector, vendor, _product, serial = match.groups()
            if vendor and serial:
                ids.add(f"{vendor}-{serial}")
            elif connector:
                ids.add(connector)
            else:
                ids.add(str(idx))
        return ids

    @classmethod
    def _rewrite_dtp_keys_in_text(cls, text: str, local_keys: Set[str]) -> str:
        """
        Rewrite dash-to-panel monitor-keyed values in a dconf dump string so
        the JSON keys match the local machine's monitor IDs.

        Layout files are typically generated on a different machine — they
        ship with foreign monitor IDs (or ``unknown-unknown`` in VMs). At
        login, DTP looks up its config by the runtime-computed local id
        (``vendor-serial`` per panelSettings.js) and falls back to vanilla
        defaults when nothing matches — that fallback is what causes the
        visible flash on the way to the desktop. Pre-rewriting the layout
        text fixes the file we persist AND the data we feed to dconf load,
        so both sides see the right keys without any post-load patching.
        """
        if not local_keys:
            return text
        out_lines: List[str] = []
        for line in text.splitlines():
            if "=" not in line:
                out_lines.append(line)
                continue
            key, _, value = line.partition("=")
            if key.strip() not in _DTP_MONITOR_KEYED:
                out_lines.append(line)
                continue
            d = cls._parse_dtp_json(value.strip())
            if not d:
                out_lines.append(line)
                continue
            if set(d.keys()) == local_keys:
                out_lines.append(line)
                continue
            source = next(iter(d.values()))
            new_d = {lk: source for lk in local_keys}
            new_json = json.dumps(new_d, separators=(",", ":"))
            escaped = new_json.replace("\\", "\\\\").replace("'", "\\'")
            out_lines.append(f"{key}='{escaped}'")
        # Preserve trailing newline if the input had one.
        joined = "\n".join(out_lines)
        if text.endswith("\n") and not joined.endswith("\n"):
            joined += "\n"
        return joined

    # ── API publica ──────────────────────────────────────────────────────────

    @classmethod
    @_serialized_layout_switch
    def load_dconf_safely(
        cls,
        data: str,
        persist: bool = True,
        before_uuids: Optional[Iterable[str]] = None,
        progress_cb: Optional[Callable[[str], None]] = None,
        layout_label: str = "",
        layout_label_from: str = "",
        layouts_dir: Optional[Path] = None,
        icon_from: str = "",
        icon_to: str = "",
        layout_id: str = "",
    ) -> Tuple[bool, str]:
        """
        Apply a layout under the shared writer lock and durable journal.

        Persist the target export before teardown, then commit its generation
        only after successful completion. Failure restores the captured files
        and keeps automatic saves quarantined. The next successful application
        or pre-Shell login recovers normal persistence.

        The Qt theme watcher and dconf-sync monitor are paused during mutation.
        The writer lock and durable transaction remain active throughout.
        Live resets stay scoped to owned extension settings.

        persist=False changes live settings without replacing the committed
        snapshot. progress_cb failures never interrupt an application.
        """
        if not data or not data.strip():
            return False, "empty dconf data"

        # Without GNOME Shell (System Recovery runs Mutter alone) nothing can
        # switch live: the layout is staged below for the next login.
        offline = not HelperClient.shell_running()
        if offline:
            active_helper_uuid = ""
            discovered = False
        else:
            helper_ok, helper_info = HelperClient.ensure_available()
            if not helper_ok:
                detail = f": {helper_info}" if helper_info else ""
                return False, tr("Big Gnome Center Helper is required to apply layouts.") + detail

            active_helper_uuid = HelperClient.active_uuid()
            if active_helper_uuid == LEGACY_HELPER_UUID:
                # Never transfer the shared D-Bus object between helper UUIDs in
                # one Shell session. GNOME can leave both module instances alive,
                # making CompleteSwitch race the replacement helper export. Stage
                # the target below and keep the legacy desktop untouched.
                discovered = False
                discovery_info = "legacy helper migration requires a new session"
            else:
                discovered, discovery_info = HelperClient.discover_installed_components()
            if not discovered:
                log.warning(
                    "could not discover newly installed layout components: %s", discovery_info
                )

        try:
            data = cls._preserve_clipboard_settings(data)
        except Exception as exc:
            return False, str(exc)
        data = cls._preserve_layout_independent_settings(data)
        data = cls._inject_helper_uuid(
            data,
            before_uuids,
            # A staged next-login layout must contain only the replacement
            # helper. Keeping the live legacy UUID in that file would make the
            # two helpers contend for one D-Bus object after login.
            active_helper_uuid=active_helper_uuid if discovered else "",
            available_uuids=HelperClient.installed_extension_uuids(),
        )
        data = cls._apply_user_component_overrides(data, original=bool(layout_id))
        # Snapshots may predate the runtime or contain a stale profile. Select
        # the requested layout inside the transaction, never from UI refresh.
        runtime_layout_id = layout_id or next(
            (key for key, name in _LAYOUT_DISPLAY_NAMES.items() if name == layout_label),
            "",
        )
        data = cls._inject_runtime_active_layout(data, runtime_layout_id)
        if layout_id:
            data = cls._apply_original_frosted_glass_defaults(data)
            shell_major = gnome_shell_version()[0]
            if shell_major == 50:
                data = cls._apply_gnome50_overview_default(data, layout_id)
            elif shell_major >= 51:
                data = cls._apply_original_glass_surfaces(data, layout_id)

        data = cls._retire_blur_my_shell(data)
        data = cls._rewrite_shell_theme_mode(data, prefer_dark=None)
        cls._unit_cache = {}
        cls.last_apply_cleanroom = False
        cls.last_apply_staged = False
        cls.last_apply_offline = False

        previous_files = None
        transaction = None

        def finish(result: Tuple[bool, str], *, exception=False) -> Tuple[bool, str]:
            nonlocal previous_files, transaction
            store, transaction = transaction, None
            if store is not None:
                try:
                    if result[0]:
                        if persist:
                            store.publish(data, managed=True, staged=cls.last_apply_staged)
                        else:
                            store.complete_without_snapshot()
                    else:
                        store.abort()
                except Exception as exc:
                    result = False, f"{result[1]}; persistence transaction failed: {exc}"
                    try:
                        store.abort()
                    except Exception:
                        log.exception("could not mark persistence recovery required")
                    # An incomplete journal remains guarded, including on disk-full.
                if not result[0]:
                    recovery_notice = "automatic saving paused; reapply a layout or log in again"
                    log.warning(recovery_notice)
                    if not exception:
                        result = False, f"{result[1]}; {recovery_notice}"
            previous, previous_files = previous_files, None
            if not result[0] and previous is not None:
                restored, error = cls._restore_persisted_settings(previous)
                if not restored:
                    return False, f"{result[1]}; settings.gnome recovery failed: {error}"
            return result

        if offline or active_helper_uuid == LEGACY_HELPER_UUID:
            shell_values = cls._section_key_values(data, "/org/gnome/shell")
            target = set(cls._string_list(shell_values.get("enabled-extensions")))
            required = target & _STRUCTURAL_EXTENSION_UUIDS
            installed = HelperClient.installed_extension_uuids()
            if offline or not required <= installed:
                valid, validation_error = cls._validate_structural_extensions(data, offline=offline)
                if not valid:
                    return False, validation_error
            if not persist:
                return False, "a layout applied without a live switch needs a new session"

            try:
                cls._sync_lock_acquire()
            except OSError as exc:
                return False, f"cannot pause dconf synchronization: {exc}"
            try:
                cls._refresh_sync_monitor()
                try:
                    previous_files = cls._capture_persisted_settings()
                except (OSError, UnicodeError) as exc:
                    return False, f"cannot capture settings.gnome recovery files: {exc}"
                transaction = open_store(SETTINGS_GNOME)
                transaction.begin()
                # The next login resets dconf to this text: keep every setting
                # the layout does not own, as a live switch would. begin() left
                # a valid generation or raised.
                data = cls._merge_staged_layout(
                    next(transaction.candidates(transaction.read())), data, layouts_dir
                )
                ok_persist, info = cls._persist_to_settings_file(data)
                if not ok_persist:
                    return finish((False, f"settings.gnome write failed: {info}"))
                cls._renew_settings_freshness()
                cls.last_apply_staged = True
                cls.last_apply_offline = offline
                return finish((True, "layout staged for the next session"))
            except Exception as exc:
                failed, message = finish((False, str(exc)), exception=True)
                if message != str(exc):
                    raise RuntimeError(message) from exc
                raise
            finally:
                cls._sync_lock_release()

        valid, validation_error = cls._validate_structural_extensions(data)
        if not valid:
            return False, validation_error

        def progress(label: str) -> None:
            if progress_cb is None:
                return
            try:
                progress_cb(label)
            except Exception as exc:
                log.debug("progress_cb raised: %s", exc)

        try:
            cls._sync_lock_acquire()
        except OSError as exc:
            return False, f"cannot pause dconf synchronization: {exc}"
        persisted = False
        sync_monitor_paused = False
        try:
            cls._refresh_sync_monitor()
            sync_monitor_paused = cls._sync_monitor("stop")
            cls._qt_theme_watcher("stop")

            if persist:
                try:
                    previous_files = cls._capture_persisted_settings()
                except (OSError, UnicodeError) as exc:
                    return False, f"cannot capture settings.gnome recovery files: {exc}"
            transaction = open_store(SETTINGS_GNOME)
            transaction.begin()
            if persist:
                ok_persist, info = cls._persist_to_settings_file(data)
                if not ok_persist:
                    log.warning("could not persist settings.gnome: %s", info)
                    return finish((False, f"settings.gnome write failed: {info}"))
                persisted = True

            # Prefer the helper protocol when present. v7+ tears down and
            # rebuilds Shell components under its curtain, while this process
            # applies the dconf delta between BeginSwitch and CompleteSwitch.
            # Keeping dconf mutation outside a pending GJS D-Bus invocation
            # avoids the Shell/libdconf deadlock seen under repeated switches.
            helper_version = HelperClient.helper_version()
            if helper_version >= _HELPER_CLEANROOM_VERSION:
                progress("Applying layout…")
                return finish(
                    cls._apply_via_helper_v7(
                        data,
                        layout_label=layout_label,
                        layout_label_from=layout_label_from,
                        layouts_dir=layouts_dir,
                        icon_from=icon_from,
                        icon_to=icon_to,
                    )
                )
            if helper_version > 0:
                progress("Applying layout…")
                return finish(cls._apply_via_helper(data, layouts_dir=layouts_dir))

            # Disable LEAVING extensions (present in before but not in
            # target), with one exception: dash-to-panel is restarted when
            # the target layout uses it. DTP does not reliably rebuild its
            # panel actors from live GSettings updates, so layouts that keep
            # it enabled (Desk-UX -> Hybrid, or reapplying Hybrid) can show
            # stale icon sizes/positions unless its enable() runs after the
            # target settings are fully loaded.
            # Why not disable other STAYING extensions:
            #
            # Shell's ``_callExtensionDisable`` performs a "rebase" — it
            # disables every extension loaded *after* the target in
            # ``_extensionOrder``, then re-enables them. So when we
            # disable extension X, every later extension Y goes through
            # a stateObj.disable()+stateObj.enable() cycle, even if Y is
            # also about to be disabled. After our DBus call returns,
            # Shell splices X out of ``_extensionOrder`` — Y's later
            # disable then has fewer (or no) post-X extensions to rebase.
            #
            # Repeatedly disabling STAYING extensions mutates
            # ``enabled-extensions`` into many transient states (sometimes
            # down to ``@as []``). GNOME Shell processes those changes
            # asynchronously; the later dconf load can then race pending
            # enable/disable work and make singleton-heavy extensions such
            # as Community Dock, Drive Menu and Pamac Updates enter ERROR
            # ("already initialized" / status indicator conflicts).
            #
            # LEAVING extensions are still disabled before the orphan reset,
            # because their entire settings branch may be removed.
            shell_values = cls._section_key_values(data, "/org/gnome/shell")
            target_enabled_order = cls._string_list(shell_values.get("enabled-extensions"))
            target_enabled = set(target_enabled_order)
            if not target_enabled:
                target_enabled = cls._parse_target_enabled_extensions(data)
            target_enabled.difference_update(
                {_LEGACY_LIGHT_STYLE_UUID, _LEGACY_USER_THEME_UUID, _LEGACY_GTK_THEME_UUID}
            )
            target_enabled_order = [
                uuid
                for uuid in target_enabled_order
                if uuid
                not in {
                    _LEGACY_LIGHT_STYLE_UUID,
                    _LEGACY_USER_THEME_UUID,
                    _LEGACY_GTK_THEME_UUID,
                }
            ]
            live_target_enabled = set(target_enabled)
            before_set = {u for u in (before_uuids or ()) if u}
            target_panel_uuid = next(
                (uuid for uuid in _PANEL_UUIDS if uuid in target_enabled),
                None,
            )
            target_uses_dtp = target_panel_uuid is not None
            target_panel_menus = [
                uuid for uuid in (_COMMUNITY_MENU_UUID, _ARCMENU_UUID) if uuid in target_enabled
            ]
            target_panel_menus_after_dtp = target_panel_menus if target_uses_dtp else []
            leaving = before_set - live_target_enabled
            fragile_live_leaving = {uuid for uuid in leaving if uuid in _FRAGILE_LIVE_LEAVING}
            fragile_live_entering_order = [
                uuid
                for uuid in target_enabled_order
                if uuid in _FRAGILE_LIVE_ENTERING and uuid not in before_set
            ]
            panel_live_transition = bool(fragile_live_leaving or fragile_live_entering_order)
            disable_batch = (
                {uuid for uuid in fragile_live_leaving if uuid not in _NO_DISABLE}
                if panel_live_transition
                else {uuid for uuid in leaving if uuid not in _NO_DISABLE}
            )
            restart_target_dtp = bool(target_panel_uuid and target_panel_uuid in before_set)
            if restart_target_dtp:
                # GNOME Shell rebases later extensions when any earlier
                # extension is disabled. If dash-to-panel stays enabled,
                # that implicit rebase can call its async disable() with
                # panelManager still null and leave a ghost panel. Restart
                # DTP first so later removals cannot rebase it, and so its
                # own panel actors are rebuilt from complete target settings.
                disable_batch.add(target_panel_uuid)

            shell_dbus_available = True
            if disable_batch:
                progress("Disabling extensions…")
            if disable_batch:
                leaving_order = cls._leaving_extensions_in_disable_order(
                    before_uuids,
                    disable_batch,
                )
                if restart_target_dtp:
                    leaving_order = [
                        target_panel_uuid,
                        *[u for u in leaving_order if u != target_panel_uuid],
                    ]
                shell_dbus_available = cls._disable_extensions_in_order(
                    leaving_order,
                    sort=False,
                )
                # Let last extension's disable() body finish before the
                # orphan reset removes its settings branch.
                time.sleep(cls._SETTLE_SEC)

            progress("Loading layout…")
            # Clear keys from the previous layout that the new layout
            # doesn't cover (scoped to layout-owned branches). Done after
            # disabling extensions so most Notify signals fire into
            # dead code, before the load so target wins everywhere.
            skip_orphan_subdirs = {
                subdir
                for uuid in fragile_live_leaving
                for subdir in (_EXTENSION_SETTINGS_SUBDIRS.get(uuid),)
                if subdir
            }
            if panel_live_transition:
                skip_orphan_subdirs.update(
                    subdir
                    for uuid in leaving
                    for subdir in (cls._extension_settings_subdir(uuid),)
                    if subdir
                )
            cls._reset_orphan_keys(data, skip_subdirs=skip_orphan_subdirs, layouts_dir=layouts_dir)
            settings_data, extension_switch_data = cls._split_shell_extension_switch_keys(data)
            post_dtp_enabled: List[str] = []
            if target_uses_dtp:
                extension_switch_data = cls._remove_enabled_extension_from_switch_data(
                    extension_switch_data,
                    target_panel_uuid,
                )
            for uuid in target_panel_menus_after_dtp:
                extension_switch_data = cls._remove_enabled_extension_from_switch_data(
                    extension_switch_data,
                    uuid,
                )
                post_dtp_enabled.append(uuid)
            staged_enabled_order = [
                uuid
                for uuid in target_enabled_order
                if uuid not in {target_panel_uuid, *post_dtp_enabled}
            ]

            ok, msg = run_cmd(
                ["dconf", "load", "/"],
                stdin_text=settings_data,
                timeout=20,
            )
            if not ok:
                log.warning("dconf load failed: %s", msg)
                return finish((False, f"dconf load failed: {msg}"))

            if extension_switch_data:
                ok, msg = run_cmd(
                    ["dconf", "load", "/"],
                    stdin_text=extension_switch_data,
                    timeout=10,
                )
                if not ok:
                    log.warning("dconf extension switch load failed: %s", msg)
                    return finish((False, f"dconf extension switch load failed: {msg}"))

            # Let Shell settle theme/panel extensions before starting the
            # next panel. GNOME Shell rebases later extensions during
            # DisableExtension, so the final enabled-extensions load is the
            # point where we verify that the old panel and Shell mode are
            # actually gone.
            for uuid in cls._leaving_extensions_in_disable_order(
                before_uuids,
                fragile_live_leaving,
            ):
                shell_dbus_available = cls._wait_extension_not_live(uuid) and shell_dbus_available

            after_uuids = cls._enabled_extensions()
            # Force fresh JS module init for a small allowlist of
            # visually-stateful extensions known to tolerate ReloadExtension.
            # Disable→Enable alone reuses the extension's JS module and
            # leaves stale CSS references in the Shell theme.
            # ReloadExtension does disable + drop module + load fresh +
            # enable, which is what logout would do — but per-extension,
            # without restarting gnome-shell.
            #
            # Keep dash-to-panel, ArcMenu, Community Dock and Big Shot out.
            # Their live gsettings handlers apply layout changes, while
            # ReloadExtension can leave them in Shell ERROR state or block
            # long enough to make the layout switch look broken.
            #
            # Only ``after``: extensions present in ``before`` but not
            # ``after`` are LEAVING the layout. They were either disabled
            # before the load when safe, or by Shell's own enabled-extensions
            # listener when the final switch keys were loaded.
            # Calling ``ReloadExtension`` on a leaving extension re-enables
            # it (Reload = disable+drop+load+enable), which re-creates its
            # actors. That's how the dash-to-panel bottom bar leaks into
            # g-unity after a desk-ux→g-unity switch: DTP gets disabled
            # cleanly, then Reload brings it back as a ghost actor.
            # Extensions that stay enabled across the switch live in
            # ``before ∩ after`` — already covered by
            # ``after`` alone, no union needed.
            dtp_rebuilt = False
            if target_uses_dtp:
                progress("Reloading components…")
                restart_uuids = after_uuids or staged_enabled_order or target_enabled
                dtp_rebuilt = cls._restart_dash_to_panel_after_load(restart_uuids)
                shell_dbus_available = shell_dbus_available and dtp_rebuilt
                if dtp_rebuilt:
                    after_uuids = cls._enabled_extensions()
                else:
                    log.warning("community-panel live rebuild failed; next login will be clean")
                time.sleep(cls._DTP_REENABLE_SETTLE_SEC)

            if post_dtp_enabled and dtp_rebuilt:
                progress("Reloading components…")
                post_dtp_ok = cls._enable_extensions_after_load(post_dtp_enabled)
                shell_dbus_available = shell_dbus_available and post_dtp_ok
                if post_dtp_ok:
                    after_uuids = cls._enabled_extensions()

            if after_uuids and shell_dbus_available:
                progress("Reloading components…")
                cls._reload_visual_extensions(after_uuids)
            elif after_uuids:
                log.warning("skipping visual extension reloads after DBus timeouts")

            # Note: we previously toggled ``org.gnome.Shell.OverviewActive``
            # true→false here to force a CSS style recompute on Main.panel.
            # That trick worked but flashed the Activities Overview for ~0.4 s,
            # which read to users as a "freeze" — especially layered on top
            # of the extension reloads that had just finished. The "Restart
            # the session for the 100% clean state" toast in page_layouts.py
            # already covers the residual case: settings.gnome is written
            # cleanly, so the next login renders transparency correctly.

            return finish((True, msg))
        except Exception as exc:
            failed, message = finish((False, str(exc)), exception=True)
            if message != str(exc):
                raise RuntimeError(message) from exc
            raise
        finally:
            # Renew the freshness window from apply completion (see
            # _renew_settings_freshness) so the watcher won't dump live
            # residue over the clean layout file.
            try:
                if persisted:
                    cls._renew_settings_freshness()
            finally:
                try:
                    cls._qt_theme_watcher("start")
                finally:
                    try:
                        if sync_monitor_paused:
                            cls._sync_monitor("start")
                    finally:
                        cls._sync_lock_release()

    @classmethod
    def apply(
        cls,
        config_path: Path,
        progress_cb: Optional[Callable[[str], None]] = None,
        label_from: str = "",
        icon_from: str = "",
        icon_to: str = "",
    ) -> Tuple[bool, str]:
        """
        Apply the bundled original layout as an absolute dconf state.

        Original layouts intentionally use their complete configuration and
        clean-room reset behavior. Saved user snapshots use the same complete
        representation so returning to a layout restores the captured state.

        ``progress_cb`` is forwarded to ``load_dconf_safely`` so the
        caller can update its loading overlay between stages.
        """
        if not config_path or not config_path.exists():
            return False, f"layout file not found: {config_path}"
        try:
            layout_text = config_path.read_text(encoding="utf-8")
        except Exception as exc:
            return False, f"cannot read layout file: {exc}"
        if not layout_text.strip():
            return False, "layout file is empty"

        local_dtp_monitors = cls._read_dtp_monitor_keys()
        layout_text = cls._rewrite_dtp_keys_in_text(layout_text, local_dtp_monitors)
        layout_text = cls._reset_original_runtime_overrides(
            layout_text,
            config_path.stem,
        )

        before = cls._enabled_extensions()
        force_shell_dark = config_path.stem in {
            "biggnome",
            "desk-ux",
            "g-unity",
            "minimal",
        }
        layout_text = cls._preserve_user_color_scheme(
            layout_text,
            force_shell_dark=force_shell_dark,
        )
        layout_text = cls._adjust_gtk_theme_for_scheme(layout_text)
        layout_text = cls._adjust_icon_theme_for_scheme(
            layout_text,
            light_variant=config_path.stem in {"classic", "hybrid"},
        )
        if not force_shell_dark:
            layout_text = cls._adjust_dtp_label_colors_for_scheme(layout_text)
        result = cls.load_dconf_safely(
            layout_text,
            persist=True,
            before_uuids=before,
            progress_cb=progress_cb,
            layout_label=cls._layout_display_label(config_path.stem),
            layout_label_from=label_from,
            layouts_dir=config_path.parent,
            icon_from=icon_from,
            icon_to=icon_to,
            layout_id=config_path.stem,
        )
        if result[0]:
            prefs = Settings()
            if not prefs.delete("community_menu_enabled"):
                log.warning("cannot clear original layout menu override: %s", prefs.last_error)
        return result
