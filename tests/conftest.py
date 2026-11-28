# SPDX-License-Identifier: MIT
"""Shared pytest fixtures for layout-switcher tests."""

import sys

import pytest

sys.dont_write_bytecode = True


@pytest.fixture
def tmp_dir(tmp_path):
    """Provide a temporary directory and return its Path."""
    return tmp_path


@pytest.fixture
def gnome_shell(monkeypatch):
    """A running GNOME Shell, whatever the host's own session bus has."""
    from helper_client import HelperClient

    monkeypatch.setattr(HelperClient, "shell_running", lambda: True)
