import sys
import os
import ctypes
from ctypes import wintypes


def get_base_dir() -> str:
    """Writable runtime root: where vendor/vlc/, data/, output/ live."""
    if getattr(sys, "frozen", False):
        return os.path.dirname(sys.executable)
    return os.path.dirname(os.path.abspath(__file__))


def get_resource_dir() -> str:
    """Read-only resource root: bundled fonts, icons."""
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return sys._MEIPASS
    return os.path.dirname(os.path.abspath(__file__))


BASE_DIR        = get_base_dir()
RESOURCE_DIR    = get_resource_dir()
DATA_DIR        = os.path.join(BASE_DIR, "data")
OUTPUT_DIR      = os.path.join(BASE_DIR, "output")
USER_FONTS_DIR  = os.path.join(BASE_DIR, "fonts")  # drop custom fonts here
VENDOR_VLC_DIR  = os.path.join(DATA_DIR, "vendor", "vlc")
WINDOW_STATE_PATH = os.path.join(DATA_DIR, "window_state.json")
FONT_BOLD_PATH    = os.path.join(RESOURCE_DIR, "assets", "fonts", "Pretendard-Bold.ttf")
FONT_REGULAR_PATH = os.path.join(RESOURCE_DIR, "assets", "fonts", "Pretendard-Regular.ttf")
ICON_ICO_PATH     = os.path.join(RESOURCE_DIR, "assets", "icons", "icon.ico")
APP_USER_MODEL_ID = "VideoCutter.App"

FONT_FAMILY = "Pretendard"

# Subtitle size: treat the number the user types like document points (Word/PPT
# feel) and convert to video pixels at 96 DPI. Without this, "36" meant 36 video
# pixels — tiny on a 1080p frame, unlike the big 36pt people expect.
SUBTITLE_PT_TO_PX = 96.0 / 72.0

FONT_SIZE_NORMAL = 15
FONT_SIZE_LARGE  = 17
FONT_SIZE_TITLE  = 19

SAVE_DEBOUNCE_MS = 200
THUMBNAIL_WIDTH  = 160

SEEK_STEP_OPTIONS_S = [1, 3, 5, 10, 30, 60]
DEFAULT_SEEK_STEP_S = 5

# --- Split layout ---
# Minimum pane widths (logical px; CTk applies DPI scaling on top).
# Tightened to the measured content thresholds + a small margin.
# MIN_VIDEO_W: limited by the playback-time readout (HH:MM:SS.mmm / HH:MM:SS.mmm).
# MIN_SEGMENT_W: limited by the abbreviated range label (thumb 128px).
MIN_VIDEO_W   = 560
MIN_SEGMENT_W = 530
SPLITTER_W    = 8
DEFAULT_SPLIT_FRACTION = 0.6  # video pane's share of the two panes

VLC_DOWNLOAD_INDEX = "https://download.videolan.org/pub/videolan/vlc/last/win64/"


def ensure_runtime_dirs() -> None:
    # Folders the user opens/drops files into — created on startup if missing.
    for d in (DATA_DIR, OUTPUT_DIR, USER_FONTS_DIR):
        os.makedirs(d, exist_ok=True)


def safe_video_id(video_id: str) -> str:
    return video_id.replace(":", "_")


def video_data_dir(video_id: str) -> str:
    return os.path.join(DATA_DIR, safe_video_id(video_id))


def video_json_path(video_id: str) -> str:
    return os.path.join(video_data_dir(video_id), "info.json")


def video_thumbnail_dir(video_id: str) -> str:
    return os.path.join(video_data_dir(video_id), "thumbnails")


def apply_window_icon(window) -> None:
    """Set the window icon, avoiding Tk's blurry downscale.

    Tk's wm iconbitmap loads the 256px frame and BILINEAR-downscales it to
    32/16 itself (low quality). Instead we LoadImage the exact 32px and 16px
    frames straight from the .ico and push them via WM_SETICON, so Windows
    shows the crisp pre-rendered frames. Falls back to iconbitmap elsewhere.
    """
    if not os.path.isfile(ICON_ICO_PATH):
        return
    try:
        window.iconbitmap(ICON_ICO_PATH)
    except Exception:
        pass
    if not sys.platform.startswith("win"):
        return

    def _set_native_icon():
        try:
            import ctypes
            from ctypes import wintypes

            user32 = ctypes.windll.user32
            user32.LoadImageW.restype = ctypes.c_void_p
            user32.LoadImageW.argtypes = [
                wintypes.HINSTANCE, wintypes.LPCWSTR, wintypes.UINT,
                ctypes.c_int, ctypes.c_int, wintypes.UINT,
            ]
            user32.SendMessageW.restype = ctypes.c_void_p
            user32.SendMessageW.argtypes = [
                wintypes.HWND, wintypes.UINT, wintypes.WPARAM, ctypes.c_void_p,
            ]

            IMAGE_ICON = 1
            LR_LOADFROMFILE = 0x00000010
            WM_SETICON = 0x0080
            ICON_SMALL = 0
            ICON_BIG = 1

            hwnd = int(window.wm_frame(), 16)

            def load(size: int):
                return user32.LoadImageW(
                    None, ICON_ICO_PATH, IMAGE_ICON, size, size, LR_LOADFROMFILE
                )

            h_big = load(32)
            h_small = load(16)
            if h_big:
                user32.SendMessageW(hwnd, WM_SETICON, ICON_BIG, h_big)
                window._app_hicon_big = h_big  # keep reference
            if h_small:
                user32.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, h_small)
                window._app_hicon_small = h_small
        except Exception:
            pass

    window.after_idle(_set_native_icon)


def load_fonts() -> None:
    """Register all bundled fonts (assets/fonts/) for the current process only,
    so custom fonts dropped in there both render and appear in the picker."""
    if not sys.platform.startswith("win"):
        return
    gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
    gdi32.AddFontResourceExW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.LPVOID]
    gdi32.AddFontResourceExW.restype = wintypes.INT
    FR_PRIVATE = 0x10
    paths = [FONT_REGULAR_PATH, FONT_BOLD_PATH]
    for fdir in (os.path.dirname(FONT_REGULAR_PATH), USER_FONTS_DIR):
        if os.path.isdir(fdir):
            for fn in os.listdir(fdir):
                if fn.lower().endswith((".ttf", ".otf", ".ttc")):
                    paths.append(os.path.join(fdir, fn))
    seen = set()
    for path in paths:
        key = os.path.abspath(path).lower()
        if key in seen or not os.path.isfile(path):
            continue
        seen.add(key)
        gdi32.AddFontResourceExW(path, FR_PRIVATE, None)
