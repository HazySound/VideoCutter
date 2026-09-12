"""Phase-2 go/no-go: can a pywebview (WebView2) <video> play our formats via the
local Range server, and seek accurately?

Builds small synthetic files in a temp dir (mp4/h264, mkv/h264, mp4/hevc,
webm/vp9, avi/mpeg4, mov/prores-ish, 10-bit hevc), opens ONE webview window,
loads each through <video>, waits for metadata, seeks to 1.0s and reports.
Run:  venv\\Scripts\\python tools\\playback_spike.py
"""
import json
import os
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import webview  # noqa: E402

from backend.media_server import MediaServer  # noqa: E402
from core.exporter import detect_video_encoder  # noqa: E402
from core.media_probe import _FFMPEG, playback_plan, probe, proxy_cmd, remux_cmd  # noqa: E402

FIXTURES = [
    # name, extra ffmpeg args (video codec etc.), extension
    ("mp4_h264_aac", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"], "mp4"),
    ("mkv_h264_aac", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"], "mkv"),
    ("mp4_hevc_aac", ["-c:v", "libx265", "-pix_fmt", "yuv420p", "-tag:v", "hvc1", "-c:a", "aac"], "mp4"),
    ("mp4_hevc10", ["-c:v", "libx265", "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1", "-c:a", "aac"], "mp4"),
    ("webm_vp9_opus", ["-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p", "-c:a", "libopus"], "webm"),
    ("avi_mpeg4_mp3", ["-c:v", "mpeg4", "-pix_fmt", "yuv420p", "-c:a", "libmp3lame"], "avi"),
    ("avi_h264_mp3", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "libmp3lame"], "avi"),
    ("mov_h264_pcm", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le"], "mov"),
    ("mp4_h264_noaudio", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-an"], "mp4"),
]

PAGE = """<!doctype html><html><body style="margin:0;background:#111;color:#ddd;font:14px sans-serif">
<div id="s">idle</div>
<video id="v" style="width:480px;height:270px;background:#000" preload="auto" muted></video>
<script>
const v = document.getElementById('v');
window.__probe = {state:'idle'};
function reset(){ window.__probe = {state:'loading', w:0, h:0, dur:0, err:null, t:0}; }
v.addEventListener('loadedmetadata', () => { window.__probe.state='meta'; window.__probe.w=v.videoWidth; window.__probe.h=v.videoHeight; window.__probe.dur=v.duration; });
v.addEventListener('seeked', () => { window.__probe.state='seeked'; window.__probe.t=v.currentTime; });
v.addEventListener('error', () => { window.__probe.state='error'; window.__probe.err=(v.error&&v.error.code)+':'+(v.error&&v.error.message); });
window.load = (url) => { reset(); v.src = url; v.load(); document.getElementById('s').textContent = url; };
window.seek = (t) => { v.currentTime = t; };
</script></body></html>"""


def make_fixtures(d):
    out = []
    for name, args, ext in FIXTURES:
        path = os.path.join(d, f"{name}.{ext}")
        cmd = [_FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
               "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30:duration=3",
               "-f", "lavfi", "-i", "sine=frequency=440:duration=3", *args, path]
        ok = subprocess.run(cmd, capture_output=True).returncode == 0
        out.append((name, path if ok else None))
    return out


def poll(window, cond, timeout):
    t0 = time.time()
    while time.time() - t0 < timeout:
        raw = window.evaluate_js("JSON.stringify(window.__probe)")
        st = json.loads(raw) if raw else {}
        if cond(st):
            return st
        time.sleep(0.1)
    return st


def try_play(window, server, path):
    """Load `path` in the <video>; returns a verdict string starting YES/NO."""
    url = server.register(path)
    window.evaluate_js(f"window.load({json.dumps(url)})")
    st = poll(window, lambda s: s.get("state") in ("meta", "error"), 8)
    if st.get("state") != "meta":
        return f"NO  ({st.get('state')} {st.get('err')})"
    window.evaluate_js("window.seek(1.0)")
    st = poll(window, lambda s: s.get("state") in ("seeked", "error"), 8)
    seek = f"seek={st.get('t'):.3f}" if st.get("state") == "seeked" else f"seek-fail({st.get('state')})"
    return f"YES {st.get('w')}x{st.get('h')} dur={st.get('dur'):.2f} {seek}"


def prepare(path, plan):
    """Apply the plan: returns (playable_path, seconds) — original for native."""
    if plan == "native":
        return path, 0.0
    dst = os.path.splitext(path)[0] + f".{plan}.mp4"
    t0 = time.time()
    if plan == "remux":
        cmd = remux_cmd(path, dst)
    else:
        enc, qargs = detect_video_encoder()
        cmd = proxy_cmd(path, dst, enc, qargs)
    ok = subprocess.run(cmd, capture_output=True).returncode == 0
    return (dst if ok else None), time.time() - t0


def run(window, server, fixtures, results):
    time.sleep(0.5)
    for name, path in fixtures:
        if path is None:
            results.append((name, "fixture-failed", "", ""))
            continue
        info = probe(path)
        plan = playback_plan(info)
        codecs = f"{info.vcodec}/{info.pix_fmt}/{info.acodec}"
        direct = try_play(window, server, path)
        if plan == "native":
            results.append((name, plan, codecs, direct))
            continue
        playable, secs = prepare(path, plan)
        after = try_play(window, server, playable) if playable else "NO (prepare failed)"
        results.append((name, plan, codecs, f"direct:{direct[:3]} -> {plan} {secs:.1f}s: {after}"))
    window.destroy()


def main():
    d = tempfile.mkdtemp(prefix="vc_spike_")
    fixtures = make_fixtures(d)
    server = MediaServer().start()
    results = []
    window = webview.create_window("playback spike", html=PAGE, width=520, height=340)
    webview.start(run, (window, server, fixtures, results), gui="edgechromium")
    server.stop()
    print(f"\n{'fixture':<20} {'plan':<7} {'codecs':<28} browser")
    for name, plan, codecs, verdict in results:
        print(f"{name:<20} {plan:<7} {codecs:<28} {verdict}")


if __name__ == "__main__":
    main()
