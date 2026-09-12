"""Multi-source timeline model + exporter planning (no ffmpeg needed)."""
from core.edit_project import Canvas, Source, Timeline
from core.exporter import InputSpec, build_filter_complex, plan_inputs
from core.extract_plan import covers_whole_source, mini_timeline_for
from core.subtitle import SubtitleTrack
from core.subtitle_axis import cue_display_range, cue_rows, source_at, track_to_timeline


def A():
    return Source("a", "C:/a.mp4", "sha1p:a", 3000, 30.0, 1920, 1080, has_audio=True)


def B():
    return Source("b", "C:/b.mp4", "sha1p:b", 5000, 25.0, 1280, 720, has_audio=False)


def project():
    """A whole (3s), then B[1000-2000], then A[500-1000] moved to the end."""
    tl = Timeline.for_source(A())
    tl.add_source(B())
    assert tl.append_clip("b", 1000, 2000) is not None
    return tl


def test_legacy_dict_gets_primary_pinned():
    legacy = {"fps": 30.0, "clips": [{"id": "x", "src_in_ms": 0, "src_out_ms": 3000}]}
    tl = Timeline.from_dict(legacy, 3000, 30.0)
    assert tl.sources == {} and tl.primary_id == ""
    assert tl.source_range_to_timeline(0, 100) == [(0, 100)]  # still works without sources
    tl.ensure_primary_source(A())
    assert tl.primary_id == "a" and tl.clips[0].source_id == "a"
    assert tl.source_of(tl.clips[0]).path == "C:/a.mp4"
    # a later load with the file moved refreshes the primary's path
    moved = Source("a", "D:/moved.mp4", "sha1p:a", 3000, 30.0, 1920, 1080)
    tl.ensure_primary_source(moved)
    assert tl.primary_source().path == "D:/moved.mp4" and len(tl.sources) == 1


def test_roundtrip_and_source_queries():
    tl = project()
    assert tl.total_duration_ms() == 4000
    assert tl.locate_source(3500) == ("b", 1500)
    assert tl.locate_source(10) == ("a", 10)
    # per-source range mapping: same source ms means different things
    assert tl.source_range_to_timeline(1000, 2000) == [(1000, 2000)]        # primary (A)
    assert tl.source_range_to_timeline(1000, 2000, "b") == [(3000, 4000)]
    assert tl.source_range_to_timeline(1000, 2000, "a") == [(1000, 2000)]
    again = Timeline.from_dict(tl.to_dict(), 0, 30.0)
    assert again.primary_id == "a" and set(again.sources) == {"a", "b"}
    assert [c.source_id for c in again.clips] == ["a", "b"]
    assert again.clips[1].src_in_frame == 25  # B's own fps (25) for frame numbers
    assert again.effective_canvas() == Canvas(1920, 1080, 30.0)
    tl.canvas = Canvas(1280, 720, 24.0)
    assert Timeline.from_dict(tl.to_dict(), 0, 30.0).canvas == Canvas(1280, 720, 24.0)


def test_split_keeps_source_and_insert_validation():
    tl = project()
    assert tl.split_at(3500)
    assert [c.source_id for c in tl.clips] == ["a", "b", "b"]
    assert tl.insert_clip(0, "zzz", 0, 100) is None
    assert tl.insert_clip(0, "b", 100, 100) is None
    assert tl.insert_clip(0, "b", 4000, 5000).source_id == "b"
    assert tl.clips[0].src_in_ms == 4000


def test_extract_plan_is_primary_only():
    tl = project()
    assert not covers_whole_source(tl, 3000)          # has a B clip too
    only_b = Timeline(30.0, [], [A(), B()])
    only_b.append_clip("b", 0, 5000)
    assert not covers_whole_source(only_b, 5000)      # single clip but not primary
    mini = mini_timeline_for(tl, 500, 2500)           # primary A only
    assert [(c.source_id, c.src_in_ms, c.src_out_ms) for c in mini.clips] == [("a", 500, 2500)]
    assert set(mini.sources) == {"a", "b"} and mini.primary_id == "a"
    mini_b = mini_timeline_for(tl, 0, 9999, "b")
    assert [(c.source_id, c.src_in_ms, c.src_out_ms) for c in mini_b.clips] == [("b", 1000, 2000)]


def test_subtitles_follow_their_source():
    tl = project()
    track = SubtitleTrack()
    on_a = track.add(1000, 1500, "A")                 # source_id None -> primary
    on_b = track.add(1000, 1500, "B")
    on_b.source_id = "b"
    assert cue_display_range(tl, on_a) == (1000, 1500)
    assert cue_display_range(tl, on_b) == (3000, 3500)
    rows = cue_rows(track, tl)
    assert [(r["text"], r["start_ms"]) for r in rows] == [("A", 1000), ("B", 3000)]
    burned = track_to_timeline(track, tl)
    assert [(c.text, c.start_ms, c.source_id) for c in burned.cues] == [("A", 1000, None), ("B", 3000, "b")]
    assert source_at(tl, 3200) == "b" and source_at(None, 0) is None
    assert SubtitleTrack.from_dict(track.to_dict()).cues[1].source_id == "b"


def test_plan_inputs_and_multi_filter():
    tl = project()
    probes = []
    inputs, idx = plan_inputs(tl, "fallback.mp4",
                              probe_audio=lambda p: probes.append(p) or True,
                              probe_meta=lambda p: probes.append(p) or (0, 0, 0.0, 0))
    assert probes == []  # everything known from Source metadata
    assert [i.path for i in inputs] == ["C:/a.mp4", "C:/b.mp4"] and idx == [0, 1]
    assert inputs[1].has_audio is False
    fc = build_filter_complex(tl, True, inputs=inputs, clip_inputs=idx, canvas=tl.effective_canvas())
    chains = fc.split(";")
    assert chains[0] == ("[0:v]trim=start=0.000:end=3.000,setpts=PTS-STARTPTS,"
                         "scale=1920:1080:force_original_aspect_ratio=decrease,"
                         "pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30[v0]")
    assert chains[1] == ("[0:a]atrim=start=0.000:end=3.000,asetpts=PTS-STARTPTS,"
                         "aformat=sample_rates=48000:channel_layouts=stereo[a0]")
    assert chains[2].startswith("[1:v]trim=start=1.000:end=2.000,setpts=PTS-STARTPTS,scale=1920")
    assert chains[3] == "anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:1.000[a1]"
    assert chains[4] == "[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]"


def test_plan_inputs_probes_unknowns_once():
    legacy = Timeline.whole(3000, 30.0)
    legacy.split_at(1000)
    calls = []
    inputs, idx = plan_inputs(legacy, "x.mp4",
                              probe_audio=lambda p: calls.append(("a", p)) or True,
                              probe_meta=lambda p: calls.append(("m", p)) or (640, 480, 24.0, 3000))
    assert inputs == [InputSpec("x.mp4", True, 640, 480, 24.0)] and idx == [0, 0]
    assert calls == [("a", "x.mp4"), ("m", "x.mp4")]
