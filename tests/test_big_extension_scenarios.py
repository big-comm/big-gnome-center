# SPDX-License-Identifier: MIT
"""Big Tiling and Big Launcher modules, run in node: layout math, shortcuts,
drag snapping, workspaces (on a fake GNOME), matching, palette and calculator."""

import re
import shutil
import subprocess
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="node is required")

SCRIPTS = (
    "big_tiling_layout.mjs",
    "big_tiling_media_keys.mjs",
    "big_tiling_shortcuts.mjs",
    "big_tiling_snap.mjs",
    "big_tiling_workspaces.mjs",
    "big_launcher.mjs",
)


@pytest.mark.parametrize("script", SCRIPTS)
def test_scenarios(script):
    result = subprocess.run(
        ["node", str(Path(__file__).with_name(script))],
        capture_output=True,
        text=True,
        timeout=20,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert re.search(r"^[1-9][0-9]* .+ scenarios passed$", result.stdout, re.M), result.stdout
