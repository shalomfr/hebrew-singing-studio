# -*- coding: utf-8 -*-
"""נתיבי קולות: הרמוניה אוטומטית, זיהוי אקורדים, קובץ ליווי ומיקס/ייצוא."""
from __future__ import annotations

import dataclasses
import hashlib
import secrets
import tempfile
import time
from pathlib import Path

from flask import Blueprint, jsonify, request

import audio_mix
import server

bp = Blueprint("voices", __name__)
UPLOAD_PATHS = {"/api/voices/upload"}

MAX_TRACKS = 12
MAX_CHORDS = 2000
FORMATS = ("wav", "mp3")


# ---------- אימות ----------
def _list(value, label: str, limit: int) -> list:
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > limit:
        raise server.ApiError(f"השדה {label} חייב להיות רשימה (עד {limit})")
    return value


def _dict(value, label: str) -> dict:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise server.ApiError(f"השדה {label} לא תקין")
    return value


def _notes(value) -> list[dict]:
    notes = []
    for item in _list(value, "notes", server.MAX_NOTES):
        item = _dict(item, "notes")
        start = server.number(item.get("start"), "start")
        length = server.number(item.get("len"), "len")
        pitch = server.number(item.get("pitch"), "pitch")
        if start < 0 or length <= 0 or not 0 <= pitch <= 127:
            raise server.ApiError("תו עם התחלה, אורך או גובה מחוץ לטווח")
        notes.append({"start": start, "len": length, "pitch": int(round(pitch))})
    return notes


def _key(value, notes: list[dict]) -> dict:
    """סולם שנבחר ידנית, או זיהוי אוטומטי."""
    value = _dict(value, "key")
    detected = None
    tonic, mode = value.get("tonic"), value.get("mode")
    if tonic in (None, "") or mode in (None, ""):
        detected = audio_mix.detect_key(notes)
    if tonic in (None, ""):
        tonic = detected["tonic"]
    if mode in (None, ""):
        mode = detected["mode"]
    tonic = server.number(tonic, "tonic")
    if tonic != int(tonic) or not 0 <= tonic <= 11 or mode not in audio_mix.SCALES:
        raise server.ApiError("סולם לא חוקי")
    return {"tonic": int(tonic), "mode": mode}


# ---------- תאוריה ----------
@bp.get("/api/voices/status")
def status():
    return jsonify(**audio_mix.soundfont_status(), mp3=audio_mix.mp3_available())


@bp.post("/api/voices/harmony")
def harmony():
    """מחזיר גבהים לקול הרמוניה לפי הסולם, באותו סדר של התווים שנשלחו."""
    payload = server.json_body()
    notes = _notes(payload.get("notes"))
    if not notes:
        raise server.ApiError("אין תווים ליצירת הרמוניה")
    interval = server.choice(payload, "interval", tuple(audio_mix.INTERVALS), "third_up")
    key = _key(payload.get("key"), notes)
    return jsonify(key=key, pitches=[audio_mix.harmony_pitch(n["pitch"], interval, key) for n in notes])


@bp.post("/api/voices/chords")
def chords():
    """אקורד לכל קטע (תיבה או חצי תיבה)."""
    payload = server.json_body()
    notes = _notes(payload.get("notes"))
    segments = []
    for item in _list(payload.get("segments"), "segments", MAX_CHORDS):
        item = _dict(item, "segments")
        beat, length = server.number(item.get("beat"), "beat"), server.number(item.get("len"), "len")
        if beat < 0 or length <= 0:
            raise server.ApiError("קטע לא תקין")
        segments.append({"beat": beat, "len": length})
    key = _key(payload.get("key"), notes)
    return jsonify(key=key, chords=audio_mix.detect_chords(notes, segments, key))


# ---------- קובץ ליווי ----------
@bp.post("/api/voices/upload")
def upload():
    """שומר קובץ ליווי מהמחשב בתיקיית out כדי לשלב אותו במיקס."""
    file = request.files.get("audio")
    if file is None or not file.filename:
        raise server.ApiError("לא נבחר קובץ שמע")
    extension = Path(file.filename).suffix.lower()
    if extension not in server.AUDIO_EXTENSIONS:
        raise server.ApiError("סוג קובץ לא נתמך (WAV, MP3, M4A, OGG, FLAC, WEBM)")
    data = file.read()
    if not data:
        raise server.ApiError("הקובץ ריק")
    name = f"backing-{hashlib.sha1(data).hexdigest()[:16]}{extension}"
    server.OUT_DIR.mkdir(parents=True, exist_ok=True)
    target = server.OUT_DIR / name
    if not target.is_file():
        target.write_bytes(data)
    return jsonify(file=name)


# ---------- מיקס ----------
def _parse_tracks(payload: dict) -> list[dict]:
    tracks = []
    for item in _list(payload.get("tracks"), "tracks", MAX_TRACKS):
        item = _dict(item, "tracks")
        project = server.validate_project(item.get("project"))
        tracks.append({
            "project": project,
            "speaker": server.choice(item, "speaker", server.engine.VALID_SPEAKERS, ""),
            "volume": server.clamped(item, "volume", 1.0, 0.0, 2.0),
            "pan": server.clamped(item, "pan", 0.0, -1.0, 1.0),
            "delay": server.clamped(item, "delayMs", 0.0, 0.0, 200.0) / 1000.0,
        })
    return tracks


def _parse_accompaniment(value) -> dict | None:
    value = _dict(value, "accompaniment")
    if not value.get("instrument"):
        return None
    instrument = server.choice(value, "instrument", tuple(audio_mix.INSTRUMENTS), "harmonium")
    state = audio_mix.soundfont_status()
    if not state["soundfont"]:
        raise server.ApiError(state["reason"])
    items = []
    for chord in _list(value.get("chords"), "chords", MAX_CHORDS):
        chord = _dict(chord, "chords")
        start, length = server.number(chord.get("start"), "start"), server.number(chord.get("len"), "len")
        root = server.number(chord.get("root"), "root")
        if start < 0 or length <= 0 or start + length > server.MAX_SONG_SEC + 60 or root != int(root) or not 0 <= root <= 11:
            raise server.ApiError("אקורד לא תקין")
        items.append({
            "start": start, "len": length, "root": int(root),
            "beats": server.clamped(chord, "beats", 4, 1, 32),
            "quality": server.choice(chord, "quality", tuple(audio_mix.TRIADS), "maj"),
        })
    if not items:
        raise server.ApiError("אין אקורדים לליווי")
    kind = audio_mix.INSTRUMENTS[instrument][2]
    tonic = value.get("tonic")
    return {
        "instrument": instrument,
        "pattern": server.choice(value, "pattern", audio_mix.PATTERNS[kind], audio_mix.PATTERNS[kind][0]),
        "volume": server.clamped(value, "volume", 0.5, 0.0, 1.5),
        "tonic": None if tonic is None else int(server.number(tonic, "tonic")) % 12,
        "chords": items,
    }


def _parse_backing(value) -> dict | None:
    value = _dict(value, "backing")
    name = value.get("file")
    if not name:
        return None
    if not isinstance(name, str) or Path(name).name != name or not name.startswith("backing-"):
        raise server.ApiError("שם קובץ ליווי לא חוקי")
    path = server.OUT_DIR / name
    if not path.is_file():
        raise server.ApiError("קובץ הליווי לא נמצא, יש לבחור אותו שוב")
    return {
        "path": path,
        "offset": server.clamped(value, "offset", 0.0, -server.MAX_SONG_SEC, server.MAX_SONG_SEC),
        "volume": server.clamped(value, "volume", 0.6, 0.0, 1.5),
    }


def _backing_stem(backing: dict, duration: float) -> dict:
    """offset = השנייה בקובץ הליווי שמתאימה לתחילת הקטע (שלילי = הליווי נכנס מאוחר יותר)."""
    audio = audio_mix.load_audio(backing["path"])
    offset = int(round(backing["offset"] * audio_mix.SR))
    audio = audio[offset:] if offset > 0 else audio
    delay = -offset / audio_mix.SR if offset < 0 else 0.0
    keep = max(0, int((duration - delay + 0.4) * audio_mix.SR))
    audio = audio[:keep].copy()
    fade = min(len(audio), int(0.3 * audio_mix.SR))
    if fade:
        ramp = audio_mix.np.linspace(1.0, 0.0, fade)
        audio[-fade:] *= ramp if audio.ndim == 1 else ramp[:, None]
    return {"audio": audio, "volume": backing["volume"], "delay": delay, "wet": 0.0}


@bp.post("/api/voices/mix")
def mix():
    """שר כל קול בנפרד, מנגן את הליווי ומחבר לקובץ אחד (WAV, ובבקשה גם MP3)."""
    payload = server.json_body()
    tracks = _parse_tracks(payload)
    accompaniment = _parse_accompaniment(payload.get("accompaniment"))
    backing = _parse_backing(payload.get("backing"))
    if not tracks and not accompaniment:
        raise server.ApiError("אין מה לערבב: אין קול עם מילים ואין ליווי")
    out_format = server.choice(payload, "format", FORMATS, "wav")
    if out_format == "mp3" and not audio_mix.mp3_available():
        raise server.ApiError("אין אפשרות ליצור MP3 במחשב הזה (חסר ffmpeg)")
    duration = server.clamped(payload, "duration", 0.0, 0.0, server.MAX_SONG_SEC + 60)

    master = _dict(payload.get("master"), "master")
    lufs = master.get("loudness", -14)
    settings = {
        "reverb_amount": server.clamped(master, "reverb", 0.0, 0.0, 1.0),
        "low": server.clamped(master, "low", 0.0, -12.0, 12.0),
        "mid": server.clamped(master, "mid", 0.0, -12.0, 12.0),
        "high": server.clamped(master, "high", 0.0, -12.0, 12.0),
        "compression": server.clamped(master, "compress", 0.0, 0.0, 1.0),
        "target_lufs": None if lufs in ("off", None) else max(-30.0, min(-8.0, server.number(lufs, "loudness"))),
    }

    # אוקטבה אחת לכל הקולות (לפי המנגינה הראשית), כדי שההרמוניה לא תתהפך
    configs = []
    if tracks:
        lead = _notes(payload.get("leadNotes"))
        lead_notes = payload.get("leadNotes") if lead else None
        render = dict(_dict(payload.get("render"), "render"))
        if render.get("octaveShift") in (None, "", "auto") and lead_notes:
            render["octaveShift"] = server.auto_octave_shift(
                [{**n, "lyric": str(n.get("lyric") or "")} for n in lead_notes])
        base = server.parse_render_config(render, tracks[0]["project"]["notes"])
        configs = [dataclasses.replace(base, speaker=t["speaker"] or base.speaker) for t in tracks]

    def task(report):
        stems, warnings = [], []
        total = duration
        with tempfile.TemporaryDirectory(prefix="shira-stems-") as folder:
            for index, (track, config) in enumerate(zip(tracks, configs)):
                def sub(message, progress=None, index=index):
                    part = 0.0 if progress is None else progress
                    report(f"קול {index + 1}/{len(tracks)}: {message}", 0.85 * (index + part) / len(tracks))

                if server.render_lock.locked():
                    sub("ממתין לסיום רינדור קודם…")
                with server.render_lock:
                    result = server.engine.render_song_diffsinger(
                        track["project"], server.session_pool, Path(folder), config, sub)
                warnings += list(result.warnings or [])
                audio = audio_mix.load_audio(Path(folder) / result.filename)
                total = max(total, len(audio) / audio_mix.SR - 1.0)
                stems.append({"audio": audio, "volume": track["volume"], "pan": track["pan"],
                              "delay": track["delay"], "vocal": True})
        if accompaniment:
            report("מנגן את הליווי…", 0.86)
            total = max(total, max(c["start"] + c["len"] for c in accompaniment["chords"]))
            audio = audio_mix.render_accompaniment(
                accompaniment["chords"], accompaniment["instrument"], accompaniment["pattern"], total + 0.3,
                accompaniment["tonic"])
            stems.append({"audio": audio, "volume": accompaniment["volume"], "wet": 0.5})
        if backing:
            report("מוסיף את קובץ הליווי…", 0.9)
            stems.append(_backing_stem(backing, total))
        report("מערבב…", 0.93)
        stereo = audio_mix.mix(stems, total, **settings)
        server.OUT_DIR.mkdir(parents=True, exist_ok=True)
        name = f"mix-{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}"
        wav = server.OUT_DIR / f"{name}.wav"
        audio_mix.write_wav(wav, stereo)
        final = wav
        if out_format == "mp3":
            report("יוצר MP3…", 0.97)
            final = server.OUT_DIR / f"{name}.mp3"
            audio_mix.write_mp3(wav, final)
        return {"file": final.name, "wav": wav.name, "warnings": list(dict.fromkeys(warnings))}

    return jsonify(job=server.launch_job(task))
