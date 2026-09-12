"""Timeline export — trim + concat (+ later: subtitle burn) in one ffmpeg pass.

Editing is non-destructive; this is the only place pixels are touched. The
default path re-encodes (frame-accurate, clean joins) using a hardware encoder
when available (NVENC on the target machine's RTX 40 laptop), falling back to
libx264. A lossless stream-copy path is offered as an advanced option.
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import dataclass
from typing import Callable, List, Optional, Tuple

from imageio_ffmpeg import get_ffmpeg_exe

from core.edit_project import Timeline

_FFMPEG = get_ffmpeg_exe()

# Preference order: NVIDIA, Intel, AMD, then CPU. Each entry is
# (encoder_name, quality_args). Probed once at runtime; first that works wins.
_VIDEO_ENCODERS = [
    ("h264_nvenc", ["-preset", "p5", "-rc", "vbr", "-cq", "19", "-b:v", "0"]),
    ("h264_qsv",   ["-global_quality", "20"]),
    ("h264_amf",   ["-quality", "quality", "-rc", "cqp", "-qp_i", "20", "-qp_p", "20"]),
    ("libx264",    ["-preset", "veryfast", "-crf", "18"]),
]

_cached_encoder: Optional[tuple] = None


def _parse_ts(ts: str) -> Optional[float]:
    """ffmpeg -progress 'out_time=HH:MM:SS.uuuuuu' -> milliseconds."""
    try:
        h, m, s = ts.split(":")
        return (int(h) * 3600 + int(m) * 60 + float(s)) * 1000.0
    except (ValueError, AttributeError):
        return None


def _no_window_flag() -> int:
    if sys.platform.startswith("win"):
        return getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    return 0


def _run(cmd: List[str], cwd: Optional[str] = None) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, cwd=cwd,
                          creationflags=_no_window_flag())


def detect_video_encoder() -> tuple:
    """Return (encoder_name, quality_args) for the best working encoder.

    Verifies each candidate with a tiny real encode (a 1-frame synthetic clip
    to the null muxer), so we only pick an encoder the machine can actually run.
    """
    global _cached_encoder
    if _cached_encoder is not None:
        return _cached_encoder
    for name, qargs in _VIDEO_ENCODERS:
        cmd = [
            _FFMPEG, "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "color=c=black:s=128x128:d=0.1",
            "-c:v", name, *qargs, "-f", "null", "-",
        ]
        try:
            if _run(cmd).returncode == 0:
                _cached_encoder = (name, qargs)
                return _cached_encoder
        except Exception:
            pass
    _cached_encoder = ("libx264", ["-preset", "veryfast", "-crf", "18"])
    return _cached_encoder


def video_dimensions(path: str) -> Tuple[int, int]:
    """(width, height) parsed from ffmpeg's input report. Fallback for when VLC
    fails to report the resolution (returns (0, 0) if not found)."""
    w, h, _, _ = video_meta_ffmpeg(path)
    return w, h


def video_meta_ffmpeg(path: str) -> Tuple[int, int, float, int]:
    """(width, height, fps, duration_ms) from ffmpeg's input report. Used instead
    of VLC's tracks_get(), which crashes (0xC0000005) on some files — notably our
    own NVENC-encoded exports. Returns zeros for anything not found."""
    cmd = [_FFMPEG, "-hide_banner", "-i", path]
    try:
        out = _run(cmd).stderr.decode(errors="ignore")
    except Exception:
        return 0, 0, 0.0, 0
    w = h = 0
    fps = 0.0
    dur = 0
    m = re.search(r"Video:.*?[, ](\d{2,5})x(\d{2,5})", out)
    if m:
        w, h = int(m.group(1)), int(m.group(2))
    mf = re.search(r"(\d+(?:\.\d+)?)\s*fps", out)
    if mf:
        try:
            fps = float(mf.group(1))
        except ValueError:
            pass
    md = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", out)
    if md:
        hh, mm, ss = md.groups()
        dur = int((int(hh) * 3600 + int(mm) * 60 + float(ss)) * 1000)
    return w, h, fps, dur


def source_has_audio(path: str) -> bool:
    """Detect an audio stream by parsing ffmpeg's input report (no ffprobe)."""
    cmd = [_FFMPEG, "-hide_banner", "-i", path]
    try:
        out = _run(cmd).stderr.decode(errors="ignore")
    except Exception:
        return False
    return bool(re.search(r"Stream #\d+:\d+.*: Audio:", out))


def _quote_filter_path(p: str) -> str:
    """Quote a path for a filtergraph option value: forward slashes + single
    quotes so spaces, colons and non-ASCII characters don't break parsing."""
    p = p.replace("\\", "/").replace("'", r"\'")
    return f"'{p}'"


def build_filter_complex(timeline: Timeline, include_audio: bool,
                         ass_path: Optional[str] = None,
                         fonts_dir: Optional[str] = None,
                         volume: float = 1.0) -> str:
    """trim each clip to source range, reset PTS, concat in order, then
    optionally burn an .ass subtitle file and amplify the audio."""
    parts: List[str] = []
    labels: List[str] = []
    for i, c in enumerate(timeline.clips):
        s = c.src_in_ms / 1000.0
        e = c.src_out_ms / 1000.0
        parts.append(
            f"[0:v]trim=start={s:.3f}:end={e:.3f},setpts=PTS-STARTPTS[v{i}]"
        )
        if include_audio:
            parts.append(
                f"[0:a]atrim=start={s:.3f}:end={e:.3f},asetpts=PTS-STARTPTS[a{i}]"
            )
        labels.append(f"[v{i}]")
        if include_audio:
            labels.append(f"[a{i}]")
    n = len(timeline.clips)
    boost = include_audio and abs(volume - 1.0) > 1e-3
    vout = "[vc]" if ass_path else "[v]"
    aout = "[araw]" if boost else "[a]"
    concat = "".join(labels) + f"concat=n={n}:v=1:a={1 if include_audio else 0}"
    concat += (vout + aout) if include_audio else vout
    chains = parts + [concat]
    if ass_path:
        ass = f"[vc]ass={_quote_filter_path(ass_path)}"
        if fonts_dir:
            ass += f":fontsdir={_quote_filter_path(fonts_dir)}"
        ass += "[v]"
        chains.append(ass)
    if boost:
        chains.append(f"[araw]volume={volume:.3f}[a]")
    return ";".join(chains)


@dataclass
class ExportRequest:
    timeline: Timeline
    source_path: str
    output_path: str
    lossless: bool = False  # advanced: stream-copy concat (keyframe-snapped)
    ass_path: Optional[str] = None   # burn these subtitles onto the result
    fonts_dir: Optional[str] = None  # where libass looks for the subtitle font
    volume: float = 1.0              # audio amplification multiplier (1.0 = none)


class Exporter:
    def __init__(self):
        self._thread: Optional[threading.Thread] = None
        self._proc: Optional[subprocess.Popen] = None
        self._cancel = False

    def is_busy(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def cancel(self) -> None:
        """Stop the running ffmpeg (and mark the job cancelled)."""
        self._cancel = True
        p = self._proc
        if p is not None:
            try:
                p.kill()
            except Exception:
                pass

    def build_command(self, req: ExportRequest,
                      ass_arg: Optional[str] = None,
                      fonts_arg: Optional[str] = None) -> List[str]:
        include_audio = source_has_audio(req.source_path)
        enc, qargs = detect_video_encoder()
        fc = build_filter_complex(req.timeline, include_audio, ass_arg, fonts_arg, req.volume)
        cmd = [
            _FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
            "-i", req.source_path,
            "-filter_complex", fc,
            "-map", "[v]",
        ]
        if include_audio:
            cmd += ["-map", "[a]", "-c:a", "aac", "-b:a", "256k"]
        cmd += ["-c:v", enc, *qargs, "-pix_fmt", "yuv420p"]
        cmd += ["-nostats", "-progress", "pipe:1", req.output_path]
        return cmd

    def export(
        self,
        req: ExportRequest,
        on_done: Callable[[bool, str], None],
        on_progress: Optional[Callable[[float, float, float], None]] = None,
    ) -> None:
        if self.is_busy():
            raise RuntimeError("Exporter is already running")
        if req.timeline is None or req.timeline.is_empty():
            raise ValueError("timeline is empty — nothing to export")
        self._cancel = False
        self._thread = threading.Thread(
            target=self._run_export, args=(req, on_done, on_progress), daemon=True
        )
        self._thread.start()

    def _prepare_burn(self, req: ExportRequest) -> Tuple[Optional[str], Optional[str], Optional[str]]:
        """Copy the .ass + fonts into a space-free temp dir and return
        (workdir, relative_ass_name, relative_fonts_dir). ffmpeg runs with
        cwd=workdir using these relative names so the filtergraph never has to
        parse a path with spaces/colons/non-ASCII (which it can't reliably)."""
        if not req.ass_path or not os.path.isfile(req.ass_path):
            return None, None, None
        workdir = tempfile.mkdtemp(prefix="vc_burn_")
        shutil.copy(req.ass_path, os.path.join(workdir, "subs.ass"))
        fonts_arg = None
        if req.fonts_dir and os.path.isdir(req.fonts_dir):
            fdst = os.path.join(workdir, "fonts")
            os.makedirs(fdst, exist_ok=True)
            for fn in os.listdir(req.fonts_dir):
                if fn.lower().endswith((".ttf", ".otf", ".ttc")):
                    shutil.copy(os.path.join(req.fonts_dir, fn), fdst)
            fonts_arg = "fonts"
        return workdir, "subs.ass", fonts_arg

    def _run_export(self, req: ExportRequest, on_done, on_progress=None) -> None:
        workdir = None
        try:
            os.makedirs(os.path.dirname(req.output_path) or ".", exist_ok=True)
            workdir, ass_arg, fonts_arg = self._prepare_burn(req)
            cmd = self.build_command(req, ass_arg, fonts_arg)
            total_ms = max(1.0, float(req.timeline.total_duration_ms()))

            proc = subprocess.Popen(
                cmd, cwd=workdir, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                creationflags=_no_window_flag(),
            )
            self._proc = proc
            # stderr (errors) is drained on a side thread so its pipe never fills
            # and deadlocks while we read progress from stdout.
            err_chunks: List[bytes] = []
            err_t = threading.Thread(
                target=lambda: err_chunks.extend(iter(proc.stderr.readline, b"")),
                daemon=True,
            )
            err_t.start()

            start = time.monotonic()
            last = 0.0
            for raw in proc.stdout:
                line = raw.decode(errors="ignore").strip()
                if not line.startswith("out_time="):
                    continue
                done_ms = _parse_ts(line.split("=", 1)[1])
                if done_ms is None:
                    continue
                frac = max(0.0, min(1.0, done_ms / total_ms))
                now = time.monotonic()
                if on_progress and (frac >= 1.0 or now - last >= 0.2):
                    last = now
                    elapsed = now - start
                    eta = elapsed * (1.0 - frac) / frac if frac > 1e-6 else 0.0
                    on_progress(frac, elapsed, eta)
            proc.wait()
            err_t.join(timeout=1.0)

            if self._cancel:
                on_done(False, "취소됨")
            elif proc.returncode == 0 and os.path.isfile(req.output_path):
                if on_progress:
                    on_progress(1.0, time.monotonic() - start, 0.0)
                on_done(True, "")
            else:
                err = b"".join(err_chunks).decode(errors="ignore")[:500] or "ffmpeg failed"
                on_done(False, err)
        except Exception as e:
            on_done(False, "취소됨" if self._cancel else str(e))
        finally:
            self._proc = None
            if workdir:
                shutil.rmtree(workdir, ignore_errors=True)
