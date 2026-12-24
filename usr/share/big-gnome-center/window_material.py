# SPDX-License-Identifier: MIT
"""Reversible GTK background styles for native GTK 4 application windows."""

import argparse
import ctypes
import os
import stat
import sys
import tempfile
from pathlib import Path

OWNER = b"/* Big Gnome Center window material. */\n"
NAME = "big-gnome-center-windows.css"
IMPORT = (
    "/* BEGIN Big Gnome Center windows */\n"
    f'@import url("{NAME}");\n'
    "/* END Big Gnome Center windows */\n"
).encode()
# GTK gives every window the "background" class; windows meant to be see-through
# drop it. User CSS outranks application CSS regardless of specificity, so the
# exclusions below name the windows that must never be tinted:
# - dialog windows keep an opaque surface, like embedded dialogs;
# - the desktop icons (DING) window and its widgets show the wallpaper;
# - Ashyterm and BigCam keep their own palette and only add the blur;
# - Chromium browsers read GTK colors through a "window.background.chromium"
#   node to paint their own frame; a transparent one leaves the tab strip clear.
EXCLUDED = (
    ".dialog",
    ".messagedialog",
    "#desktopwindow",
    "#testwindow",
    "#errorstate",
    ".ding-widget-window",
    ".ashyterm-window",
    ".bgc-bigcam",
    ".chromium",
)
SELECTORS = "window.background" + "".join(f":not({name})" for name in EXCLUDED)
DIALOG_SELECTORS = f"{SELECTORS} dialog"
OPAQUE_PALETTE = """        --window-bg-color: @window_bg_color;
        --view-bg-color: @view_bg_color;
        --headerbar-bg-color: @headerbar_bg_color;
        --headerbar-backdrop-color: @headerbar_backdrop_color;
        --sidebar-bg-color: @sidebar_bg_color;
        --sidebar-backdrop-color: @sidebar_backdrop_color;
"""


def render_opaque(selectors: str) -> str:
    return f"""    {selectors} {{
{OPAQUE_PALETTE}        background-color: @window_bg_color;
        backdrop-filter: none;
    }}
"""


def render_css(opacity: int, opaque_fullscreen: bool = False) -> bytes:
    """Tint backgrounds only; keep foreground and widget states untouched."""
    alpha = (60 + max(0, min(100, opacity)) * 0.4) / 100
    fullscreen = palette_fullscreen = ""
    if opaque_fullscreen:
        fullscreen = render_opaque(f"{SELECTORS}.fullscreen")
        palette_fullscreen = """    window.ashyterm-window.fullscreen,
    window.bgc-bigcam.fullscreen {
        background-color: @window_bg_color;
        backdrop-filter: none;
    }
"""
    return (
        OWNER
        + f"""@media (prefers-contrast: no-preference) {{
    {SELECTORS} {{
        --window-bg-color: transparent;
        --view-bg-color: transparent;
        --headerbar-bg-color: transparent;
        --headerbar-backdrop-color: transparent;
        --sidebar-bg-color: alpha(@window_bg_color, 0.20);
        --sidebar-backdrop-color: alpha(@window_bg_color, 0.20);
        background-color: alpha(@window_bg_color, {alpha:.2f});
        backdrop-filter: blur(30px);
    }}
{fullscreen}    {DIALOG_SELECTORS} {{
{OPAQUE_PALETTE}    }}
    window.bigrecorder .app-bg,
    window.bigrecorder .flat-header,
    window.bigrecorder .flat-toolbar,
    window.bigrecorder headerbar,
    window.bigrecorder windowhandle,
    window.bigrecorder .titlebar {{
        background-color: var(--window-bg-color);
    }}
    /* These panes paint the fixed @named colors, not the variables. */
    window.big-audio-converter .queue-pane {{
        background-color: var(--window-bg-color);
    }}
    window.big-audio-converter .sidebar,
    window.bns-window .bns-sidebar {{
        background-color: var(--sidebar-bg-color);
    }}
    window.org-gnome-TextEditor textview,
    window.org-gnome-TextEditor textview text {{
        background-color: transparent;
    }}
    window.community-release .main-view,
    window.community-release headerbar {{
        background-color: var(--window-bg-color);
    }}
    /* Mahjongg paints its theme backdrop opaque; keep the hue, pass the blur. */
    window toolbarview.postmodern {{
        background: hsl(from var(--bg-postmodern) h s
            calc(l * var(--bg-lightness-factor)) / {alpha:.2f});
    }}
    window toolbarview.smooth {{
        background: hsl(from var(--bg-smooth) h s
            calc(l * var(--bg-lightness-factor)) / {alpha:.2f});
    }}
    window toolbarview.educational {{
        background: hsl(from var(--bg-educational) h s
            calc(l * var(--bg-lightness-factor)) / {alpha:.2f});
    }}
    window.ashyterm-window {{
        backdrop-filter: blur(30px);
    }}
    window.bgc-bigcam {{
        backdrop-filter: blur(30px);
    }}
{palette_fullscreen}}}
""".encode()
    )


def render_reset() -> str:
    """Opaque rules that override a material GTK cached when the app started.

    GTK reads gtk.css once, so a window opened with the material keeps it
    after the sheet is emptied; a live provider above it puts the palette back.
    """
    return f"""@media (prefers-contrast: no-preference) {{
{render_opaque(SELECTORS)}    window.ashyterm-window,
    window.bgc-bigcam {{
        backdrop-filter: none;
    }}
}}
"""


def gtk_supports_blur() -> bool:
    """Check GTK without opening a display or joining the desktop D-Bus."""
    try:
        library = ctypes.CDLL("libgtk-4.so.1")
        version = tuple(
            getattr(library, symbol)()
            for symbol in (
                "gtk_get_major_version",
                "gtk_get_minor_version",
                "gtk_get_micro_version",
            )
        )
    except (AttributeError, OSError):
        return False
    return version >= (4, 23, 3)


def read_regular(path: Path) -> bytes | None:
    if path.is_symlink():
        raise ValueError(f"Refusing CSS symlink: {path}")
    try:
        if not stat.S_ISREG(path.stat().st_mode):
            raise ValueError(f"Refusing non-regular CSS: {path}")
        return path.read_bytes()
    except FileNotFoundError:
        return None


def replace_checked(path: Path, content: bytes, previous: bytes | None) -> None:
    if previous == content:
        return
    mode = stat.S_IMODE(path.stat().st_mode) if previous is not None else 0o600
    fd, temporary = tempfile.mkstemp(prefix=".bgc-windows-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fchmod(stream.fileno(), mode)
        if read_regular(path) != previous:
            raise ValueError(f"CSS changed during update: {path}")
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def sync_styles(
    config_dir: Path, enabled: bool, opacity: int = 37, opaque_fullscreen: bool = False
) -> None:
    directory = config_dir / "gtk-4.0"
    if directory.is_symlink():
        raise ValueError(f"Refusing GTK directory symlink: {directory}")
    if not directory.exists() and not enabled:
        return
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / NAME
    entry = directory / "gtk.css"
    original = read_regular(entry)
    material = read_regular(target)
    if material is not None and not material.startswith(OWNER):
        raise ValueError(f"Refusing unowned material file: {target}")
    user_css = original or b""
    if enabled and b"/* BEGIN Big Gnome Center windows */" in user_css and IMPORT not in user_css:
        raise ValueError("Managed CSS import was edited; preserving user changes")
    if enabled:
        replace_checked(target, render_css(opacity, opaque_fullscreen), material)
        if IMPORT not in user_css:
            # Preserve a UTF-8 BOM and all user bytes after our import.
            bom = b"\xef\xbb\xbf" if user_css.startswith(b"\xef\xbb\xbf") else b""
            replace_checked(entry, bom + IMPORT + user_css[len(bom) :], original)
    else:
        # Empty our sheet first so stale imports stay harmless.
        if material is not None:
            replace_checked(target, OWNER, material)
        if IMPORT in user_css:
            replace_checked(entry, user_css.replace(IMPORT, b""), original)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--enable", action="store_true")
    parser.add_argument("--opacity", type=int, default=37)
    parser.add_argument("--opaque-fullscreen", action="store_true")
    args = parser.parse_args()
    config_dir = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    try:
        supported = not args.enable or gtk_supports_blur()
        sync_styles(config_dir, args.enable and supported, args.opacity, args.opaque_fullscreen)
        if not supported:
            print("Window material requires GTK 4.23.3 with backdrop-filter", file=sys.stderr)
        return 0
    except (OSError, ValueError, ImportError) as error:
        print(f"Window material: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
