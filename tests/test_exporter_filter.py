import pytest

from core.edit_project import Timeline
from core.exporter import Exporter, ExportRequest, build_filter_complex


def two_clips():
    tl = Timeline.whole(3000, 30.0)
    tl.split_at(1000)
    tl.split_at(2000)
    tl.delete(tl.clips[1].id)
    return tl


def test_filter_video_only():
    fc = build_filter_complex(Timeline.whole(2000, 30.0), include_audio=False)
    assert fc == "[0:v]trim=start=0.000:end=2.000,setpts=PTS-STARTPTS[v0];[v0]concat=n=1:v=1:a=0[v]"


def test_filter_audio_concat_two_clips():
    fc = build_filter_complex(two_clips(), include_audio=True)
    assert "[0:v]trim=start=0.000:end=1.000" in fc
    assert "[0:a]atrim=start=2.000:end=3.000" in fc
    assert fc.endswith("[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]")


def test_filter_ass_and_volume():
    fc = build_filter_complex(two_clips(), True, ass_path="C:\\t mp\\subs.ass",
                              fonts_dir="fonts", volume=2.0)
    assert "concat=n=2:v=1:a=1[vc][araw]" in fc
    assert "[vc]ass='C:/t mp/subs.ass':fontsdir='fonts'[v]" in fc
    assert fc.endswith("[araw]volume=2.000[a]")


def test_volume_ignored_without_audio():
    fc = build_filter_complex(two_clips(), False, volume=2.0)
    assert "volume" not in fc and fc.endswith("[v]")


def test_export_rejects_empty_timeline():
    ex = Exporter()
    with pytest.raises(ValueError):
        ex.export(ExportRequest(Timeline(30.0, []), "in.mp4", "out.mp4"), on_done=lambda ok, e: None)
    assert not ex.is_busy()
