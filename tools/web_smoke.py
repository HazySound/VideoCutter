"""Drive the web UI headlessly: open a synthetic video, split/play/undo through
the page's own store, and save screenshots for a visual check.

Run:  venv\\Scripts\\python tools\\web_smoke.py [out_dir]
Needs web/dist (npm run build).
"""
import json
import os
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import webview  # noqa: E402
from PIL import ImageGrab  # noqa: E402

from backend.api import Api  # noqa: E402
from backend.media_server import MediaServer  # noqa: E402
from config import BASE_DIR, ensure_runtime_dirs  # noqa: E402
from core.media_probe import _FFMPEG  # noqa: E402

OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="vc_websmoke_")
DIST = os.path.join(BASE_DIR, "web", "dist", "index.html")


def _window_rect(title):
    """Screen rect of the top-level window by title (Win32; pywebview's own
    window.x/width properties deadlock the GUI thread when read from here)."""
    import ctypes
    from ctypes import wintypes
    u = ctypes.windll.user32
    hwnd = u.FindWindowW(None, title)
    if not hwnd:
        return None
    r = wintypes.RECT()
    u.GetWindowRect(hwnd, ctypes.byref(r))
    return (r.left, r.top, r.right, r.bottom)


TITLE = "VideoCutter (smoke)"


def shot(_window, name):
    time.sleep(0.4)
    box = _window_rect(TITLE)  # never touch window.* properties from this thread
    p = os.path.join(OUT, name)
    ImageGrab.grab(bbox=box).save(p)
    return p


def js(window, code):
    return window.evaluate_js(code)


def state(window):
    return json.loads(js(window, "JSON.stringify((s=>({loaded:s.project.loaded, clips:s.project.clips.length, "
                                 "dur:s.project.duration_ms, playhead:Math.round(s.playhead), playing:s.playing, "
                                 "sel:s.selectedClip, undo:s.project.can_undo, redo:s.project.can_redo, "
                                 "status:s.status}))(window.__vcStore.getState()))"))


def run(window, api, video, log):
    time.sleep(1.5)
    log.append(("empty", state(window), shot(window, "1_empty.png")))
    view = api.open_video(video)
    api._emit("project", view)
    time.sleep(2.0)
    log.append(("opened", state(window), shot(window, "2_opened.png")))
    js(window, "window.__vcStore.getState().seekTo(2500)")
    time.sleep(0.6)
    js(window, "window.__vcStore.getState().splitAtPlayhead()")
    time.sleep(0.8)
    js(window, "window.__vcStore.getState().seekTo(4000)")
    time.sleep(0.4)
    js(window, "window.__vcStore.getState().splitAtPlayhead()")
    time.sleep(0.8)
    js(window, "window.__vcStore.getState().selectClip(window.__vcStore.getState().project.clips[1].id)")
    time.sleep(0.4)
    log.append(("split x2 + select", state(window), shot(window, "3_split.png")))
    js(window, "window.__vcStore.getState().deleteSelected()")
    time.sleep(0.8)
    js(window, "window.__vcStore.getState().seekTo(0)")
    time.sleep(0.3)
    js(window, "window.__vcStore.getState().setPlaying(true)")
    time.sleep(1.5)
    log.append(("playing after delete", state(window), shot(window, "4_playing.png")))
    time.sleep(3.0)
    log.append(("played to end?", state(window), None))
    js(window, "window.__vcStore.getState().undo()")
    time.sleep(0.8)
    log.append(("undo", state(window), None))
    window.destroy()


def main():
    if not os.path.isfile(DIST):
        print("web/dist 없음 — web/ 에서 npm run build 먼저", file=sys.stderr)
        return 1
    ensure_runtime_dirs()
    os.makedirs(OUT, exist_ok=True)
    video = os.path.join(OUT, "fixture.mp4")
    subprocess.run([_FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=30:duration=6",
                    "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", video],
                   check=True, capture_output=True)
    media = MediaServer().start()
    api = Api(media)
    window = webview.create_window(TITLE, DIST, js_api=api, width=1480, height=900,
                                   background_color="#1B1916")
    api._attach(window)
    log = []
    webview.start(run, (window, api, video, log), gui="edgechromium")
    media.stop()
    api.flush()
    for step, st, path in log:
        print(f"{step:<22} {json.dumps(st, ensure_ascii=False)}  {path or ''}")
    print("OUT:", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
