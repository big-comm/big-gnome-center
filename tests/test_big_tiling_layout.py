# SPDX-License-Identifier: MIT
"""Big Tiling layout math, and the Center preview that mirrors it."""

import json
import random
import shutil
import subprocess
from pathlib import Path

import pytest

from ui.tiling_preview import compute_rects, neighbor

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="node is required")

SCRIPT = Path(__file__).with_name("big_tiling_layout.mjs")


def _node(*args, stdin=None):
    return subprocess.run(
        ["node", str(SCRIPT), *args],
        input=stdin,
        capture_output=True,
        text=True,
        timeout=20,
    )


def test_center_preview_matches_the_extension():
    # The preview draws only the main window and the side column (up to
    # max-stack windows), so compare that range without minimum sizes.
    rand = random.Random(20261122)
    cases = []
    for _ in range(300):
        n = rand.randint(1, 4)
        cases.append(
            {
                "n": n,
                "area": {
                    "x": rand.randint(0, 200),
                    "y": rand.randint(0, 60),
                    "width": rand.randint(900, 4000),
                    "height": rand.randint(600, 2200),
                },
                "ratio": rand.uniform(0.1, 0.9),
                "weights": [rand.uniform(0.2, 1.2) for _ in range(n - 1)],
                "gapIn": rand.randint(0, 32),
                "gapOut": rand.randint(0, 32),
                "maxStack": 3,
            }
        )
    # Exact halves: JavaScript rounds them up, Python's round() to even.
    for width, height, n in ((1001, 800, 2), (1000, 1001, 3)):
        cases.append(
            {
                "n": n,
                "area": {"x": 0, "y": 0, "width": width, "height": height},
                "ratio": 0.5,
                "weights": [],
                "gapIn": 0,
                "gapOut": 0,
                "maxStack": 3,
            }
        )
    result = _node("--dump", stdin=json.dumps(cases))
    assert result.returncode == 0, result.stderr
    expected = json.loads(result.stdout)

    for case, js in zip(cases, expected):
        a = case["area"]
        py_rects = compute_rects(
            case["n"],
            (a["x"], a["y"], a["width"], a["height"]),
            case["ratio"],
            case["weights"],
            case["gapIn"],
            case["gapOut"],
        )
        js_rects = [(r["x"], r["y"], r["width"], r["height"]) for r in js["rects"]]
        assert py_rects == js_rects, f"preview differs from the extension for {case}"
        for i, dirs in enumerate(js["neighbors"]):
            for direction, target in dirs.items():
                assert neighbor(py_rects, i, direction) == target, (case, i, direction)
