"""Google Drive backup: OAuth (desktop flow) + appDataFolder I/O.

We only ever touch the app's private appDataFolder (a hidden per-user folder the
user never sees and other apps can't read), and only store small work-history
JSON — never the videos. Google libraries are imported lazily so app start stays
fast and the feature degrades gracefully if they're missing.
"""
import io
import os
import warnings

from config import DATA_DIR, RESOURCE_DIR

# google.api_core warns about dropping Python 3.10 in future releases (2026-10-04).
# The installed version keeps working; silence the noise until we move to 3.11+.
warnings.filterwarnings("ignore", category=FutureWarning, module=r"google\..*")

# appdata-only scope: the narrowest Drive scope, can't see the user's real files.
SCOPES = ["https://www.googleapis.com/auth/drive.appdata"]
CLIENT_SECRET_PATH = os.path.join(RESOURCE_DIR, "assets", "google_oauth.json")
TOKEN_PATH = os.path.join(DATA_DIR, "google_token.json")


def is_configured() -> bool:
    """True if the app ships an OAuth client to log in with."""
    return os.path.isfile(CLIENT_SECRET_PATH)


def _load_creds():
    from google.oauth2.credentials import Credentials
    if not os.path.isfile(TOKEN_PATH):
        return None
    try:
        return Credentials.from_authorized_user_file(TOKEN_PATH, SCOPES)
    except Exception:
        return None


def _save(creds) -> None:
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(TOKEN_PATH, "w", encoding="utf-8") as f:
        f.write(creds.to_json())


def is_linked() -> bool:
    """True if a login is stored (valid now or refreshable)."""
    creds = _load_creds()
    return creds is not None and (creds.valid or bool(creds.refresh_token))


def get_creds():
    """Valid credentials, refreshing if needed; None if not linked / refresh failed."""
    creds = _load_creds()
    if creds is None:
        return None
    if not creds.valid and creds.refresh_token:
        from google.auth.transport.requests import Request
        try:
            creds.refresh(Request())
            _save(creds)
        except Exception:
            return None
    return creds if creds.valid else None


def login():
    """Run the OAuth flow (opens a browser, one time). Saves the token. Raises on
    failure (e.g. user closes the window)."""
    from google_auth_oauthlib.flow import InstalledAppFlow
    flow = InstalledAppFlow.from_client_secrets_file(CLIENT_SECRET_PATH, SCOPES)
    creds = flow.run_local_server(port=0)
    _save(creds)
    return creds


def logout() -> None:
    try:
        os.remove(TOKEN_PATH)
    except OSError:
        pass


def _service():
    creds = get_creds()
    if creds is None:
        return None
    from googleapiclient.discovery import build
    return build("drive", "v3", credentials=creds, cache_discovery=False)


# --- appDataFolder file I/O (one flat folder of small JSON blobs) ---

def _find(svc, name: str):
    safe = name.replace("'", "\\'")
    res = svc.files().list(
        spaces="appDataFolder", q=f"name='{safe}'",
        fields="files(id)", pageSize=1).execute()
    files = res.get("files", [])
    return files[0]["id"] if files else None


def list_files():
    """[(name, modifiedTime)] of everything in appDataFolder, or [] if not linked."""
    svc = _service()
    if svc is None:
        return []
    res = svc.files().list(
        spaces="appDataFolder",
        fields="files(name,modifiedTime)", pageSize=1000).execute()
    return [(f["name"], f.get("modifiedTime", "")) for f in res.get("files", [])]


def upload(name: str, data: bytes, mimetype: str = "application/octet-stream") -> bool:
    """Create or replace `name` in appDataFolder with `data`."""
    svc = _service()
    if svc is None:
        return False
    from googleapiclient.http import MediaIoBaseUpload
    media = MediaIoBaseUpload(io.BytesIO(data), mimetype=mimetype, resumable=False)
    fid = _find(svc, name)
    if fid:
        svc.files().update(fileId=fid, media_body=media).execute()
    else:
        svc.files().create(
            body={"name": name, "parents": ["appDataFolder"]},
            media_body=media, fields="id").execute()
    return True


def delete(name: str) -> bool:
    """Delete `name` from appDataFolder if present."""
    svc = _service()
    if svc is None:
        return False
    fid = _find(svc, name)
    if fid:
        svc.files().delete(fileId=fid).execute()
    return True


def download(name: str):
    """Return the bytes of `name` from appDataFolder, or None if absent/not linked."""
    svc = _service()
    if svc is None:
        return None
    fid = _find(svc, name)
    if not fid:
        return None
    return svc.files().get_media(fileId=fid).execute()
