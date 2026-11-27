# -*- coding: utf-8 -*-
"""מפעיל הגרסה המותקנת: שרת מקומי + חלון אפליקציה ב-Edge/Chrome, בלי חלון שחור.

מבנה ההתקנה:  <תיקיית התוכנה>\\{launcher, app, python, ffmpeg}
קבצי המשתמש:  %LOCALAPPDATA%\\ShiraStudio

משתני סביבה לבדיקות: SHIRA_DATA_DIR, SHIRA_PORT, SHIRA_BROWSER_ARGS.
"""
import ctypes
import json
import logging
import os
import shlex
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
import webbrowser
from ctypes import wintypes
from pathlib import Path

APP_NAME = "כלי שירה"
MUTEX_NAME = "ShiraStudioRunning"      # זהה ל-AppMutex בסקריפט ההתקנה
DEFAULT_PORT = 47831                   # קבוע: localStorage בדפדפן תלוי בכתובת, כולל הפורט
PORT_TRIES = 10

ROOT = Path(__file__).resolve().parent.parent
APP_DIR = ROOT / "app"
DATA_DIR = Path(os.environ.get("SHIRA_DATA_DIR")
                or Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "ShiraStudio").resolve()
LOG_FILE = DATA_DIR / "logs" / "shira.log"
STATE_FILE = DATA_DIR / "launcher.json"
PROFILE_DIR = DATA_DIR / "browser-profile"

log = logging.getLogger("launcher")


def message_box(text: str, flags: int = 0x10) -> None:
    """חלון הודעה בעברית, מיושר לימין."""
    ctypes.windll.user32.MessageBoxW(None, text, APP_NAME, flags | 0x00180000 | 0x00010000)


def setup_logging() -> None:
    """ל-pythonw אין stdout/stderr; מפנים הכול לקובץ יומן."""
    LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
    if LOG_FILE.exists() and LOG_FILE.stat().st_size > 2 * 1024 * 1024:
        os.replace(LOG_FILE, LOG_FILE.with_suffix(".old.log"))
    stream = open(LOG_FILE, "a", encoding="utf-8", buffering=1)
    sys.stdout = sys.stderr = stream
    logging.basicConfig(stream=stream, level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("werkzeug").setLevel(logging.WARNING)


def read_state() -> dict:
    try:
        state = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        return state if isinstance(state, dict) else {}
    except (OSError, ValueError):
        return {}


def write_state(**values) -> None:
    state = {**read_state(), **values}
    temp = STATE_FILE.with_suffix(".tmp")
    temp.write_text(json.dumps(state), encoding="utf-8")
    os.replace(temp, STATE_FILE)


def port_is_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        # בלי זה Windows מאפשר לשני תהליכים להאזין לאותו פורט
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            sock.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def choose_port() -> int:
    """הפורט הקבוע; אם הוא תפוס, הקרובים אליו; ואם כולם תפוסים, פורט שהמערכת בוחרת."""
    first = int(os.environ.get("SHIRA_PORT") or DEFAULT_PORT)
    for port in range(first, first + PORT_TRIES):
        if port_is_free(port):
            return port
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def find_browser() -> str | None:
    """Edge ואחריו Chrome."""
    import winreg

    for name in ("msedge.exe", "chrome.exe"):
        for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            try:
                value = winreg.QueryValue(hive, rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{name}")
            except OSError:
                continue
            if value and Path(value.strip('"')).is_file():
                return value.strip('"')
        for base in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
            vendor = r"Microsoft\Edge" if name == "msedge.exe" else r"Google\Chrome"
            path = Path(os.environ.get(base, "")) / vendor / "Application" / name
            if path.is_file():
                return str(path)
    return None


def open_window(browser: str, url: str) -> subprocess.Popen:
    """חלון אפליקציה עם פרופיל נפרד משל התוכנה."""
    command = [browser, f"--app={url}", f"--user-data-dir={PROFILE_DIR}", "--no-first-run",
               "--no-default-browser-check", "--disable-background-mode", "--disable-sync",
               "--window-size=1400,900"]
    command += shlex.split(os.environ.get("SHIRA_BROWSER_ARGS", ""))
    return subprocess.Popen(command)


def profile_in_use() -> bool:
    """הדפדפן מחזיק את הקובץ lockfile בפרופיל כל עוד הוא רץ."""
    lock = PROFILE_DIR / "lockfile"
    try:
        with open(lock, "a"):
            pass
    except PermissionError:
        return True
    except OSError:
        return False
    return False


def wait_for_window_close(process: subprocess.Popen) -> None:
    """חוזר כשהחלון (וכל חלון נוסף של אותו פרופיל) נסגר."""
    started = time.monotonic()
    while time.monotonic() - started < 30 and not profile_in_use():
        time.sleep(0.5)
    idle = 0
    while idle < 3:             # שלוש בדיקות ריקות ברצף, כדי לא להיסגר בזמן הפעלה מחדש של הדפדפן
        time.sleep(1)
        idle = 0 if (process.poll() is None or profile_in_use()) else idle + 1


def open_in_running_instance() -> None:
    """כבר רצה: פותחים חלון נוסף אל אותו שרת."""
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        port = read_state().get("port")
        if port:
            url = f"http://127.0.0.1:{port}"
            try:
                urllib.request.build_opener(urllib.request.ProxyHandler({})).open(f"{url}/api/status", timeout=2).close()
            except OSError:
                time.sleep(1)
                continue
            browser = find_browser()
            if browser:
                open_window(browser, url)
            else:
                webbrowser.open(url)
            return
        time.sleep(1)
    message_box(f"{APP_NAME} כבר רצה, אבל לא עונה.\nנסו לסגור את כל החלונות שלה ולהפעיל שוב.")


def load_server(port: int):
    """טוען את אפליקציית ה-Flask אחרי הגדרת נתיבי הנתונים."""
    os.environ["SHIRA_DATA_DIR"] = str(DATA_DIR)
    os.environ["SHIRA_LIBRARY_DIR"] = str(DATA_DIR / "library")
    os.environ["PATH"] = str(ROOT / "ffmpeg") + os.pathsep + os.environ.get("PATH", "")
    os.environ["NUMBA_CACHE_DIR"] = str(DATA_DIR / "cache" / "numba")
    sys.path.insert(0, str(APP_DIR))
    import server as shira_server
    from werkzeug.serving import make_server

    shira_server.PORT = port
    shira_server.URL = f"http://127.0.0.1:{port}"
    return make_server("127.0.0.1", port, shira_server.app, threaded=True)


def run() -> None:
    # מסיר גם סימן "פעיל" ישן, כדי שמופע שני לא יפתח כתובת של הפעלה קודמת
    write_state(port=None)
    port = choose_port()
    httpd = load_server(port)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    write_state(port=port)
    url = f"http://127.0.0.1:{port}"
    log.info("השרת פעיל בכתובת %s", url)
    try:
        browser = find_browser()
        if browser:
            wait_for_window_close(open_window(browser, url))
        else:
            webbrowser.open(url)
            message_box(f"{APP_NAME} נפתחה בדפדפן:\n{url}\n\nלחצו אישור כשתרצו לסגור את התוכנה.", 0x40)
    finally:
        log.info("נסגר")
        write_state(port=None)
        httpd.shutdown()


def main() -> int:
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    mutex = kernel32.CreateMutexW(None, False, MUTEX_NAME)
    already_running = ctypes.get_last_error() == 183      # ERROR_ALREADY_EXISTS
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        if already_running:
            open_in_running_instance()
            return 0
        setup_logging()
        run()
        return 0
    except Exception:  # noqa: BLE001
        details = traceback.format_exc()
        try:
            log.error("%s", details)
            sys.stderr.flush()
        except Exception:  # noqa: BLE001
            pass
        message_box(f"{APP_NAME} לא הצליחה לעלות.\n\nפרטי התקלה נשמרו בקובץ:\n{LOG_FILE}\n\n"
                    f"{details.strip().splitlines()[-1]}")
        return 1
    finally:
        if mutex:
            kernel32.CloseHandle(wintypes.HANDLE(mutex))


if __name__ == "__main__":
    code = main()
    # שרשורי רקע (רינדור) לא יעכבו את היציאה
    logging.shutdown()
    os._exit(code)
