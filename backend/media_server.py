"""Local HTTP server that streams registered files to the embedded browser.

HTML5 <video> needs HTTP with Range support to seek; file:// is blocked inside
the webview and gives no range semantics anyway. Files are exposed by opaque
token (never by path), bound to 127.0.0.1 on a random port.
"""
import mimetypes
import os
import re
import secrets
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Dict, Optional, Tuple

_RANGE = re.compile(r"bytes=(\d*)-(\d*)")
CHUNK = 1024 * 512


def parse_range(header: Optional[str], size: int) -> Optional[Tuple[int, int]]:
    """'bytes=a-b' -> inclusive (start, end) clamped to the file, None for a
    missing/invalid header, or (-1, -1) for an unsatisfiable one."""
    if not header:
        return None
    m = _RANGE.fullmatch(header.strip())
    if not m or size <= 0:
        return None
    a, b = m.group(1), m.group(2)
    if a == "" and b == "":
        return None
    if a == "":                      # suffix: last N bytes
        n = int(b)
        if n <= 0:
            return (-1, -1)
        return (max(0, size - n), size - 1)
    start = int(a)
    end = int(b) if b else size - 1
    if start >= size or start < 0:
        return (-1, -1)
    return (start, min(end, size - 1))


class MediaServer:
    def __init__(self, host: str = "127.0.0.1"):
        self._files: Dict[str, str] = {}
        self._lock = threading.Lock()
        server = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_a):  # quiet
                pass

            def do_HEAD(self):
                self._serve(head=True)

            def do_GET(self):
                self._serve(head=False)

            def _serve(self, head: bool):
                path = server.resolve(self.path)
                if path is None:
                    self.send_error(404)
                    return
                try:
                    size = os.path.getsize(path)
                except OSError:
                    self.send_error(404)
                    return
                ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
                rng = parse_range(self.headers.get("Range"), size)
                if rng == (-1, -1):
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if rng is None:
                    start, end, status = 0, size - 1, 200
                else:
                    start, end = rng
                    status = 206
                length = end - start + 1 if size > 0 else 0
                self.send_response(status)
                self.send_header("Content-Type", ctype)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Length", str(length))
                self.send_header("Cache-Control", "no-store")
                if status == 206:
                    self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                self.end_headers()
                if head or length == 0:
                    return
                try:
                    with open(path, "rb") as f:
                        f.seek(start)
                        left = length
                        while left > 0:
                            buf = f.read(min(CHUNK, left))
                            if not buf:
                                break
                            self.wfile.write(buf)
                            left -= len(buf)
                except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
                    pass  # the browser dropped the request (seek/close) — normal

        self._httpd = ThreadingHTTPServer((host, 0), Handler)
        self._httpd.daemon_threads = True
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)

    # --- lifecycle ---

    def start(self) -> "MediaServer":
        self._thread.start()
        return self

    def stop(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()

    @property
    def base_url(self) -> str:
        host, port = self._httpd.server_address[:2]
        return f"http://{host}:{port}"

    # --- registry ---

    def register(self, path: str) -> str:
        """Expose a local file; returns its URL. Registering the same path
        twice returns the same URL."""
        path = os.path.abspath(path)
        with self._lock:
            for tok, p in self._files.items():
                if p == path:
                    return f"{self.base_url}/media/{tok}"
            tok = secrets.token_urlsafe(12) + os.path.splitext(path)[1].lower()
            self._files[tok] = path
        return f"{self.base_url}/media/{tok}"

    def resolve(self, url_path: str) -> Optional[str]:
        if not url_path.startswith("/media/"):
            return None
        tok = url_path[len("/media/"):].split("?", 1)[0]
        with self._lock:
            return self._files.get(tok)
