"""What is this video, and can the embedded browser (WebView2 / Chromium)
play it directly? If not, how do we make a preview copy?

Decision ladder (cheapest first):
  native  — container + codecs Chromium handles: play the file as is
  remux   — codecs are fine but the container isn't (e.g. h264 in .avi/.ts):
            ffmpeg -c copy into .mp4, seconds, lossless
  proxy   — codec Chromium can't decode (mpeg4/wmv/prores/10-bit...): transcode
            a lightweight h264 preview (GPU); the export still uses the original
"""
import re
import subprocess
import sys
from dataclasses import dataclass
from typing import Optional

from imageio_ffmpeg import get_ffmpeg_exe

_FFMPEG = get_ffmpeg_exe()

NATIVE_CONTAINERS = {"mp4", "m4v", "mov", "webm", "mkv"}
NATIVE_VIDEO = {"h264", "vp8", "vp9", "av1", "hevc"}   # hevc: Edge/WebView2 hw decode (verified by spike)
MP4_VIDEO = {"h264", "hevc", "av1", "mpeg4"}           # what -c copy can put in mp4 (mpeg4 plays? no -> proxy)
NATIVE_AUDIO = {"aac", "mp3", "opus", "vorbis", "flac", "pcm_s16le", "pcm_s24le", "alac", None}
MP4_AUDIO = {"aac", "mp3", "alac", "opus", "flac", None}
# 10-bit hevc played natively in the 2026-09-12 spike (WebView2 152, RTX 40 hw
# decode). If a machine can't, the runtime <video> error fallback makes a proxy.
NATIVE_PIX = {"yuv420p", "yuvj420p", "yuv420p10le", None}


@dataclass
class MediaInfo:
    container: str          # by extension, lower, no dot
    vcodec: Optional[str]
    pix_fmt: Optional[str]
    acodec: Optional[str]
    width: int = 0
    height: int = 0
    fps: float = 0.0
    duration_ms: int = 0


def _no_window_flag() -> int:
    if sys.platform.startswith("win"):
        return getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    return 0


def parse_ffmpeg_report(container: str, report: str) -> MediaInfo:
    """Pull codec/pixel/size info out of `ffmpeg -i` stderr text."""
    info = MediaInfo(container=container.lower().lstrip("."), vcodec=None, pix_fmt=None, acodec=None)
    mv = re.search(r"Video:\s*([a-z0-9_]+)(?:\s*\([^)]*\))*(?:\s*\([^)]*\))?,\s*([a-z0-9_]+)", report)
    if mv:
        info.vcodec = mv.group(1)
        pix = mv.group(2)
        info.pix_fmt = pix.split("(")[0] if pix and pix[0].isalpha() else None
    ma = re.search(r"Audio:\s*([a-z0-9_]+)", report)
    if ma:
        info.acodec = ma.group(1)
    ms = re.search(r"Video:.*?[, ](\d{2,5})x(\d{2,5})", report)
    if ms:
        info.width, info.height = int(ms.group(1)), int(ms.group(2))
    mf = re.search(r"(\d+(?:\.\d+)?)\s*fps", report)
    if mf:
        try:
            info.fps = float(mf.group(1))
        except ValueError:
            pass
    md = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", report)
    if md:
        hh, mm, ss = md.groups()
        info.duration_ms = int((int(hh) * 3600 + int(mm) * 60 + float(ss)) * 1000)
    return info


def probe(path: str) -> MediaInfo:
    ext = path.rsplit(".", 1)[-1] if "." in path else ""
    try:
        out = subprocess.run([_FFMPEG, "-hide_banner", "-i", path], capture_output=True,
                             creationflags=_no_window_flag()).stderr.decode(errors="ignore")
    except Exception:
        out = ""
    return parse_ffmpeg_report(ext, out)


def playback_plan(info: MediaInfo) -> str:
    """'native' | 'remux' | 'proxy' — see module doc."""
    video_ok = info.vcodec in NATIVE_VIDEO and info.pix_fmt in NATIVE_PIX
    audio_ok = info.acodec in NATIVE_AUDIO
    if video_ok and audio_ok and info.container in NATIVE_CONTAINERS:
        return "native"
    if video_ok and info.vcodec in MP4_VIDEO and info.acodec in MP4_AUDIO:
        return "remux"
    return "proxy"


def remux_cmd(src: str, dst_mp4: str) -> list:
    """Lossless container change into a browser-friendly mp4 (fast start)."""
    return [_FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-i", src,
            "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy",
            "-movflags", "+faststart", dst_mp4]


def proxy_cmd(src: str, dst_mp4: str, encoder: str, qargs: list, max_height: int = 720) -> list:
    """Lightweight h264 preview: fit within max_height, keep aspect, aac audio."""
    return [_FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-i", src,
            "-map", "0:v:0", "-map", "0:a:0?",
            "-vf", f"scale=-2:'min({max_height},ih)'",
            "-c:v", encoder, *qargs, "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", dst_mp4]
