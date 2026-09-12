"""Real ffmpeg: two synthetic sources of different size/fps/audio, cut and
joined into one file. Slow-ish (a few seconds); skipped if ffmpeg is unusable."""
import os
import subprocess
import threading

import pytest

from core.edit_project import Source, Timeline
from core.exporter import Exporter, ExportRequest, _FFMPEG, source_has_audio, video_meta_ffmpeg


def _make(path, size, fps, seconds, audio):
    cmd = [_FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
           "-f", "lavfi", "-i", f"testsrc=size={size}:rate={fps}:duration={seconds}"]
    if audio:
        cmd += ["-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", "-c:a", "aac"]
    cmd += ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path]
    return subprocess.run(cmd, capture_output=True).returncode == 0


@pytest.mark.integration
def test_two_sources_export(tmp_path):
    a = str(tmp_path / "a.mp4")
    b = str(tmp_path / "b.mp4")
    if not (_make(a, "320x240", 25, 2, True) and _make(b, "640x360", 30, 2, False)):
        pytest.skip("ffmpeg could not build fixtures")
    assert source_has_audio(a) and not source_has_audio(b)

    tl = Timeline.for_source(Source("a", a, "va", 2000, 25.0, 320, 240))
    tl.add_source(Source("b", b, "vb", 2000, 30.0, 640, 360))
    tl.split_at(1000)
    tl.delete(tl.clips[1].id)            # A[0-1000]
    tl.append_clip("b", 500, 1500)       # + B[500-1500]  => 2.0s total
    out = str(tmp_path / "out.mp4")

    done = threading.Event()
    result = {}

    def on_done(ok, err):
        result.update(ok=ok, err=err)
        done.set()

    Exporter().export(ExportRequest(tl, a, out), on_done)
    assert done.wait(120), "export timed out"
    assert result["ok"], result["err"]
    w, h, fps, dur = video_meta_ffmpeg(out)
    assert (w, h) == (320, 240)          # conformed to the primary's canvas
    assert abs(fps - 25.0) < 1.0        # avg rate; ffmpeg reports frames/duration
    assert abs(dur - 2000) <= 100
    assert source_has_audio(out)         # silence generated for B keeps audio
    assert os.path.getsize(out) > 0
