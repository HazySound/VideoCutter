import os
import re
import sys
import shutil
import zipfile
import tempfile
from typing import Callable, Optional

import requests

from config import VENDOR_VLC_DIR, VLC_DOWNLOAD_INDEX


ProgressCallback = Callable[[int, int, str], None]


def is_vlc_installed() -> bool:
    return os.path.isfile(os.path.join(VENDOR_VLC_DIR, "libvlc.dll"))


def _find_latest_zip_url() -> str:
    resp = requests.get(VLC_DOWNLOAD_INDEX, timeout=30)
    resp.raise_for_status()
    matches = re.findall(r'href="(vlc-[\d.]+-win64\.zip)"', resp.text)
    if not matches:
        raise RuntimeError("VLC zip URL를 디렉토리 인덱스에서 찾지 못함")
    latest = sorted(matches)[-1]
    return VLC_DOWNLOAD_INDEX + latest


def _download(url: str, dest: str, progress_cb: Optional[ProgressCallback]) -> None:
    with requests.get(url, stream=True, timeout=60) as r:
        r.raise_for_status()
        total = int(r.headers.get("Content-Length", "0"))
        downloaded = 0
        with open(dest, "wb") as f:
            for chunk in r.iter_content(chunk_size=256 * 1024):
                if not chunk:
                    continue
                f.write(chunk)
                downloaded += len(chunk)
                if progress_cb:
                    progress_cb(downloaded, total, "다운로드 중")


def _extract_and_flatten(zip_path: str, dest_dir: str, progress_cb: Optional[ProgressCallback]) -> None:
    if progress_cb:
        progress_cb(0, 0, "압축 해제 중")
    with tempfile.TemporaryDirectory() as tmp:
        with zipfile.ZipFile(zip_path) as zf:
            zf.extractall(tmp)
        inner = None
        for name in os.listdir(tmp):
            full = os.path.join(tmp, name)
            if os.path.isdir(full) and name.startswith("vlc-"):
                inner = full
                break
        if inner is None:
            raise RuntimeError("압축 해제 후 vlc-* 폴더를 찾지 못함")
        os.makedirs(dest_dir, exist_ok=True)
        for name in os.listdir(inner):
            src = os.path.join(inner, name)
            dst = os.path.join(dest_dir, name)
            if os.path.exists(dst):
                continue
            shutil.move(src, dst)


def ensure_vlc_available(progress_cb: Optional[ProgressCallback] = None) -> bool:
    if is_vlc_installed():
        return True
    try:
        if progress_cb:
            progress_cb(0, 0, "다운로드 주소 확인 중")
        url = _find_latest_zip_url()
        os.makedirs(VENDOR_VLC_DIR, exist_ok=True)
        fd, tmp_zip = tempfile.mkstemp(suffix=".zip")
        os.close(fd)
        try:
            _download(url, tmp_zip, progress_cb)
            _extract_and_flatten(tmp_zip, VENDOR_VLC_DIR, progress_cb)
        finally:
            try:
                os.remove(tmp_zip)
            except OSError:
                pass
        if progress_cb:
            progress_cb(0, 0, "완료")
        return is_vlc_installed()
    except Exception as e:
        if progress_cb:
            progress_cb(0, 0, f"실패: {e}")
        return False


def configure_vlc_runtime() -> None:
    """`import vlc` 호출 전에 반드시 한 번 호출."""
    if not os.path.isdir(VENDOR_VLC_DIR):
        return
    if sys.platform.startswith("win") and hasattr(os, "add_dll_directory"):
        os.add_dll_directory(VENDOR_VLC_DIR)
    plugins = os.path.join(VENDOR_VLC_DIR, "plugins")
    if os.path.isdir(plugins):
        os.environ["VLC_PLUGIN_PATH"] = plugins
    os.environ["PATH"] = VENDOR_VLC_DIR + os.pathsep + os.environ.get("PATH", "")
