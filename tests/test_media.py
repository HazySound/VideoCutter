import http.client
import os
from urllib.parse import urlparse

from backend.media_server import MediaServer, parse_range
from core.media_probe import MediaInfo, parse_ffmpeg_report, playback_plan


def test_parse_range():
    assert parse_range(None, 100) is None
    assert parse_range("bytes=0-", 100) == (0, 99)
    assert parse_range("bytes=10-19", 100) == (10, 19)
    assert parse_range("bytes=90-500", 100) == (90, 99)
    assert parse_range("bytes=-10", 100) == (90, 99)
    assert parse_range("bytes=100-", 100) == (-1, -1)
    assert parse_range("garbage", 100) is None


def test_server_serves_ranges_by_token(tmp_path):
    p = tmp_path / "clip.mp4"
    p.write_bytes(bytes(range(256)) * 4)  # 1024 bytes
    srv = MediaServer().start()
    try:
        url = srv.register(str(p))
        assert srv.register(str(p)) == url
        u = urlparse(url)
        assert u.path.endswith(".mp4") and str(p) not in url
        conn = http.client.HTTPConnection(u.hostname, u.port, timeout=5)
        conn.request("GET", u.path, headers={"Range": "bytes=256-511"})
        r = conn.getresponse()
        body = r.read()
        assert r.status == 206 and len(body) == 256 and body[0] == 0 and body[-1] == 255
        assert r.getheader("Content-Range") == "bytes 256-511/1024"
        assert r.getheader("Content-Type") == "video/mp4"
        conn.request("GET", u.path)
        r = conn.getresponse()
        assert r.status == 200 and len(r.read()) == 1024
        conn.request("GET", "/media/nope.mp4")
        r = conn.getresponse()
        r.read()
        assert r.status == 404
        conn.request("GET", u.path, headers={"Range": "bytes=5000-"})
        r = conn.getresponse()
        r.read()
        assert r.status == 416
    finally:
        srv.stop()


H264_MP4 = """Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'a.mp4':
  Duration: 00:01:02.50, start: 0.000000, bitrate: 1200 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1920x1080 [SAR 1:1 DAR 16:9], 1000 kb/s, 29.97 fps, 29.97 tbr, 30k tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s (default)"""

MPEG4_AVI = """Input #0, avi, from 'b.avi':
  Duration: 00:00:03.00, start: 0.000000, bitrate: 500 kb/s
  Stream #0:0: Video: mpeg4 (Simple Profile) (FMP4 / 0x34504D46), yuv420p, 640x360 [SAR 1:1 DAR 16:9], 30 fps, 30 tbr, 30 tbn
  Stream #0:1: Audio: mp3 (U[0][0][0] / 0x0055), 44100 Hz, stereo, fltp, 128 kb/s"""


def test_parse_report_and_plan():
    a = parse_ffmpeg_report("mp4", H264_MP4)
    assert (a.vcodec, a.pix_fmt, a.acodec) == ("h264", "yuv420p", "aac")
    assert (a.width, a.height, a.duration_ms) == (1920, 1080, 62500) and abs(a.fps - 29.97) < 1e-6
    assert playback_plan(a) == "native"
    b = parse_ffmpeg_report("avi", MPEG4_AVI)
    assert (b.vcodec, b.acodec) == ("mpeg4", "mp3")
    assert playback_plan(b) == "proxy"
    assert playback_plan(MediaInfo("avi", "h264", "yuv420p", "mp3")) == "remux"
    assert playback_plan(MediaInfo("mp4", "hevc", "yuv420p10le", "aac")) == "native"
    assert playback_plan(MediaInfo("mp4", "hevc", "yuv444p", "aac")) == "proxy"
    assert playback_plan(MediaInfo("mp4", "h264", "yuv420p", None)) == "native"
    assert playback_plan(MediaInfo("mov", "h264", "yuv420p", "pcm_s16le")) == "native"
