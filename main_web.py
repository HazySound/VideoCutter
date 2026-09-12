"""VideoCutter — web UI (pywebview) entry point.

Dev:  set VC_DEV=1 and run `npm run dev` in web/, then `python main_web.py`
      (loads the Vite dev server with hot reload).
Prod: `npm run build` in web/ once; this loads web/dist/index.html.
"""
import os
import sys

import webview

from backend.api import Api
from backend.media_server import MediaServer
from config import BASE_DIR, ensure_runtime_dirs

DEV_URL = "http://localhost:5173"
DIST_INDEX = os.path.join(BASE_DIR, "web", "dist", "index.html")


def main() -> int:
    ensure_runtime_dirs()
    dev = os.environ.get("VC_DEV") == "1"
    media = MediaServer().start()
    api = Api(media)
    target = DEV_URL if dev else DIST_INDEX
    if not dev and not os.path.isfile(DIST_INDEX):
        print("web/dist 가 없습니다. web/ 에서 `npm run build` 를 먼저 실행하세요.", file=sys.stderr)
        return 1
    window = webview.create_window(
        "VideoCutter", target, js_api=api, width=1480, height=900, min_size=(1100, 640),
        background_color="#1B1916",
    )
    api._attach(window)
    window.events.closing += api.flush
    webview.start(gui="edgechromium", debug=dev, private_mode=False)
    media.stop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
