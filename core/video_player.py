import time
from dataclasses import dataclass
from typing import Optional

import vlc


@dataclass
class VideoMeta:
    path: str
    duration_ms: int
    fps: float
    width: int
    height: int


class VideoPlayer:
    """Thin wrapper around vlc.MediaPlayer."""

    def __init__(self):
        self._instance = vlc.Instance(
            "--quiet", "--no-video-title-show",
            # Lighten decode so paused scrub-seeks render faster (the loop filter
            # is the most expensive H.264 decode step; skipping it barely affects
            # a still preview frame).
            "--avcodec-skiploopfilter=all",
            "--file-caching=300",
            # We render subtitles ourselves via the overlay. Stop VLC from auto-
            # loading a sidecar .srt/.ass next to the video (fuzzy name match),
            # which would paint a SECOND subtitle on top of a burned-in one.
            "--no-sub-autodetect-file",
            "--no-spu",
        )
        self._player: vlc.MediaPlayer = self._instance.media_player_new()
        self._meta: Optional[VideoMeta] = None

    def attach_to_hwnd(self, hwnd: int) -> None:
        self._player.set_hwnd(hwnd)

    def disable_native_input(self) -> None:
        """Let the embedding window receive mouse/keyboard events instead of
        VLC consuming them (needed to detect clicks on the video for deselect)."""
        try:
            self._player.video_set_mouse_input(False)
            self._player.video_set_key_input(False)
        except Exception:
            pass

    def load(self, path: str) -> VideoMeta:
        media = self._instance.media_new(path)
        media.parse_with_options(vlc.MediaParseFlag.local, 5000)
        deadline = time.time() + 5.0
        while time.time() < deadline:
            status = media.get_parsed_status()
            if status in (
                vlc.MediaParsedStatus.done,
                vlc.MediaParsedStatus.failed,
                vlc.MediaParsedStatus.timeout,
            ):
                break
            time.sleep(0.02)

        duration_ms = max(0, media.get_duration())
        # IMPORTANT: do NOT use VLC's media.tracks_get() — dereferencing the
        # track-info pointer crashes the process (0xC0000005) on some files,
        # notably our own NVENC-encoded exports. Read width/height/fps via ffmpeg.
        from core.exporter import video_meta_ffmpeg
        width, height, fps, _ = video_meta_ffmpeg(path)
        if fps <= 0:
            fps = 30.0

        self._player.set_media(media)
        self._meta = VideoMeta(path, duration_ms, fps, width, height)
        return self._meta

    def play(self) -> None:
        self._player.play()

    def pause(self) -> None:
        # vlc's pause() TOGGLES play/pause — calling it while already paused would
        # RESUME playback. Use set_pause(1) for an unconditional pause.
        try:
            self._player.set_pause(1)
        except Exception:
            self._player.pause()

    def toggle_play(self) -> None:
        if self.is_playing():
            self.pause()
        else:
            self.play()

    def stop(self) -> None:
        self._player.stop()

    def is_playing(self) -> bool:
        return bool(self._player.is_playing())

    def mute(self, on: bool) -> None:
        try:
            self._player.audio_set_mute(bool(on))
        except Exception:
            pass

    def snapshot(self, path: str, width: int = 0, height: int = 0) -> bool:
        """Save the currently displayed frame to `path` (PNG). 0 = native size."""
        try:
            return self._player.video_take_snapshot(0, path, int(width), int(height)) == 0
        except Exception:
            return False

    def get_time_ms(self) -> int:
        return max(0, self._player.get_time())

    def set_time_ms(self, ms: int) -> None:
        self._player.set_time(int(max(0, ms)))

    def get_duration_ms(self) -> int:
        return self._meta.duration_ms if self._meta else 0

    def get_fps(self) -> float:
        if self._meta and self._meta.fps > 0:
            return self._meta.fps
        fps = self._player.get_fps()
        return fps if fps > 0 else 30.0

    def time_to_frame(self, ms: int) -> int:
        return int(round(ms * self.get_fps() / 1000.0))

    def frame_to_time(self, frame: int) -> int:
        return int(round(frame * 1000.0 / self.get_fps()))

    def meta(self) -> Optional[VideoMeta]:
        return self._meta
