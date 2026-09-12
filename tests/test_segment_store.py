import json
import os

from core.segment_store import SegmentStore, VideoMetaDTO


def meta():
    return VideoMetaDTO("C:/v.mp4", 10, 60000, 30.0, 1920, 1080)


def test_add_sort_renumber_and_custom_title(data_dir):
    st = SegmentStore("sha1p:abc", meta())
    st.load()
    b = st.add(5000, 6000, 150, 180, "")
    a = st.add(1000, 2000, 30, 60, "")
    assert [s.title for s in st.all_segments()] == ["1", "2"]
    st.rename(b.id, "끝부분")
    st.add(3000, 4000, 90, 120, "")
    assert [s.title for s in st.all_segments()] == ["1", "2", "끝부분"]
    assert st.all_segments()[0].id == a.id
    st.record_cut(1000, 2000, "out.mp4")
    st.record_cut(1000, 2000, "out_2.mp4")
    assert st.get_cut_count(1000, 2000) == 2 and st.get_cut_count(0, 1) == 0


def test_save_load_roundtrip_and_unknown_keys(data_dir):
    st = SegmentStore("sha1p:abc", meta())
    st.load()
    st.add(1000, 2000, 30, 60, "t.jpg")
    st.timeline_data = {"fps": 30.0, "clips": []}
    st.undo_data = {"stack": [{"x": 1}], "idx": 0}
    st.save_now()
    path = st.json_path
    assert path.startswith(data_dir)
    # a newer version wrote fields this version doesn't know about
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    data["segments"][0]["source_id"] = "future"
    data["segments"].append({"start_ms": 7000, "end_ms": 8000})  # minimal
    data["cut_history"].append({"range_key": "1-2", "cut_count": 1, "extra": True})
    data["sources"] = {}
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f)
    st2 = SegmentStore("sha1p:abc", meta())
    st2.load()
    assert [(s.start_ms, s.end_ms, s.title) for s in st2.all_segments()] == \
        [(1000, 2000, "1"), (7000, 8000, "2")]
    assert st2.all_segments()[1].duration_ms == 1000
    assert st2.cut_history[0].output_files == []
    assert st2.undo_data == {"stack": [{"x": 1}], "idx": 0}
    assert not os.path.exists(path + ".tmp")


def test_save_requested_hook(data_dir):
    st = SegmentStore("sha1p:abc", meta())
    calls = []
    st.on_save_requested = lambda: calls.append(1)
    st.add(0, 1, 0, 0, "")
    assert calls == [1] and not os.path.exists(st.json_path)
