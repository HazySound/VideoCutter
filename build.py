"""Build a single-file Windows exe with PyInstaller.

Run: venv\\Scripts\\python build.py
Output: dist\\VideoCutter.exe

Notes:
- vendor/vlc/ is NOT bundled — auto-downloaded by the exe on first run.
- assets/fonts/Pretendard-*.ttf and assets/icons/icon.ico are bundled (read-only).
- imageio_ffmpeg's ffmpeg binary is bundled via --collect-all.
- Output: dist/VideoCutter.exe (--onefile --noconsole).
"""
import os
import subprocess
import sys


def main() -> int:
    here = os.path.dirname(os.path.abspath(__file__))
    sep = os.pathsep
    icon = os.path.join("assets", "icons", "icon.ico")
    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--noconsole",
        "--name", "VideoCutter",
        "--icon", icon,
        "--add-data", f"assets/fonts/Pretendard-Bold.ttf{sep}assets/fonts",
        "--add-data", f"assets/fonts/Pretendard-Regular.ttf{sep}assets/fonts",
        "--add-data", f"assets/icons/icon.ico{sep}assets/icons",
        "--collect-data", "customtkinter",
        "--collect-all", "imageio_ffmpeg",
        "main.py",
    ]
    print("$", " ".join(cmd))
    return subprocess.call(cmd, cwd=here)


if __name__ == "__main__":
    sys.exit(main())
