# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_data_files
from PyInstaller.utils.hooks import collect_all

datas = [('assets/fonts/Pretendard-Bold.ttf', 'assets/fonts'), ('assets/fonts/Pretendard-Regular.ttf', 'assets/fonts'), ('assets/icons/icon.ico', 'assets/icons'), ('assets/icons/option.png', 'assets/icons'), ('assets/google_oauth.json', 'assets')]
binaries = []
hiddenimports = []
datas += collect_data_files('customtkinter')
tmp_ret = collect_all('imageio_ffmpeg')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]

# Google Drive backup libraries (namespace packages + bundled discovery docs).
for _pkg in ('googleapiclient', 'google_auth_oauthlib', 'google.auth',
             'google.oauth2', 'google.api_core', 'google_auth_httplib2',
             'googleapis_common_protos', 'uritemplate'):
    try:
        _t = collect_all(_pkg)
        datas += _t[0]; binaries += _t[1]; hiddenimports += _t[2]
    except Exception:
        pass


a = Analysis(
    ['main.py'],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='VideoCutter',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=['assets\\icons\\icon.ico'],
)
