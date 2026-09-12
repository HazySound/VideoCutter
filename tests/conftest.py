import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    """Point every DATA_DIR-derived path at a fresh temp folder."""
    import config
    d = str(tmp_path / "data")
    os.makedirs(d, exist_ok=True)
    monkeypatch.setattr(config, "DATA_DIR", d)
    return d
