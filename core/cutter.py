import os
import subprocess
import sys
import threading
from dataclasses import dataclass
from typing import Callable, List, Optional

from imageio_ffmpeg import get_ffmpeg_exe


_FFMPEG = get_ffmpeg_exe()
_INVALID_FILENAME_CHARS = set('<>:"/\\|?*')


def _no_window_flag() -> int:
    if sys.platform.startswith("win"):
        return getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    return 0


def _sanitize_filename(name: str) -> str:
    safe = "".join(c if c not in _INVALID_FILENAME_CHARS else "_" for c in name).strip().rstrip(".")
    return safe or "untitled"


def _unique_output_path(output_dir: str, stem: str, ext: str) -> str:
    base = os.path.join(output_dir, f"{stem}{ext}")
    if not os.path.exists(base):
        return base
    n = 2
    while True:
        cand = os.path.join(output_dir, f"{stem}_{n}{ext}")
        if not os.path.exists(cand):
            return cand
        n += 1


@dataclass
class CutJob:
    video_path: str
    segment_id: str
    title: str
    start_ms: int
    end_ms: int
    reencode: bool = False  # True = frame-accurate cut (re-encode); False = fast -c copy


@dataclass
class CutResult:
    job: CutJob
    output_path: str
    success: bool
    error: str = ""


class Cutter:
    """Runs ffmpeg -c copy on jobs in a background thread."""

    def __init__(self):
        self._thread: Optional[threading.Thread] = None
        self._proc: Optional[subprocess.Popen] = None
        self._cancel = False

    def is_busy(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def cancel(self) -> None:
        """Stop the current cut and skip any remaining jobs."""
        self._cancel = True
        p = self._proc
        if p is not None:
            try:
                p.kill()
            except Exception:
                pass

    def submit(
        self,
        jobs: List[CutJob],
        output_dir: str,
        on_progress: Callable[[int, int], None],
        on_result: Callable[[CutResult], None],
        on_done: Callable[[List[CutResult]], None],
    ) -> None:
        if self.is_busy():
            raise RuntimeError("Cutter is already running")
        self._cancel = False
        self._thread = threading.Thread(
            target=self._run,
            args=(jobs, output_dir, on_progress, on_result, on_done),
            daemon=True,
        )
        self._thread.start()

    def _run(self, jobs, output_dir, on_progress, on_result, on_done) -> None:
        os.makedirs(output_dir, exist_ok=True)
        results: List[CutResult] = []
        total = len(jobs)
        on_progress(0, total)
        for i, job in enumerate(jobs):
            if self._cancel:
                break
            r = self._cut_one(job, output_dir)
            results.append(r)
            on_result(r)
            on_progress(i + 1, total)
        on_done(results)

    def _reencode_cmd(self, job: CutJob, out_path: str, duration_s: float) -> list:
        """Frame-accurate cut: re-encode the segment so it starts exactly at the
        requested time (not snapped to a keyframe). Reuses the same encoder the
        main export picks, so quality stays consistent."""
        from core.exporter import detect_video_encoder, source_has_audio
        enc, qargs = detect_video_encoder()
        cmd = [
            _FFMPEG, "-y", "-loglevel", "error",
            "-ss", f"{job.start_ms / 1000.0:.3f}",
            "-i", job.video_path,
            "-t", f"{duration_s:.3f}",
            "-map", "0:v:0", "-c:v", enc, *qargs, "-pix_fmt", "yuv420p",
        ]
        if source_has_audio(job.video_path):
            cmd += ["-map", "0:a:0", "-c:a", "aac", "-b:a", "256k"]
        cmd += [out_path]
        return cmd

    def _cut_one(self, job: CutJob, output_dir: str) -> CutResult:
        ext = ".mp4"  # all exports are mp4
        stem = _sanitize_filename(job.title)
        out_path = _unique_output_path(output_dir, stem, ext)
        duration_s = max(0.0, (job.end_ms - job.start_ms) / 1000.0)
        if job.reencode:
            cmd = self._reencode_cmd(job, out_path, duration_s)
        else:
            # Fast, lossless — but -c copy can only start on a keyframe, so the
            # cut point snaps back to the nearest preceding keyframe.
            cmd = [
                _FFMPEG, "-y", "-loglevel", "error",
                "-ss", f"{job.start_ms / 1000.0:.3f}",
                "-i", job.video_path,
                "-t", f"{duration_s:.3f}",
                "-map", "0",
                "-c", "copy",
                out_path,
            ]
        try:
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    creationflags=_no_window_flag())
            self._proc = proc
            _out, err = proc.communicate()
            self._proc = None
            if self._cancel:
                # Drop the partial output file so a half-written clip isn't left behind.
                try:
                    os.remove(out_path)
                except OSError:
                    pass
                return CutResult(job, out_path, False, "취소됨")
            if proc.returncode == 0 and os.path.isfile(out_path):
                return CutResult(job, out_path, True)
            return CutResult(
                job, out_path, False,
                err.decode(errors="ignore")[:400] or "ffmpeg failed",
            )
        except Exception as e:
            self._proc = None
            return CutResult(job, out_path, False, str(e))
