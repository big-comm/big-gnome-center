"""Big Tiling's highlight color: the chosen one or the system accent."""

import sys
from pathlib import Path

import pytest

pytest.importorskip("gi")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "usr/share/big-gnome-center"))

from constants import ACCENT_COLORS  # noqa: E402

try:
    from ui.tiling_preview import border_color  # noqa: E402
except (ImportError, ValueError):
    pytest.skip("GTK 4 is not available", allow_module_level=True)


class Settings:
    def __init__(self, **values):
        self.values = values

    def get_boolean(self, key):
        return self.values[key.replace("-", "_")]

    def get_string(self, key):
        return self.values[key.replace("-", "_")]


class Accent:
    def __init__(self, name):
        self.name = name

    def get_value(self, _key):
        return self

    def get_string(self):
        return self.name


def color(follow, accent):
    return border_color(
        Settings(border_follow_accent=follow, border_color="#123456"),
        Accent(accent),
    )


def test_chosen_color_is_kept_while_not_following():
    assert color(False, "orange") == "#123456"


@pytest.mark.parametrize("accent", sorted(ACCENT_COLORS))
def test_every_system_accent_is_followed(accent):
    assert color(True, accent) == ACCENT_COLORS[accent]


def test_unknown_accent_falls_back_to_blue():
    assert color(True, "future-color") == ACCENT_COLORS["blue"]
