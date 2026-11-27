# -*- coding: utf-8 -*-
"""שרת כלי השירה — מנוע DiffSinger ONNX (TIGER v106), ניקוד ותמלול.

הרצה: python server.py  ->  http://127.0.0.1:8765
"""
from __future__ import annotations

import importlib.util
import math
import mimetypes
import os
import re
import shutil
import socket
import statistics
import sys
import tempfile
import threading
import time
import uuid
import webbrowser
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

from flask import Flask, jsonify, request, send_file, send_from_directory
from werkzeug.exceptions import HTTPException

import diffsinger_engine as engine
import hebrew_phonemes
import nakdan

# קובצי routes_*.py עושים import server; כשמריצים python server.py זה חייב להיות אותו מודול
if __name__ == "__main__":
    sys.modules.setdefault("server", sys.modules[__name__])

HERE = Path(__file__).resolve().parent
# בגרסה המותקנת קבצי המשתמש נשמרים מחוץ לתיקיית התוכנה (SHIRA_DATA_DIR)
DATA_DIR = Path(os.environ.get("SHIRA_DATA_DIR") or HERE)
OUT_DIR = DATA_DIR / "out"
STATIC_DIR = HERE / "static"
MALE_MODEL_DIR = HERE / "models" / "tiger" / "TIGER_DS_v106_PACK" / "Voice Library" / "TIGER_DS_v106"
OUT_DIR.mkdir(parents=True, exist_ok=True)

PORT = 8765
URL = f"http://127.0.0.1:{PORT}"
ALLOWED_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
UPLOAD_PATHS = {"/api/transcribe"}      # מורחב על ידי routes_*.py
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
AUDIO_EXTENSIONS = frozenset({".wav", ".mp3", ".m4a", ".mp4", ".aac", ".ogg", ".flac", ".webm"})
GENRES = ("rabbinic", "modern", "premodern")
R_STYLES = ("rolled", "guttural")
HAVAROT = ("sefaradi", "litai", "chasidi")
HOLAM_LITA = ("ey", "oy")

MAX_UPLOAD_BYTES = 100 * 1024 * 1024
MAX_TEXT_CHARS = 20000
MAX_SYLLABLES = 5000
MAX_NOTES = 5000
MAX_SONG_SEC = 20 * 60
MALE_RANGE = (48.0, 65.0)

JOB_TTL_SEC = 60 * 60
MAX_FINISHED_JOBS = 100
MAX_RUNNING_JOBS = 8

# ברג'יסטרי של Windows סוג הקובץ של js עלול להיות text/plain
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_BYTES
session_pool = engine.TigerSingerPool(MALE_MODEL_DIR)
jobs: dict[str, dict[str, Any]] = {}
jobs_lock = threading.Lock()
render_lock = threading.Lock()


class ApiError(Exception):
    """שגיאת קלט או בקשה שמוחזרת ללקוח כ-JSON בעברית."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


# ---------- אבטחה וטיפול בשגיאות ----------
def host_name(netloc: str) -> str:
    """מחלץ שם מארח (ללא פורט) מכותרת Host."""
    try:
        return urlsplit(f"//{netloc}").hostname or ""
    except ValueError:
        return ""


@app.before_request
def guard_request():
    """מאפשר רק גישה מקומית מאותו מקור; חוסם אתרים זרים, file:// ו-DNS rebinding."""
    if host_name(request.host) not in ALLOWED_HOSTS:
        raise ApiError("מארח לא מורשה", 403)
    origin = request.headers.get("Origin")
    if origin is not None and origin.lower() != f"{request.scheme}://{request.host}".lower():
        raise ApiError(f"מקור הבקשה לא מורשה. יש לפתוח את הכלי בכתובת {URL}", 403)
    if request.method not in SAFE_METHODS:
        if request.headers.get("Sec-Fetch-Site") in ("cross-site", "same-site"):
            raise ApiError("מקור הבקשה לא מורשה", 403)
        if request.path in UPLOAD_PATHS:
            if request.mimetype != "multipart/form-data":
                raise ApiError("יש לשלוח את הקובץ כ-multipart/form-data", 415)
        elif not request.is_json:
            raise ApiError("יש לשלוח את הבקשה כ-JSON", 415)


@app.after_request
def add_security_headers(response):
    """מונע ניחוש סוג תוכן; בכוונה אין כותרות CORS."""
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.errorhandler(ApiError)
def handle_api_error(exc: ApiError):
    return jsonify(error=exc.message), exc.status


@app.errorhandler(HTTPException)
def handle_http_error(exc: HTTPException):
    messages = {
        404: "הכתובת לא נמצאה",
        405: "שיטת הבקשה לא נתמכת",
        413: f"הקובץ גדול מדי (עד {MAX_UPLOAD_BYTES // (1024 * 1024)} מ\"ב)",
    }
    return jsonify(error=messages.get(exc.code, "בקשה לא תקינה")), exc.code


@app.errorhandler(Exception)
def handle_unexpected(exc: Exception):
    app.logger.exception("שגיאה לא צפויה")
    return jsonify(error=f"שגיאה בשרת: {type(exc).__name__}: {exc}"), 500


# ---------- אימות קלט ----------
def json_body() -> dict[str, Any]:
    """מחזיר את גוף הבקשה כאובייקט JSON."""
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        raise ApiError("גוף הבקשה אינו JSON תקין")
    return payload


def number(value: Any, label: str) -> float:
    """ממיר לערך מספרי סופי (מקבל גם מחרוזת מספרית)."""
    if isinstance(value, bool):
        raise ApiError(f"ערך לא מספרי בשדה {label}")
    try:
        parsed = float(value)
    except (TypeError, ValueError, OverflowError):
        raise ApiError(f"ערך לא מספרי בשדה {label}") from None
    if not math.isfinite(parsed):
        raise ApiError(f"ערך לא מספרי בשדה {label}")
    return parsed


def clamped(payload: dict, key: str, default: float, low: float, high: float) -> float:
    """שדה מספרי אופציונלי, מוגבל לטווח."""
    value = payload.get(key)
    if value is None or value == "":
        return default
    return max(low, min(high, number(value, key)))


def choice(payload: dict, key: str, options, default: str) -> str:
    """שדה בחירה אופציונלי מתוך רשימה סגורה."""
    value = payload.get(key)
    if value is None or value == "":
        return default
    if value not in options:
        raise ApiError(f"ערך לא חוקי בשדה {key}")
    return value


def text_field(payload: dict, key: str, empty_message: str, max_chars: int = MAX_TEXT_CHARS) -> str:
    """שדה טקסט חובה."""
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ApiError(empty_message)
    if len(value) > max_chars:
        raise ApiError(f"הטקסט ארוך מדי (עד {max_chars} תווים)")
    return value


def bool_field(payload: dict, key: str) -> bool:
    """שדה בוליאני אופציונלי (ברירת מחדל False)."""
    value = payload.get(key, False)
    if value is None:
        return False
    if not isinstance(value, bool):
        raise ApiError(f"השדה {key} חייב להיות true או false")
    return value


def validate_project(project: Any) -> dict[str, Any]:
    """מאמת את הפרויקט ומחזיר עותק עם ערכים מספריים נקיים."""
    if not isinstance(project, dict) or not isinstance(project.get("notes"), list) or not project["notes"]:
        raise ApiError("חסרים תווים בפרויקט")
    if len(project["notes"]) > MAX_NOTES:
        raise ApiError(f"יותר מדי תווים (עד {MAX_NOTES})")
    tempo_raw = project.get("tempo")
    tempo = 100.0 if tempo_raw is None else number(tempo_raw, "tempo")
    if not 20.0 <= tempo <= 400.0:
        raise ApiError("הטמפו חייב להיות בין 20 ל-400")

    notes = []
    for note in project["notes"]:
        if not isinstance(note, dict):
            raise ApiError("תו לא תקין בפרויקט")
        start = number(note.get("start"), "start")
        length = number(note.get("len"), "len")
        pitch = number(note.get("pitch"), "pitch")
        lyric = note.get("lyric")
        lyric = "" if lyric is None else lyric
        if start < 0 or length <= 0 or not 0 <= pitch <= 127:
            raise ApiError("תו עם התחלה, אורך או גובה מחוץ לטווח")
        if not isinstance(lyric, str) or len(lyric) > 200:
            raise ApiError("מילה לא תקינה על אחד התווים")
        clean = {**note, "start": start, "len": length, "pitch": int(round(pitch)), "lyric": lyric}
        if "velocity" in note:
            if note["velocity"] is None:
                del clean["velocity"]
            else:
                clean["velocity"] = number(note["velocity"], "velocity")
        if (start + length) * 60.0 / tempo > MAX_SONG_SEC:
            raise ApiError(f"השיר ארוך מדי (עד {MAX_SONG_SEC // 60} דקות)")
        notes.append(clean)

    if not any(n["lyric"].strip() not in ("", "-") for n in notes):
        raise ApiError("אין תווים עם מילים בפרויקט")
    return {**project, "tempo": tempo, "notes": notes}


def auto_octave_shift(notes: list[dict]) -> int:
    """בוחר -12/0/+12 כך שחציון הגובה של התווים המושרים ינחת בטווח גברי."""
    pitches: list[float] = []
    singing = False
    for note in sorted(notes, key=lambda n: (n["start"], n["pitch"])):
        lyric = note["lyric"].strip()
        singing = bool(lyric) and (lyric != "-" or singing)
        if singing:
            pitches.append(float(note["pitch"]))
    if not pitches:
        return 0
    median = statistics.median(pitches)
    if median > MALE_RANGE[1]:
        return -12
    if median < MALE_RANGE[0]:
        return 12
    return 0


def parse_render_config(payload: dict[str, Any], notes: list[dict]):
    """מאמת ומגביל את פרמטרי הרינדור שהתקבלו מהלקוח."""
    raw_oct = payload.get("octaveShift")
    if raw_oct in (None, "", "auto"):
        octave_shift = auto_octave_shift(notes)
    else:
        parsed = number(raw_oct, "octaveShift")
        if parsed not in (-12, 0, 12):
            raise ApiError("הסטת אוקטבה חייבת להיות -12, 0, 12 או auto")
        octave_shift = int(parsed)
    default_speaker = "tiger_vinyl" if "tiger_vinyl" in engine.VALID_SPEAKERS else engine.VALID_SPEAKERS[0]
    return engine.RenderConfig(
        r_style=choice(payload, "rStyle", R_STYLES, "rolled"),
        speaker=choice(payload, "speaker", engine.VALID_SPEAKERS, default_speaker),
        expr=clamped(payload, "expr", 1.0, 0.0, 1.5),
        gender=clamped(payload, "gender", 0.0, -4.0, 4.0),
        steps=int(clamped(payload, "steps", 25, 5, 40)),
        octave_shift=octave_shift,
        havara=choice(payload, "havara", HAVAROT, "sefaradi"),
        holam_lita=choice(payload, "holamLita", HOLAM_LITA, "ey"),
        depth=clamped(payload, "depth", 0.6, 0.0, 1.0),
        pitch_steps=int(clamped(payload, "pitchSteps", 12, 1, 50)),
        velocity=clamped(payload, "velocity", 1.0, 0.5, 2.0),
    )


# ---------- משימות רקע ----------
def cleanup_jobs() -> None:
    """מסיר משימות שהסתיימו מזמן. יש לקרוא כשהמנעול מוחזק."""
    now = time.monotonic()
    finished = sorted(
        (info["finished_at"], job_id) for job_id, info in jobs.items() if info.get("finished_at") is not None
    )
    excess = len(finished) - MAX_FINISHED_JOBS
    for position, (finished_at, job_id) in enumerate(finished):
        if position < excess or now - finished_at > JOB_TTL_SEC:
            del jobs[job_id]


def launch_job(task: Callable[[Callable[[str, float | None], None]], dict[str, Any]]) -> str:
    """מריץ משימה אסינכרונית בשרשור רקע ומדווח התקדמות."""
    job_id = uuid.uuid4().hex[:12]
    with jobs_lock:
        cleanup_jobs()
        if sum(1 for info in jobs.values() if info["status"] == "running") >= MAX_RUNNING_JOBS:
            raise ApiError("יש יותר מדי משימות רצות. המתן לסיומן", 429)
        jobs[job_id] = {"status": "running", "msg": "מתחיל…", "p": 0.0}

    def report(message: str, progress: float | None = None) -> None:
        with jobs_lock:
            jobs[job_id]["msg"] = message
            if progress is not None:
                jobs[job_id]["p"] = float(progress)

    def worker() -> None:
        try:
            result = task(report)
            with jobs_lock:
                jobs[job_id].update(result)
                jobs[job_id].update(status="done", p=1.0, finished_at=time.monotonic())
        except Exception as exc:  # noqa: BLE001
            # להודעות RuntimeError שלנו יש כבר נוסח בעברית; לשאר מוסיפים את סוג השגיאה
            message = str(exc) if isinstance(exc, RuntimeError) else f"{type(exc).__name__}: {exc}"
            app.logger.warning("משימה %s נכשלה: %s", job_id, message)
            with jobs_lock:
                jobs[job_id].update(status="error", msg=message, finished_at=time.monotonic())

    threading.Thread(target=worker, daemon=True).start()
    return job_id


# ---------- נתיבים ----------
@app.get("/")
def serve_index():
    """מגיש את ממשק העורך הראשי."""
    return send_file(HERE / "כלי-שירה.html")


@app.get("/static/<path:filename>")
def serve_static(filename: str):
    """מגיש קבצי ממשק (js/css) מתיקיית static."""
    return send_from_directory(STATIC_DIR, filename)


@app.get("/out/<path:filename>")
def serve_output(filename: str):
    """מגיש קבצי שמע שנוצרו בתיקיית out."""
    return send_from_directory(OUT_DIR, filename)


@app.get("/api/status")
def api_status():
    """מחזיר את מצב מנוע DiffSinger ואת הקולות הזמינים."""
    return jsonify(
        diffsinger=(MALE_MODEL_DIR / "dsacoustic/acoustic.onnx").exists(),
        speakers=list(engine.VALID_SPEAKERS),
    )


@app.post("/api/phonemes")
def api_phonemes():
    """תצוגה מקדימה מיידית של המרת הברות עבריות לפונמות."""
    payload = json_body()
    syllables = payload.get("syllables", [])
    if not isinstance(syllables, list) or not all(isinstance(s, str) for s in syllables):
        raise ApiError("השדה syllables חייב להיות רשימת מחרוזות")
    if len(syllables) > MAX_SYLLABLES or any(len(s) > 200 for s in syllables):
        raise ApiError("יותר מדי הברות או הברה ארוכה מדי")
    word_final = payload.get("wordFinal")
    if word_final is None:
        word_final = []
    if not isinstance(word_final, list) or not all(isinstance(v, bool) for v in word_final):
        raise ApiError("השדה wordFinal חייב להיות רשימת ערכי true/false")
    r_style = choice(payload, "rStyle", R_STYLES, "rolled")
    havara = choice(payload, "havara", HAVAROT, "sefaradi")
    holam_lita = choice(payload, "holamLita", HOLAM_LITA, "ey")

    items = []
    for index, syllable in enumerate(syllables):
        # wordFinal מקביל לרשימת ההברות המקורית (לפני סינון ריקות ומליזמות)
        if syllable.strip() in ("", "-"):
            continue
        result = hebrew_phonemes.analyze_syllable(
            syllable,
            r_style=r_style,
            havara=havara,
            word_final=word_final[index] if index < len(word_final) else False,
            holam_lita=holam_lita,
        )
        items.append(
            {
                "lyric": syllable,
                "phonemes": " ".join(result["phonemes"]),
                "warnings": list(result.get("warnings") or []),
            }
        )
    return jsonify(items=items)


@app.post("/api/nakdan")
def api_nakdan():
    """מנקד טקסט עברי (Dicta) עם אפשרות לפיצול אוטומטי להברות."""
    payload = json_body()
    text = text_field(payload, "text", "אין טקסט לניקוד")
    genre = choice(payload, "genre", GENRES, "rabbinic")
    split_syllables = bool_field(payload, "splitSyllables")
    try:
        vocalized = nakdan.vocalize_text(text, DATA_DIR, genre=genre, split_syllables=split_syllables)
    except Exception as exc:  # noqa: BLE001
        app.logger.warning("nakdan failed: %s: %s", type(exc).__name__, exc)
        raise ApiError("הניקוד נכשל. בדקו את החיבור לאינטרנט ונסו שוב.", 502) from exc
    return jsonify(text=vocalized)


@app.post("/api/nakdan/words")
def api_nakdan_words():
    """ניקוד מילה-מילה עם כל האפשרויות של Dicta."""
    payload = json_body()
    text = text_field(payload, "text", "אין טקסט לניקוד")
    genre = choice(payload, "genre", GENRES, "rabbinic")
    try:
        result = nakdan.vocalize_words(text, DATA_DIR, genre=genre)
    except Exception as exc:  # noqa: BLE001
        app.logger.warning("nakdan failed: %s: %s", type(exc).__name__, exc)
        raise ApiError("הניקוד נכשל. בדקו את החיבור לאינטרנט ונסו שוב.", 502) from exc
    return jsonify(result)


@app.get("/api/dictionary")
def api_dictionary_get():
    """מחזיר את המילון האישי."""
    return jsonify(words=nakdan.load_user_dictionary(DATA_DIR))


@app.post("/api/dictionary")
def api_dictionary_post():
    """שומר מילה במילון האישי (ניקוד ריק = מחיקה)."""
    payload = json_body()
    word = text_field(payload, "word", "חסרה מילה", 60)
    vocalized = payload.get("vocalized")
    if not isinstance(vocalized, str) or len(vocalized) > 200:
        raise ApiError("השדה vocalized חייב להיות מחרוזת (ריקה למחיקה)")
    plain = re.sub("[֑-ׇֽֿׁׂׅׄ]", "", word).strip()
    if not re.search("[א-ת]", plain) or re.search(r"\s", plain):
        raise ApiError("יש להזין מילה אחת בעברית")
    vocalized = vocalized.strip()
    if vocalized and not re.search("[א-ת]", vocalized):
        raise ApiError("הניקוד חייב להכיל אותיות בעברית")
    try:
        nakdan.save_user_word(DATA_DIR, plain, vocalized)
    except ValueError as exc:
        raise ApiError(str(exc)) from exc
    except RuntimeError as exc:
        raise ApiError(str(exc), 500) from exc
    return jsonify(ok=True)


@app.post("/api/split")
def api_split():
    """מפצל מילה מנוקדת אחת להברות."""
    word = text_field(json_body(), "word", "חסרה מילה", 100).strip()
    if re.search(r"\s", word):
        raise ApiError("יש לשלוח מילה אחת בלבד")
    split = nakdan.split_vocalized_word_to_syllables(word)
    return jsonify(syllables=[part for part in split.split("-") if part])


@app.post("/api/render")
def api_render():
    """מפעיל סינתזת שירה מקומית ב-DiffSinger ONNX."""
    payload = json_body()
    project = validate_project(payload.get("project"))
    cfg = parse_render_config(payload, project["notes"])

    def task(report):
        if render_lock.locked():
            report("ממתין לסיום רינדור קודם…", 0.0)
        with render_lock:
            res = engine.render_song_diffsinger(project, session_pool, OUT_DIR, cfg, report)
        return {
            "file": res.filename,
            "pitchShiftApplied": res.pitch_shift_applied,
            "phonemes": res.phoneme_preview,
            "warnings": list(getattr(res, "warnings", None) or []),
        }

    return jsonify(job=launch_job(task))


@app.post("/api/transcribe")
def api_transcribe():
    """מקבל הקלטת שירה ומחזיר משימה שמתמללת אותה לתווים."""
    upload = request.files.get("audio")
    if upload is None or not upload.filename:
        raise ApiError("לא נבחר קובץ שמע")
    # לוקחים רק את הסיומת; שם הקובץ של המשתמש לא נכנס לנתיב
    extension = Path(upload.filename).suffix.lower()
    if extension not in AUDIO_EXTENSIONS:
        raise ApiError("סוג קובץ לא נתמך (WAV, MP3, M4A, OGG, FLAC, WEBM)")
    tempo_raw = request.form.get("tempo", "").strip()
    tempo = number(tempo_raw, "tempo") if tempo_raw else 100.0
    if not 30.0 <= tempo <= 300.0:
        raise ApiError("הטמפו חייב להיות בין 30 ל-300")

    temp_dir = Path(tempfile.mkdtemp(prefix="shira-upload-"))
    try:
        source = temp_dir / f"input{extension}"
        upload.save(source)
        if source.stat().st_size == 0:
            raise ApiError("הקובץ ריק")

        def task(report):
            try:
                import transcribe  # טעינה עצלה — librosa כבד

                return transcribe.transcribe_audio(source, tempo, report)
            finally:
                shutil.rmtree(temp_dir, ignore_errors=True)

        return jsonify(job=launch_job(task))
    except Exception:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise


@app.get("/api/job/<job_id>")
def api_job(job_id: str):
    """מחזיר את מצב המשימה הרצה."""
    with jobs_lock:
        cleanup_jobs()
        info = jobs.get(job_id)
        public = {k: v for k, v in info.items() if k != "finished_at"} if info else None
    return jsonify(public or {"status": "error", "msg": "משימה לא נמצאה"})


# ---------- הרחבות: routes_<name>.py ----------
def register_extensions(folder: Path = HERE, target: Flask = app) -> list[str]:
    """רושם כל routes_<name>.py שבתיקייה: משתנה bp (Blueprint) ואופציונלית UPLOAD_PATHS.

    בדיקות האבטחה (before_request) וטיפול השגיאות של האפליקציה חלים גם עליהם.
    קובץ שנכשל נרשם ביומן ולא מפיל את השרת.
    """
    loaded = []
    for path in sorted(Path(folder).glob("routes_*.py")):
        name = path.stem
        try:
            module = sys.modules.get(name)
            if module is None or Path(getattr(module, "__file__", "")) != path:
                spec = importlib.util.spec_from_file_location(name, path)
                module = importlib.util.module_from_spec(spec)
                sys.modules[name] = module
                spec.loader.exec_module(module)
            target.register_blueprint(module.bp)
            UPLOAD_PATHS.update(getattr(module, "UPLOAD_PATHS", ()))
            loaded.append(name)
        except Exception:  # noqa: BLE001
            sys.modules.pop(name, None)
            target.logger.exception("טעינת %s נכשלה", path.name)
    return loaded


register_extensions()


def port_in_use() -> bool:
    """בודק אם כבר רץ שרת על הפורט."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex(("127.0.0.1", PORT)) == 0


def main(argv: list[str]) -> None:
    """מפעיל את השרת; --open פותח גם את הדפדפן."""
    open_browser = "--open" in argv
    if port_in_use():
        print(f"השרת כבר רץ (או שהפורט {PORT} תפוס): {URL}")
        if open_browser:
            webbrowser.open(URL)
        return
    print(URL)
    if open_browser:
        timer = threading.Timer(1.0, webbrowser.open, args=(URL,))
        timer.daemon = True
        timer.start()
    app.run("127.0.0.1", PORT, threaded=True)


if __name__ == "__main__":
    main(sys.argv[1:])
