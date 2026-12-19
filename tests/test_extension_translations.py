# SPDX-License-Identifier: MIT
"""Big Tiling's and Big Launcher's own strings are in the template too.

test_translations.py reads the Python sources only; these extensions are
JavaScript and use the same gettext domain.
"""

import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ROOT / "usr/share/locale/big-gnome-center.pot"
EXTENSIONS = ROOT / "usr/share/gnome-shell/extensions"

pytestmark = pytest.mark.skipif(shutil.which("msgcmp") is None, reason="gettext tools are required")


@pytest.mark.parametrize("uuid", ["big-tiling@communitybig.org", "big-launcher@communitybig.org"])
def test_extension_strings_are_in_the_template(uuid, tmp_path):
    sources = sorted(str(path) for path in (EXTENSIONS / uuid).glob("*.js"))
    extracted = tmp_path / "extracted.pot"
    subprocess.run(
        [
            "xgettext",
            "--language=JavaScript",
            "--from-code=UTF-8",
            "--keyword=_",
            "--keyword=gettext",
            f"--output={extracted}",
            *sources,
        ],
        check=True,
    )
    assert extracted.exists(), "xgettext found no strings in the extension"
    result = subprocess.run(
        ["msgcmp", "--use-untranslated", str(TEMPLATE), str(extracted)],
        capture_output=True,
        text=True,
        check=False,
        env={"LC_ALL": "C", "PATH": "/usr/bin"},
    )
    assert result.returncode == 0, result.stderr
