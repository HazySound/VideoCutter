from core.edit_project import Timeline
from core.subtitle import SubtitleTrack
from core.subtitle_axis import (apply_cue_times, cue_display_range, cue_rows,
                                delete_cue_span, migrate_to_source_axis,
                                overlay_cues, src_to_tl, tl_to_src,
                                track_to_timeline)


def edited():
    """Source 3s split into 3 clips, middle deleted -> timeline is 2s."""
    tl = Timeline.whole(3000, 30.0)
    tl.split_at(1000)
    tl.split_at(2000)
    tl.delete(tl.clips[1].id)
    return tl


def test_axis_conversion():
    tl = edited()
    assert tl_to_src(tl, 1500) == 2500
    assert src_to_tl(tl, 2500) == 1500
    assert src_to_tl(tl, 1500) == 0  # cut away
    assert tl_to_src(None, 42) == 42 and src_to_tl(None, 42) == 42


def test_display_range_and_overlay_fanout():
    tl = edited()
    track = SubtitleTrack()
    c = track.add(500, 2500, "hi")
    gone = track.add(1200, 1800, "gone")
    assert cue_display_range(tl, c) == (500, 1500)
    assert cue_display_range(tl, gone) is None
    ov = overlay_cues(track, tl)
    assert [(o["id"], o["start"], o["end"]) for o in ov] == [(c.id, 500, 1500)]
    assert ov[0]["base"]["font_family"]


def test_cue_rows_parts_and_cut_away_last():
    tl = Timeline.whole(3000, 30.0)
    tl.split_at(1000)
    tl.split_at(2000)
    tl.move(tl.clips[0].id, 2)  # 1000-2000, 2000-3000, 0-1000
    track = SubtitleTrack()
    scattered = track.add(500, 1500, "s")
    tl2 = edited()
    rows = cue_rows(track, tl)
    assert [r["part"] for r in rows] == ["1/2", "2/2"]
    assert rows[0]["row_key"] == f"{scattered.id}#0"
    assert rows[0]["src_start"] == 1000 and rows[1]["src_start"] == 500
    track.add(1200, 1800, "gone")
    rows2 = cue_rows(track, tl2)
    assert rows2[-1]["seek_ms"] is None and rows2[-1]["row_key"].endswith("#x")


def test_track_to_timeline_and_migration():
    tl = edited()
    track = SubtitleTrack()
    track.add(500, 2500, "a")
    track.add(1200, 1800, "gone")
    out = track_to_timeline(track, tl)
    assert [(c.start_ms, c.end_ms) for c in out.cues] == [(500, 1500)]
    legacy = SubtitleTrack()
    legacy.add(1200, 1400, "tl-time")  # timeline 1200 == source 2200
    migrate_to_source_axis(legacy, tl)
    assert (legacy.cues[0].start_ms, legacy.cues[0].end_ms) == (2200, 2400)


def test_delete_cue_span_variants():
    track = SubtitleTrack()
    c = track.add(1000, 2000, "t")
    assert delete_cue_span(track, "nope") is None
    assert delete_cue_span(track, c.id, 3000, 4000) is None
    assert delete_cue_span(track, c.id, 1000, 1200) == "trimmed" and c.start_ms == 1200
    assert delete_cue_span(track, c.id, 1900, 2000) == "trimmed" and c.end_ms == 1900
    c.x, c.y, c.box_style = 0.3, 0.4, {"font_size": 20}
    assert delete_cue_span(track, c.id, 1400, 1500) == "split"
    assert len(track.cues) == 2
    left, right = track.sorted_cues()
    assert (left.start_ms, left.end_ms, right.start_ms, right.end_ms) == (1200, 1400, 1500, 1900)
    assert right.box_style == {"font_size": 20} and right.box_style is not c.box_style
    assert (right.x, right.y) == (0.3, 0.4)
    assert delete_cue_span(track, left.id) == "removed"
    assert delete_cue_span(track, right.id, 0, 99999) == "removed"
    assert track.is_empty()


def test_apply_cue_times_min_length():
    track = SubtitleTrack()
    c = track.add(1000, 2000, "t")
    apply_cue_times(c, None, 900)  # end moved before start -> end clamps to start+min
    assert (c.start_ms, c.end_ms) == (1000, 1100)
    apply_cue_times(c, 1500, None)  # start moved past end -> start clamps to end-min
    assert (c.start_ms, c.end_ms) == (1000, 1100)
    apply_cue_times(c, 1050, None)
    assert (c.start_ms, c.end_ms) == (1050, 1100)
    apply_cue_times(c, -5, 3000)
    assert (c.start_ms, c.end_ms) == (0, 3000)
