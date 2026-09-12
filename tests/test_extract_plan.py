import os
from types import SimpleNamespace

from core.edit_project import Timeline
from core.extract_plan import (REASON_DELETED, REASON_SPLIT, covers_whole_source,
                               mini_timeline_for, plan_extract)
from core.naming import sanitize_name, unique_path


def seg(title, s, e):
    return SimpleNamespace(title=title, start_ms=s, end_ms=e)


def test_covers_whole_source():
    tl = Timeline.whole(3000, 30.0)
    assert covers_whole_source(tl, 3000)
    assert covers_whole_source(tl, 3001)  # 1ms tolerance
    assert not covers_whole_source(tl, 3005)
    tl.split_at(1000)
    assert not covers_whole_source(tl, 3000)
    assert not covers_whole_source(None, 3000)


def test_plan_extract_and_mini_timeline():
    tl = Timeline.whole(3000, 30.0)
    tl.split_at(1000)
    tl.split_at(2000)
    tl.move(tl.clips[0].id, 2)      # 1000-2000, 2000-3000, 0-1000
    tl.delete(tl.clips[1].id)        # 1000-2000, 0-1000
    jobs, skipped = plan_extract(tl, [seg("a", 1200, 1800), seg("b", 2100, 2900),
                                      seg("c", 500, 1500)])
    assert [(j[0].title, j[1], j[2]) for j in jobs] == [("a", 200, 800)]
    assert skipped == [("b", REASON_DELETED), ("c", REASON_SPLIT)]
    mini = mini_timeline_for(tl, 500, 1500)
    assert [(c.src_in_ms, c.src_out_ms) for c in mini.clips] == [(1000, 1500), (500, 1000)]
    assert mini.fps == 30.0


def test_naming(tmp_path):
    assert sanitize_name('a<b>:c"?.') == "a_b__c__"
    assert sanitize_name("   ") == "untitled"
    p1 = unique_path(str(tmp_path), "x", ".mp4")
    assert os.path.basename(p1) == "x.mp4"
    open(p1, "w").close()
    assert os.path.basename(unique_path(str(tmp_path), "x", ".mp4")) == "x_2.mp4"
