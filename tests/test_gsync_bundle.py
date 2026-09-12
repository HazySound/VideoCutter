import io
import json
import os
import zipfile

import pytest

from core import gsync


@pytest.fixture
def gs(data_dir, monkeypatch):
    monkeypatch.setattr(gsync, "DATA_DIR", data_dir)
    monkeypatch.setattr(gsync, "META_PATH", os.path.join(data_dir, "gsync_meta.json"))
    return data_dir


def put(root, rel, obj):
    p = os.path.join(root, *rel.split("/"))
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(obj, f)


def test_bundle_includes_per_video_work_and_skips_local(gs):
    put(gs, "encoded_library.json", {"e": 1})
    put(gs, "window_state.json", {"local": 1})
    put(gs, "google_token.json", {"secret": 1})
    put(gs, "sha1p_aaa/info.json", {"work": 1})
    put(gs, "sha1p_aaa/backups/timeline_1.json", {"b": 1})
    put(gs, "vendor/vlc/x.json", {"no": 1})
    put(gs, "extract_cache/k/meta.json", {"no": 1})
    open(os.path.join(gs, "sha1p_aaa", "thumbs.jpg"), "wb").close()
    open(os.path.join(gs, "sha1p_aaa", "info.json.tmp"), "w").close()
    assert gsync._target_files() == [
        "encoded_library.json", "sha1p_aaa/backups/timeline_1.json", "sha1p_aaa/info.json"]
    names = zipfile.ZipFile(io.BytesIO(gsync._make_bundle())).namelist()
    assert "sha1p_aaa/info.json" in names and "google_token.json" not in names


def test_hash_tracks_nested_changes(gs):
    put(gs, "sha1p_aaa/info.json", {"work": 1})
    h1 = gsync._bundle_hash()
    put(gs, "sha1p_aaa/info.json", {"work": 2})
    assert gsync._bundle_hash() != h1
    assert gsync.local_changed()


def test_apply_bundle_restores_nested_and_rejects_unsafe(gs):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("sha1p_bbb/info.json", '{"restored": true}')
        z.writestr("encoded_library.json", '{"lib": 1}')
        z.writestr("../escape.json", "{}")
        z.writestr("window_state.json", '{"local": 9}')
        z.writestr("vendor/x.json", "{}")
        z.writestr("sha1p_bbb/pic.jpg", "x")
    gsync._apply_bundle(buf.getvalue())
    with open(os.path.join(gs, "sha1p_bbb", "info.json"), encoding="utf-8") as f:
        assert json.load(f) == {"restored": True}
    assert os.path.isfile(os.path.join(gs, "encoded_library.json"))
    assert not os.path.exists(os.path.join(os.path.dirname(gs), "escape.json"))
    assert not os.path.exists(os.path.join(gs, "window_state.json"))
    assert not os.path.exists(os.path.join(gs, "vendor"))
    assert not os.path.exists(os.path.join(gs, "sha1p_bbb", "pic.jpg"))
    assert not os.path.exists(os.path.join(gs, "sha1p_bbb", "info.json.tmp"))
