# SPDX-License-Identifier: MIT
"""Live, interactive miniature of Big Tiling.

The preview mirrors the extension's layout math (one main window on the left
and a vertical stack on the right) and redraws whenever a setting changes, so
users can see the result of gaps, width, border, glow and animation speed
before using the shortcuts on the desktop.
"""

import math
from typing import Dict, List, Optional, Tuple

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
from gi.repository import Gdk, Gio, Gtk

from constants import ACCENT_COLORS, tr
from ui.widgets import _rounded_rect

Rect = Tuple[float, float, float, float]

SCREEN_W = 1920.0
SCREEN_H = 1080.0
TOP_BAR = 32.0
RATIO_MIN = 0.2
RATIO_MAX = 0.8
WEIGHT_MIN = 0.15

# Free-floating positions (virtual 1920x1080 screen) used before tiling.
_FLOATING: Dict[str, Rect] = {
    "terminal": (150.0, 110.0, 860.0, 560.0),
    "files": (760.0, 250.0, 900.0, 600.0),
    "browser": (380.0, 470.0, 780.0, 500.0),
}


def _titles() -> Dict[str, str]:
    return {"terminal": tr("Terminal"), "files": tr("Files"), "browser": tr("Browser")}


def compute_rects(
    n: int, area: Rect, ratio: float, weights: List[float], gap_in: int, gap_out: int
) -> List[Rect]:
    """Python port of layout.js computeRects (keep both in sync)."""
    if n <= 0:
        return []
    x, y, w, h = area
    ix, iy = x + gap_out, y + gap_out
    iw, ih = max(1.0, w - 2 * gap_out), max(1.0, h - 2 * gap_out)
    if n == 1:
        return [(ix, iy, iw, ih)]
    ratio = min(RATIO_MAX, max(RATIO_MIN, ratio))
    master_w = _js_round((iw - gap_in) * ratio)
    rects: List[Rect] = [(ix, iy, master_w, ih)]
    stack_x = ix + master_w + gap_in
    stack_w = iw - master_w - gap_in
    m = n - 1
    weights = normalize_weights(weights, m)
    usable = ih - gap_in * (m - 1)
    cy = iy
    for i in range(m):
        last = i == m - 1
        hh = (iy + ih - cy) if last else _js_round(usable * weights[i])
        rects.append((stack_x, cy, stack_w, hh))
        cy += hh + gap_in
    return rects


def _js_round(value: float) -> int:
    """Math.round() of JavaScript: halves go up (Python's round() goes to even)."""
    return math.floor(value + 0.5)


def normalize_weights(weights: List[float], count: int) -> List[float]:
    if count <= 0:
        return []
    if len(weights) != count:
        return [1.0 / count] * count
    total = sum(weights)
    return [w / total for w in weights] if total > 0 else [1.0 / count] * count


def neighbor(rects: List[Rect], index: int, direction: str) -> int:
    """Python port of layout.js neighbor()."""
    if not 0 <= index < len(rects):
        return -1
    ax, ay, aw, ah = rects[index]
    best, best_score = -1, math.inf
    for j, (bx, by, bw, bh) in enumerate(rects):
        if j == index:
            continue
        if direction in ("left", "right"):
            gap = bx - (ax + aw) if direction == "right" else ax - (bx + bw)
            overlap = min(ay + ah, by + bh) - max(ay, by)
            off_axis = abs(by + bh / 2 - (ay + ah / 2))
        else:
            gap = by - (ay + ah) if direction == "down" else ay - (by + bh)
            overlap = min(ax + aw, bx + bw) - max(ax, bx)
            off_axis = abs(bx + bw / 2 - (ax + aw / 2))
        if gap < -4:
            continue
        score = max(0.0, gap) + (0 if overlap > 0 else 100000) + off_axis * 0.01
        if score < best_score:
            best, best_score = j, score
    return best


def border_color(settings: Gio.Settings, interface: Gio.Settings) -> str:
    """The ring's color: the one chosen here, or the system accent."""
    if not settings.get_boolean("border-follow-accent"):
        return settings.get_string("border-color")
    accent = interface.get_value("accent-color").get_string()
    return ACCENT_COLORS.get(accent, ACCENT_COLORS["blue"])


def _hex_to_rgb(value: str) -> Tuple[float, float, float]:
    rgba = Gdk.RGBA()
    if not rgba.parse(value or ""):
        rgba.parse("#A884FF")
    return rgba.red, rgba.green, rgba.blue


def _ease_out_expo(t: float) -> float:
    return 1.0 if t >= 1.0 else 1 - math.pow(2, -10 * t)


# Settings the preview draws.
_DRAWN_KEYS = frozenset(
    {
        "master-ratio",
        "resize-step",
        "gap-inner",
        "gap-outer",
        "animation-time",
        "animate",
        "border-color",
        "border-enabled",
        "border-follow-accent",
        "border-width",
        "glow-radius",
    }
)


class TilingPreview(Gtk.DrawingArea):
    """Miniature desktop that animates like the real extension."""

    def __init__(self, settings: Gio.Settings) -> None:
        super().__init__()
        self._settings = settings
        self._interface = Gio.Settings.new("org.gnome.desktop.interface")
        self._interface.connect("changed::accent-color", lambda *_a: self.queue_draw())
        self.set_content_height(300)
        self.set_hexpand(True)
        self.set_focusable(True)
        self.set_can_focus(True)
        self.add_css_class("big-tiling-preview")
        self.update_property(
            [Gtk.AccessibleProperty.LABEL],
            [tr("Big Tiling preview: press T, arrows, Shift+arrows or Alt+arrows")],
        )

        self.tiled = False
        self.order = ["terminal", "files", "browser"]
        self.focus_index = 0
        self.ratio = self._settings.get_double("master-ratio")
        self.weights: List[float] = []
        self.status = ""
        self._status_cb = None

        self._current: Dict[str, Rect] = dict(_FLOATING)
        self._from: Dict[str, Rect] = dict(_FLOATING)
        self._target: Dict[str, Rect] = dict(_FLOATING)
        self._anim_start: Optional[int] = None
        self._tick_id = 0

        self.set_draw_func(self._draw)
        click = Gtk.GestureClick()
        click.connect("pressed", lambda *_a: self.grab_focus())
        self.add_controller(click)
        keys = Gtk.EventControllerKey()
        keys.connect("key-pressed", self._on_key)
        self.add_controller(keys)
        focus = Gtk.EventControllerFocus()
        focus.connect("enter", lambda *_a: self.queue_draw())
        focus.connect("leave", lambda *_a: self.queue_draw())
        self.add_controller(focus)

        settings.connect("changed", self._on_setting_changed)

    # ── settings ────────────────────────────────────────────────────────────

    def _on_setting_changed(self, _settings, key: str) -> None:
        # The extension also writes its own state here (sizes, modes):
        # only what the preview draws restarts it.
        if key not in _DRAWN_KEYS:
            return
        if key == "master-ratio":
            self.ratio = self._settings.get_double("master-ratio")
        self._retarget()
        self.queue_draw()

    def set_status_callback(self, callback) -> None:
        self._status_cb = callback

    # ── actions (mirroring the extension) ───────────────────────────────────

    def toggle(self) -> None:
        self.tiled = not self.tiled
        if self.tiled:
            self.focus_index = 0
        self._say("organized" if self.tiled else "released")
        self._retarget()

    def focus(self, direction: str) -> None:
        if not self._require_tiled():
            return
        j = neighbor(self._tiled_rects(), self.focus_index, direction)
        if j >= 0:
            self.focus_index = j
        self._say("focus")
        self.queue_draw()

    def swap(self, direction: str) -> None:
        if not self._require_tiled():
            return
        j = neighbor(self._tiled_rects(), self.focus_index, direction)
        if j < 0:
            self._say("none")
            return
        i = self.focus_index
        self.order[i], self.order[j] = self.order[j], self.order[i]
        self.focus_index = j
        self._say("swap")
        self._retarget()

    def resize(self, direction: str) -> None:
        if not self._require_tiled():
            return
        step = self._settings.get_double("resize-step")
        n = len(self.order)
        i = self.focus_index
        if direction in ("left", "right"):
            new = self.ratio + (step if direction == "right" else -step)
            self.ratio = min(RATIO_MAX, max(RATIO_MIN, new))
        elif i > 0 and n >= 3:
            w = normalize_weights(self.weights, n - 1)
            k, m = i - 1, n - 1
            if direction == "down":
                pair = (k, k + 1) if k < m - 1 else (k - 1, k)
                delta = step
            else:
                pair = (k - 1, k) if k > 0 else (k, k + 1)
                delta = -step
            upper, lower = w[pair[0]] + delta, w[pair[1]] - delta
            if upper >= WEIGHT_MIN and lower >= WEIGHT_MIN:
                w[pair[0]], w[pair[1]] = upper, lower
                self.weights = w
        self._say("resize")
        self._retarget()

    def _require_tiled(self) -> bool:
        if not self.tiled:
            self._say("need-tile")
            return False
        return True

    def _say(self, code: str) -> None:
        self.status = code
        if self._status_cb:
            self._status_cb(code, _titles()[self.order[self.focus_index]])

    def _on_key(self, _ctrl, keyval: int, _keycode: int, state) -> bool:
        directions = {
            Gdk.KEY_Left: "left",
            Gdk.KEY_Right: "right",
            Gdk.KEY_Up: "up",
            Gdk.KEY_Down: "down",
        }
        if keyval in (Gdk.KEY_t, Gdk.KEY_T):
            self.toggle()
            return True
        direction = directions.get(keyval)
        if direction is None:
            return False
        if state & Gdk.ModifierType.SHIFT_MASK:
            self.swap(direction)
        elif state & Gdk.ModifierType.ALT_MASK:
            self.resize(direction)
        else:
            self.focus(direction)
        return True

    # ── geometry and animation ──────────────────────────────────────────────

    def _area(self) -> Rect:
        return (0.0, TOP_BAR, SCREEN_W, SCREEN_H - TOP_BAR)

    def _tiled_rects(self) -> List[Rect]:
        return compute_rects(
            len(self.order),
            self._area(),
            self.ratio,
            self.weights,
            self._settings.get_int("gap-inner"),
            self._settings.get_int("gap-outer"),
        )

    def _retarget(self) -> None:
        if self.tiled:
            rects = self._tiled_rects()
            target = {wid: rects[i] for i, wid in enumerate(self.order)}
        else:
            target = dict(_FLOATING)
        self._from = dict(self._current)
        self._target = target
        duration = self._settings.get_int("animation-time")
        if duration <= 0 or not self._settings.get_boolean("animate"):
            self._current = dict(target)
            self.queue_draw()
            return
        self._anim_start = None
        if not self._tick_id:
            self._tick_id = self.add_tick_callback(self._on_tick)

    def _on_tick(self, _widget, clock) -> bool:
        now = clock.get_frame_time()
        if self._anim_start is None:
            self._anim_start = now
        duration = max(1, self._settings.get_int("animation-time")) * 1000
        t = min(1.0, (now - self._anim_start) / duration)
        e = _ease_out_expo(t)
        for wid, (tx, ty, tw, th) in self._target.items():
            fx, fy, fw, fh = self._from.get(wid, (tx, ty, tw, th))
            self._current[wid] = (
                fx + (tx - fx) * e,
                fy + (ty - fy) * e,
                fw + (tw - fw) * e,
                fh + (th - fh) * e,
            )
        self.queue_draw()
        if t >= 1.0:
            self._tick_id = 0
            return False
        return True

    # ── drawing ─────────────────────────────────────────────────────────────

    def _draw(self, _area, cr, width: int, height: int) -> None:
        scale = min(width / SCREEN_W, height / SCREEN_H)
        ox = (width - SCREEN_W * scale) / 2
        oy = (height - SCREEN_H * scale) / 2
        cr.save()
        cr.translate(ox, oy)
        cr.scale(scale, scale)
        self._draw_desktop(cr)
        focused = self.order[self.focus_index] if self.tiled else self.order[0]
        drawing_order = [w for w in self.order if w != focused] + [focused]
        for wid in drawing_order:
            self._draw_window(cr, wid, wid == focused and self.tiled, scale)
        cr.restore()
        if self.has_focus():
            cr.set_source_rgba(*_hex_to_rgb(border_color(self._settings, self._interface)), 0.9)
            cr.set_line_width(2)
            _rounded_rect(cr, ox + 1, oy + 1, SCREEN_W * scale - 2, SCREEN_H * scale - 2, 10)
            cr.stroke()

    def _draw_desktop(self, cr) -> None:
        _rounded_rect(cr, 0, 0, SCREEN_W, SCREEN_H, 28)
        cr.clip()
        cr.set_source_rgb(0.043, 0.063, 0.188)
        cr.paint()
        # A soft aurora band, like the BigCommunity wallpaper.
        for i in range(14):
            alpha = 0.035
            cr.set_source_rgba(0.45, 0.35, 0.95, alpha)
            cr.save()
            cr.translate(1250, 620)
            cr.rotate(-0.55)
            cr.scale(1.0, 0.22)
            cr.arc(0, 0, 900 - i * 45, 0, 2 * math.pi)
            cr.restore()
            cr.fill()
        cr.set_source_rgba(0.02, 0.03, 0.09, 0.9)
        cr.rectangle(0, 0, SCREEN_W, TOP_BAR)
        cr.fill()
        cr.set_source_rgba(1, 1, 1, 0.9)
        _rounded_rect(cr, 24, 12, 44, 9, 4.5)
        cr.fill()

    def _draw_window(self, cr, wid: str, focused: bool, scale: float) -> None:
        x, y, w, h = self._current[wid]
        radius = 14.0
        color = _hex_to_rgb(border_color(self._settings, self._interface))
        border_on = self._settings.get_boolean("border-enabled")
        if focused and border_on:
            glow = self._settings.get_int("glow-radius")
            if glow > 0:
                steps = 10
                for i in range(steps, 0, -1):
                    grow = glow * i / steps
                    cr.set_source_rgba(*color, 0.085)
                    _rounded_rect(cr, x - grow, y - grow, w + 2 * grow, h + 2 * grow, radius + grow)
                    cr.fill()
        else:
            cr.set_source_rgba(0, 0, 0, 0.35)
            _rounded_rect(cr, x + 4, y + 10, w, h, radius)
            cr.fill()

        _rounded_rect(cr, x, y, w, h, radius)
        cr.set_source_rgb(0.075, 0.082, 0.15)
        cr.fill()
        cr.save()
        _rounded_rect(cr, x, y, w, h, radius)
        cr.clip()
        cr.set_source_rgb(0.11, 0.12, 0.2)
        cr.rectangle(x, y, w, 46)
        cr.fill()
        cr.set_source_rgba(1, 1, 1, 0.85)
        cr.select_font_face("Sans", 0, 1)
        cr.set_font_size(22)
        title = _titles()[wid]
        ext = cr.text_extents(title)
        cr.move_to(x + (w - ext.width) / 2, y + 30)
        cr.show_text(title)
        self._draw_content(cr, wid, x, y + 46, w, h - 46, color)
        cr.restore()

        if focused and border_on:
            width = max(1.0 / scale, self._settings.get_int("border-width") * 1.6)
            cr.set_source_rgb(*color)
            cr.set_line_width(width)
            _rounded_rect(
                cr, x - width / 2, y - width / 2, w + width, h + width, radius + width / 2
            )
            cr.stroke()

    @staticmethod
    def _draw_content(cr, wid: str, x: float, y: float, w: float, h: float, color) -> None:
        pad = 28
        if wid == "terminal":
            line_h = 34
            widths = [0.55, 0.35, 0.7, 0.25, 0.6, 0.4]
            for i, frac in enumerate(widths):
                yy = y + pad + i * line_h
                if yy + 14 > y + h:
                    break
                cr.set_source_rgba(*color, 0.9) if i % 3 == 0 else cr.set_source_rgba(1, 1, 1, 0.28)
                _rounded_rect(cr, x + pad, yy, (w - 2 * pad) * frac, 14, 7)
                cr.fill()
        elif wid == "files":
            size, gap = 70, 34
            cols = max(1, int((w - 2 * pad + gap) // (size + gap)))
            rows = max(1, int((h - 2 * pad + gap) // (size + gap)))
            for r in range(min(rows, 3)):
                for c in range(min(cols, 6)):
                    cr.set_source_rgba(*color, 0.85)
                    _rounded_rect(
                        cr,
                        x + pad + c * (size + gap),
                        y + pad + r * (size + gap),
                        size,
                        size * 0.8,
                        10,
                    )
                    cr.fill()
        else:
            cr.set_source_rgba(1, 1, 1, 0.12)
            _rounded_rect(cr, x + pad, y + pad, w - 2 * pad, 32, 16)
            cr.fill()
            cr.set_source_rgba(1, 1, 1, 0.22)
            _rounded_rect(cr, x + pad, y + pad + 60, (w - 2 * pad) * 0.6, 26, 8)
            cr.fill()
            for i in range(3):
                cr.set_source_rgba(1, 1, 1, 0.1)
                _rounded_rect(
                    cr, x + pad, y + pad + 110 + i * 30, (w - 2 * pad) * (0.9 - i * 0.12), 12, 6
                )
                cr.fill()
