"""What the page can call: `window.pywebview.api.<method>(...)`.

Every method returns JSON-able data. Mutations return the fresh project view
so the UI just replaces its state. Long jobs (export) report through events
pushed with `emit()` (Python -> JS), the web-side twin of the old after(0).
"""
import json
import os
import threading
from typing import Optional

import webview

from backend.media_server import MediaServer
from backend.session import ProjectSession
from core.media_probe import playback_plan, probe, proxy_cmd, remux_cmd
from config import DATA_DIR

PROXY_DIR = os.path.join(DATA_DIR, "proxy")


class Api:
    """pywebview exposes every PUBLIC attribute/method of this object to JS and
    walks nested objects recursively — so everything that is not an API call
    (the window, the server, the session) MUST be underscore-private, or the
    walk descends into the WinForms window and floods the log with errors."""

    def __init__(self, media: MediaServer):
        self._media = media
        self._session = ProjectSession()
        self._window: Optional[webview.Window] = None
        self._proxies = {}  # source path -> playable path

    def _attach(self, window: webview.Window) -> None:
        self._window = window

    # --- events to the page ---

    def _emit(self, name: str, payload=None) -> None:
        if self._window is None:
            return
        js = f"window.vc && window.vc.emit({json.dumps(name)}, {json.dumps(payload, ensure_ascii=False)})"
        try:
            self._window.evaluate_js(js)
        except Exception:
            pass

    # --- project ---

    def get_project(self) -> dict:
        return self._session.to_view()

    def pick_video(self) -> Optional[dict]:
        """Open-file dialog, then load. None if cancelled."""
        if self._window is None:
            return None
        res = self._window.create_file_dialog(
            webview.OPEN_DIALOG, allow_multiple=False,
            file_types=("영상 파일 (*.mp4;*.mkv;*.mov;*.avi;*.webm;*.m4v;*.ts;*.wmv)", "모든 파일 (*.*)"))
        if not res:
            return None
        path = res[0] if isinstance(res, (list, tuple)) else res
        return self.open_video(path)

    def open_video(self, path: str) -> dict:
        try:
            self._session.open_video(path)
        except Exception as e:
            return {"loaded": False, "error": str(e)}
        return self._session.to_view()

    def media_url(self, source_id: str) -> dict:
        """Playable URL for a source: the file itself if the browser can play
        it, else a remuxed/transcoded preview copy (made once, cached)."""
        tl = self._session.timeline
        src = tl.sources.get(source_id) if tl else None
        if src is None:
            return {"error": "unknown source"}
        playable, plan = self._playable_path(src.path)
        if playable is None:
            return {"error": "이 영상은 미리보기용으로 변환할 수 없습니다.", "plan": plan}
        return {"url": self._media.register(playable), "plan": plan}

    def _playable_path(self, path: str):
        if path in self._proxies:
            return self._proxies[path], "cached"
        info = probe(path)
        plan = playback_plan(info)
        if plan == "native":
            self._proxies[path] = path
            return path, plan
        import subprocess
        from core.exporter import detect_video_encoder
        from core.video_id import compute_video_id
        os.makedirs(PROXY_DIR, exist_ok=True)
        dst = os.path.join(PROXY_DIR, compute_video_id(path).replace(":", "_") + f".{plan}.mp4")
        if not os.path.isfile(dst):
            if plan == "remux":
                cmd = remux_cmd(path, dst)
            else:
                enc, qargs = detect_video_encoder()
                cmd = proxy_cmd(path, dst, enc, qargs)
            self._emit("status", {"text": "미리보기용으로 변환하는 중…"})
            ok = subprocess.run(cmd, capture_output=True).returncode == 0
            self._emit("status", {"text": ""})
            if not ok:
                return None, plan
        self._proxies[path] = dst
        return dst, plan

    # --- timeline edits (each returns the new view) ---

    def split(self, timeline_ms: int) -> dict:
        self._session.split(timeline_ms)
        return self._session.to_view()

    def delete_clip(self, clip_id: str) -> dict:
        self._session.delete_clip(clip_id)
        return self._session.to_view()

    def move_clip(self, clip_id: str, new_index: int) -> dict:
        self._session.move_clip(clip_id, new_index)
        return self._session.to_view()

    def reset_timeline(self) -> dict:
        self._session.reset_timeline()
        return self._session.to_view()

    def undo(self) -> dict:
        self._session.undo_step()
        return self._session.to_view()

    def redo(self) -> dict:
        self._session.redo_step()
        return self._session.to_view()

    # --- app ---

    def flush(self) -> None:
        self._session.flush_save()
