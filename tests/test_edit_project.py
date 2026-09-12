from core.edit_project import Timeline


def tl_3_clips():
    """[0-1000][1000-2000][2000-3000] of a 3s source at 30fps."""
    tl = Timeline.whole(3000, 30.0)
    assert tl.split_at(1000) and tl.split_at(2000)
    return tl


def test_whole_and_from_dict_fallback():
    tl = Timeline.whole(5000, 25.0)
    assert len(tl.clips) == 1
    assert tl.total_duration_ms() == 5000
    assert tl.clips[0].src_out_frame == 125
    assert Timeline.from_dict(None, 5000, 25.0).total_duration_ms() == 5000
    assert Timeline.from_dict({"clips": []}, 5000, 25.0).total_duration_ms() == 5000


def test_split_boundary_is_noop():
    tl = Timeline.whole(3000, 30.0)
    assert tl.split_at(0) is False
    assert tl.split_at(3000) is False
    assert tl.split_at(1500) is True
    assert [c.duration_ms for c in tl.clips] == [1500, 1500]


def test_delete_ripples_and_locate():
    tl = tl_3_clips()
    mid = tl.clips[1].id
    assert tl.delete(mid)
    assert tl.total_duration_ms() == 2000
    # timeline 1500 is now inside the third source clip
    idx, src = tl.locate(1500)
    assert (idx, src) == (1, 2500)
    assert tl.locate(-5) == (0, 0)
    assert tl.locate(99999) == (1, 3000)


def test_move_reorders_and_source_mapping():
    tl = tl_3_clips()
    last = tl.clips[2].id
    assert tl.move(last, 0)
    assert [c.src_in_ms for c in tl.clips] == [2000, 0, 1000]
    assert tl.move(last, 0) is False  # already there
    # source 2500 now plays first
    assert tl.source_range_to_timeline(2500, 2600) == [(500, 600)]


def test_source_range_to_timeline_merges_contiguous_pieces():
    tl = tl_3_clips()
    assert tl.source_range_to_timeline(500, 2500) == [(500, 2500)]


def test_source_range_cut_away_and_scattered():
    tl = tl_3_clips()
    tl.delete(tl.clips[1].id)
    assert tl.source_range_to_timeline(1200, 1800) == []
    # spans a deleted middle: two pieces that are now adjacent get merged
    assert tl.source_range_to_timeline(500, 2500) == [(500, 1500)]
    spans = tl.source_range_spans(500, 2500)
    assert spans == [(500, 1500, 500, 2500)]


def test_source_range_spans_reordered_gives_parts():
    tl = tl_3_clips()
    tl.move(tl.clips[0].id, 2)  # order: 1000-2000, 2000-3000, 0-1000
    spans = tl.source_range_spans(500, 1500)
    assert spans == [(0, 500, 1000, 1500), (2500, 3000, 500, 1000)]


def test_trim_keeps_id_and_roundtrip():
    tl = tl_3_clips()
    cid = tl.clips[0].id
    assert tl.trim_clip(cid, src_in_ms=200)
    assert tl.clips[0].id == cid and tl.clips[0].src_in_ms == 200
    assert tl.trim_clip(cid, src_in_ms=1000) is False
    again = Timeline.from_dict(tl.to_dict(), 0, 30.0)
    assert [c.to_dict() for c in again.clips] == [c.to_dict() for c in tl.clips]
