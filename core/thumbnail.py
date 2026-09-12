import os
import subprocess
import sys

from imageio_ffmpeg import get_ffmpeg_exe

from config import THUMBNAIL_WIDTH


_FFMPEG: str = get_ffmpeg_exe()


def _no_window_flag() -> int:
    if sys.platform.startswith("win"):
        return getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    return 0


def generate_thumbnail(video_path: str, time_ms: int, out_path: str,
                       width: int = THUMBNAIL_WIDTH) -> str:
    """Extract a single frame at time_ms to out_path (jpg)."""
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    seconds = max(0.0, time_ms / 1000.0)
    cmd = [
        _FFMPEG, "-y", "-loglevel", "error",
        "-ss", f"{seconds:.3f}",
        "-i", video_path,
        "-frames:v", "1",
        "-vf", f"scale={width}:-2",
        "-q:v", "3",
        out_path,
    ]
    res = subprocess.run(cmd, capture_output=True, creationflags=_no_window_flag())
    if res.returncode != 0:
        # Fallback for some containers where -ss before -i is unreliable
        cmd2 = [
            _FFMPEG, "-y", "-loglevel", "error",
            "-i", video_path,
            "-ss", f"{seconds:.3f}",
            "-frames:v", "1",
            "-vf", f"scale={width}:-2",
            "-q:v", "3",
            out_path,
        ]
        res = subprocess.run(cmd2, capture_output=True, creationflags=_no_window_flag())
    if res.returncode != 0 or not os.path.isfile(out_path):
        raise RuntimeError(f"ffmpeg thumbnail failed: {res.stderr.decode(errors='ignore')[:200]}")
    return out_path
