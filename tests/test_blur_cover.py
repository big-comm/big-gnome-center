"""The GTK module leaves out of the blur what a window's opaque content hides."""

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "bigstyle-gtk4-module"


@pytest.mark.skipif(
    not all(map(shutil.which, ("cc", "make", "pkg-config", "wayland-scanner"))),
    reason="needs the module's build tools",
)
def test_opaque_content_leaves_only_the_visible_blur(tmp_path):
    subprocess.run(["make", "-s", "-C", MODULE, f"BUILD={tmp_path}"], check=True)
    flags = subprocess.run(
        ["pkg-config", "--cflags", "--libs", "gtk4", "wayland-client"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split()
    program = tmp_path / "blur_cover"
    sources = [
        ROOT / "tests/blur_cover.c",
        MODULE / "src/background-effect.c",
        MODULE / "src/window-frame.c",
        tmp_path / "ext-background-effect-v1-protocol.c",
    ]
    subprocess.run(["cc", f"-I{tmp_path}", "-o", program, *sources, *flags, "-lm"], check=True)
    result = subprocess.run([program], capture_output=True, text=True, check=False)
    assert result.returncode == 0, result.stderr
