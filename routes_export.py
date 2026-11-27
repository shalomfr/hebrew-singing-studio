# -*- coding: utf-8 -*-
"""ייצוא (תווים להדפסה, MusicXML, וידאו קריוקי) וספריית שירים, תבניות וגרסאות קודמות.

הספרייה נשמרת בתיקיית library ליד server.py (אפשר להחליף עם server.LIBRARY_DIR
או עם משתנה הסביבה SHIRA_LIBRARY_DIR).
"""
from __future__ import annotations

import html
import json
import math
import os
import re
import shutil
import subprocess
import tempfile
import threading
import uuid
import wave
from datetime import datetime
from pathlib import Path
from xml.sax.saxutils import escape as xml_escape

from flask import Blueprint, jsonify

import server

bp = Blueprint("export", __name__)

DIV = 8                      # יחידות לרבע (1 = אחד משלושים ושתיים)
MAX_BEATS = 20000
MAX_PROJECT_BYTES = 5 * 1024 * 1024
PHRASE_GAP_SEC = 0.65        # כמו בממשק: רווח ארוך פותח שורה חדשה
KINDS = ("songs", "templates", "history")
HISTORY_KEEP = {"auto": 150, "safety": 100}
SAFETY_REASONS = ("clear", "replace", "restore", "overwrite")
ID_RE = re.compile(r"^[0-9a-f][0-9a-f-]{7,40}$")
MARKS_RE = re.compile("[֑-ׇֽֿׁׂׅׄ]")
CONTROL_RE = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f￾￿\ud800-\udfff]")
_lock = threading.Lock()


# ====================================================================
# קריאת הפרויקט
# ====================================================================
def clean_text(value, limit: int = 200) -> str:
    if not isinstance(value, str):
        return ""
    return CONTROL_RE.sub("", value).replace("\r", " ").replace("\n", " ").strip()[:limit]


def read_project(project) -> dict:
    """הופך פרויקט (כמו ב-serialize) לערוצים, מפת קצב ומשקלים נקיים."""
    if not isinstance(project, dict) or not isinstance(project.get("notes"), list):
        raise server.ApiError("קובץ הפרויקט לא תקין")
    raw_tracks = project.get("tracks") if isinstance(project.get("tracks"), list) else []
    sources = [(raw_tracks[0] if raw_tracks else {}, project["notes"])]
    sources += [(t, t.get("notes") if isinstance(t, dict) else []) for t in raw_tracks[1:]]
    total = 0
    tracks = []
    for index, (meta, notes) in enumerate(sources):
        notes = notes if isinstance(notes, list) else []
        total += len(notes)
        if total > server.MAX_NOTES:
            raise server.ApiError(f"יותר מדי תווים (עד {server.MAX_NOTES})")
        clean = []
        for note in notes:
            if not isinstance(note, dict):
                raise server.ApiError("תו לא תקין בפרויקט")
            start = server.number(note.get("start"), "start")
            length = server.number(note.get("len"), "len")
            pitch = int(round(server.number(note.get("pitch"), "pitch")))
            if start < 0 or length <= 0 or start + length > MAX_BEATS or not 0 <= pitch <= 127:
                raise server.ApiError("תו עם התחלה, אורך או גובה מחוץ לטווח")
            if note.get("muted"):       # תו מושתק לא מושר ולכן לא מודפס ולא נצבע
                continue
            clean.append({
                "start": start, "len": length, "pitch": pitch,
                "lyric": clean_text(note.get("lyric")),
                "wordEnd": note.get("wordEnd"), "lineStart": bool(note.get("lineStart")),
            })
        clean.sort(key=lambda n: (n["start"], n["pitch"]))
        name = clean_text(meta.get("name") if isinstance(meta, dict) else "", 60)
        tracks.append({"name": name or f"ערוץ {index + 1}", "notes": clean})

    tempo = project.get("tempo")
    tempo = 100.0 if tempo is None else server.number(tempo, "tempo")
    tempo = max(20.0, min(400.0, tempo))
    tempo_map = [(0.0, tempo)]
    for item in project.get("tempoMap") or []:
        if isinstance(item, dict) and item.get("beat"):
            beat = server.number(item.get("beat"), "beat")
            if beat > 0:
                tempo_map.append((beat, max(20.0, min(400.0, server.number(item.get("bpm"), "bpm")))))
    tempo_map.sort()
    sigs = {0: (4, 4)}
    for item in project.get("timeSigs") or []:
        if not isinstance(item, dict):
            continue
        bar, num, den = item.get("bar"), item.get("num"), item.get("den")
        if isinstance(bar, int) and 0 <= bar <= 2000 and isinstance(num, int) and 1 <= num <= 32 and den in (1, 2, 4, 8, 16):
            sigs[bar] = (num, den)
    active = project.get("activeTrack")
    active = active if isinstance(active, int) and 0 <= active < len(tracks) else 0
    return {"tracks": tracks, "tempoMap": tempo_map, "sigs": sorted(sigs.items()), "active": active, "tempo": tempo}


def beat_to_sec(tempo_map, beat: float) -> float:
    sec = 0.0
    for index, (start, bpm) in enumerate(tempo_map):
        if beat <= start:
            break
        end = tempo_map[index + 1][0] if index + 1 < len(tempo_map) else math.inf
        sec += (min(beat, end) - start) * 60.0 / bpm
    return sec


def is_head(note) -> bool:
    return note["lyric"] not in ("", "-")


def split_lines(notes, tempo_map) -> list[list[dict]]:
    """שורות שיר: סימון שורה חדשה מהטקסט, או רווח ארוך בין תווים."""
    lines: list[list[dict]] = []
    previous_end = None
    for note in notes:
        gap = previous_end is not None and (
            beat_to_sec(tempo_map, note["start"]) - beat_to_sec(tempo_map, previous_end) > PHRASE_GAP_SEC)
        if previous_end is None or gap or note["lineStart"]:
            lines.append([])
        lines[-1].append(note)
        previous_end = note["start"] + note["len"]
    return lines


def annotate_syllables(notes, tempo_map) -> None:
    """מוסיף לכל תו: syllabic (למילה) ו-extend (ההברה נמשכת על התו הבא)."""
    for line in split_lines(notes, tempo_map):
        open_word = False
        last_head = None
        for note in line:
            note["syllabic"] = None
            note["melisma"] = note["lyric"] == "-" and last_head is not None
            if note["melisma"]:
                last_head["extend"] = True
                continue
            if not is_head(note):
                last_head = None
                continue
            closes = note["wordEnd"] is not False
            note["syllabic"] = ("end" if closes else "middle") if open_word else ("single" if closes else "begin")
            note["extend"] = False
            open_word = not closes
            last_head = note
        if open_word and last_head is not None:       # מילה שנקטעה בסוף שורה
            last_head["syllabic"] = "single" if last_head["syllabic"] == "begin" else "end"


def shown_lyric(text: str, niqqud: bool) -> str:
    if text in ("", "-"):
        return ""
    if text.startswith("["):
        return text.strip("[]")
    return text if niqqud else MARKS_RE.sub("", text)


def lyrics_text(notes, tempo_map, niqqud: bool = True) -> list[str]:
    """המילים כטקסט קריא, שורה לכל משפט."""
    out = []
    for line in split_lines(notes, tempo_map):
        text, glue = "", False
        for note in line:
            if not is_head(note):
                continue
            syllable = shown_lyric(note["lyric"], niqqud)
            text += syllable if glue else (" " if text else "") + syllable
            glue = note["wordEnd"] is False
        if text:
            out.append(text)
    return out


# ====================================================================
# מודל תווים: תיבות, פירוק לערכי תווים, סולם
# ====================================================================
VALUES = [(48, "whole", 1), (32, "whole", 0), (24, "half", 1), (16, "half", 0), (12, "quarter", 1), (8, "quarter", 0),
          (6, "eighth", 1), (4, "eighth", 0), (3, "16th", 1), (2, "16th", 0), (1, "32nd", 0)]
STEPS = "CDEFGAB"
BASE = (0, 2, 4, 5, 7, 9, 11)
SHARP_ORDER = "FCGDAEB"


def monophonic(notes) -> tuple[list[dict], list[str]]:
    """מיישר לרשת של 1/32 ומונע חפיפות (תווים כתובים בקול אחד)."""
    out: list[dict] = []
    moved = dropped = 0
    for note in notes:
        start = round(note["start"] * DIV)
        end = max(start + 1, round((note["start"] + note["len"]) * DIV))
        if abs(start - note["start"] * DIV) > 0.05 or abs(end - (note["start"] + note["len"]) * DIV) > 0.05:
            moved += 1
        item = dict(note, a=start, b=end)
        if out and start <= out[-1]["a"]:
            dropped += 1
            if is_head(item) or not is_head(out[-1]):
                item["lineStart"] = item["lineStart"] or out[-1]["lineStart"]
                out[-1] = item
            continue
        if out and out[-1]["b"] > start:
            out[-1]["b"] = start
        out.append(item)
    warnings = []
    if moved:
        warnings.append(f"{moved} תווים יושרו לרשת של תו ‎1/32 כדי שאפשר יהיה לכתוב אותם")
    if dropped:
        warnings.append(f"{dropped} תווים שמתחילים יחד עם תו אחר לא נכתבו (קול אחד בכל ערוץ)")
    return out, warnings


def measure_list(sigs, end: int) -> list[dict]:
    """תיבות עד לסוף השיר: {start, len, sig, changed}."""
    measures = []
    position, bar, current = 0, 0, None
    table = dict(sigs)
    sig = table[0]
    while position < end or not measures:
        sig = table.get(bar, sig)
        length = sig[0] * 4 * DIV // sig[1]
        measures.append({"start": position, "len": length, "sig": sig, "changed": sig != current, "events": []})
        current = sig
        position += length
        bar += 1
    return measures


def beat_unit(sig) -> int:
    num, den = sig
    if den == 8 and num % 3 == 0:
        return DIV * 3 // 2
    return DIV


def split_value(position: int, duration: int, unit: int) -> list[tuple[int, str, int]]:
    """מפרק משך לערכים כתובים, עם עדיפות לגבולות הפעימה. position יחסית לתיבה."""
    parts = []
    while duration > 0:
        room = duration
        offset = position % unit
        # תו שמתחיל באמצע פעימה נחתך בגבול שלה, חוץ מסינקופה פשוטה של רבע
        if offset and duration > unit - offset and not (unit == DIV and offset == DIV // 2 and duration == DIV):
            room = unit - offset
        value = next(v for v in VALUES if v[0] <= room)
        parts.append(value)
        position += value[0]
        duration -= value[0]
    return parts


def build_measures(notes, measures) -> None:
    """ממלא כל תיבה באירועים: תווים (עם קשתות חיבור) והפסקות."""
    index = 0
    for measure in measures:
        start, end = measure["start"], measure["start"] + measure["len"]
        unit = beat_unit(measure["sig"])
        position = start
        while index < len(notes) and notes[index]["b"] <= start:
            index += 1
        k = index

        def add(note, duration):
            nonlocal position
            if note is None and position == start and duration == measure["len"]:
                measure["events"].append({"note": None, "dur": duration, "type": "whole", "dots": 0, "full": True,
                                          "pos": 0, "tieStart": False, "tieStop": False})
                position += duration
                return
            done = 0
            for value, kind, dots in split_value(position - start, duration, unit):
                event = {"note": note, "dur": value, "type": kind, "dots": dots, "full": False, "pos": position - start,
                         "tieStart": False, "tieStop": False}
                if note is not None:
                    event["tieStop"] = position > note["a"]
                    event["tieStart"] = position + value < note["b"]
                measure["events"].append(event)
                position += value
                done += value

        while k < len(notes) and notes[k]["a"] < end:
            note = notes[k]
            if note["a"] > position:
                add(None, note["a"] - position)
            upto = min(note["b"], end)
            if upto > position:
                add(note, upto - position)
            k += 1
        if position < end:
            add(None, end - position)


def key_alters(fifths: int) -> dict[str, int]:
    alters = {step: 0 for step in STEPS}
    if fifths > 0:
        for step in SHARP_ORDER[:fifths]:
            alters[step] = 1
    else:
        for step in SHARP_ORDER[::-1][:-fifths]:
            alters[step] = -1
    return alters


def guess_fifths(notes) -> int:
    """סימני היתק שבהם הכי מעט תווים (לפי משך) יוצאים מהסולם."""
    weight = [0.0] * 12
    for note in notes:
        weight[note["pitch"] % 12] += note["len"]
    if not any(weight):
        return 0

    def cost(fifths):
        scale = {(BASE[STEPS.index(s)] + a) % 12 for s, a in key_alters(fifths).items()}
        return round(sum(w for pc, w in enumerate(weight) if pc not in scale), 6)

    return min(range(-6, 7), key=lambda f: (cost(f), abs(f), f > 0))


def spell(pitch: int, fifths: int) -> tuple[str, int, int]:
    """(שם הצליל, היתק, אוקטבה) לפי הסולם."""
    alters = key_alters(fifths)
    pc = pitch % 12
    for index, step in enumerate(STEPS):
        if (BASE[index] + alters[step]) % 12 == pc:
            return step, alters[step], (pitch - alters[step]) // 12 - 1
    for alter in (0, 1 if fifths >= 0 else -1):
        for index, step in enumerate(STEPS):
            if (BASE[index] + alter) % 12 == pc:
                return step, alter, (pitch - alter) // 12 - 1
    raise ValueError(pitch)


def pick_clef(choice_value: str, notes) -> str:
    if choice_value != "auto":
        return choice_value
    pitches = sorted(n["pitch"] for n in notes)
    if not pitches:
        return "treble"
    median = pitches[len(pitches) // 2]
    if median < 50:
        return "bass"
    return "treble8" if median < 60 else "treble"


def read_options(payload: dict) -> dict:
    key = payload.get("key")
    if key in (None, "", "auto"):
        fifths = None
    else:
        fifths = int(max(-7, min(7, server.number(key, "key"))))
    niqqud = payload.get("niqqud", True)
    return {
        "title": clean_text(payload.get("title"), 120) or "שיר",
        "credit": clean_text(payload.get("credit"), 160),
        "fifths": fifths,
        "clef": server.choice(payload, "clef", ("auto", "treble", "treble8", "bass"), "auto"),
        "niqqud": bool(niqqud),
    }


def prepare_part(track, song, options) -> dict:
    notes, warnings = monophonic(track["notes"])
    annotate_syllables(notes, song["tempoMap"])
    return {
        "name": track["name"], "notes": notes, "warnings": warnings,
        "fifths": options["fifths"] if options["fifths"] is not None else guess_fifths(track["notes"]),
        "clef": pick_clef(options["clef"], track["notes"]),
    }


# ====================================================================
# MusicXML
# ====================================================================
ACCIDENTAL_NAMES = {-1: "flat", 0: "natural", 1: "sharp"}


def beam_groups(events, unit: int) -> list[list[int]]:
    """קבוצות של שמיניות וקצרים מהן באותה פעימה (לקורות)."""
    groups, current, beat = [], [], None
    for i, event in enumerate(events):
        short = event["note"] is not None and event["type"] in ("eighth", "16th", "32nd")
        this_beat = event["pos"] // unit
        if short and current and this_beat == beat:
            current.append(i)
            continue
        if len(current) > 1:
            groups.append(current)
        current, beat = ([i], this_beat) if short else ([], None)
    if len(current) > 1:
        groups.append(current)
    return groups


def musicxml(song: dict, options: dict) -> tuple[str, list[str]]:
    used = [t for i, t in enumerate(song["tracks"]) if i == 0 or t["notes"]]
    parts = [prepare_part(t, song, options) for t in used]
    end = max([n["b"] for p in parts for n in p["notes"]] or [0])
    warnings = [w for p in parts for w in p["warnings"]]
    out = [
        '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
        '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" '
        '"http://www.musicxml.org/dtds/partwise.dtd">',
        '<score-partwise version="3.1">',
        f'<work><work-title>{xml_escape(options["title"])}</work-title></work>',
        '<identification>',
    ]
    if options["credit"]:
        out.append(f'<creator type="composer">{xml_escape(options["credit"])}</creator>')
    out.append('<encoding><software>כלי שירה</software></encoding></identification><part-list>')
    for i, part in enumerate(parts, 1):
        out.append(f'<score-part id="P{i}"><part-name>{xml_escape(part["name"])}</part-name></score-part>')
    out.append('</part-list>')

    for i, part in enumerate(parts, 1):
        measures = measure_list(song["sigs"], end)
        build_measures(part["notes"], measures)
        out.append(f'<part id="P{i}">')
        tempos = [(round(beat * DIV), bpm) for beat, bpm in song["tempoMap"]]
        for number, measure in enumerate(measures, 1):
            out.append(f'<measure number="{number}">')
            if number == 1 or measure["changed"]:
                out.append('<attributes>')
                if number == 1:
                    out.append(f'<divisions>{DIV}</divisions><key><fifths>{part["fifths"]}</fifths></key>')
                out.append(f'<time><beats>{measure["sig"][0]}</beats><beat-type>{measure["sig"][1]}</beat-type></time>')
                if number == 1:
                    if part["clef"] == "bass":
                        out.append('<clef><sign>F</sign><line>4</line></clef>')
                    else:
                        octave = '<clef-octave-change>-1</clef-octave-change>' if part["clef"] == "treble8" else ''
                        out.append(f'<clef><sign>G</sign><line>2</line>{octave}</clef>')
                out.append('</attributes>')
            if i == 1:
                for at, bpm in tempos:
                    if measure["start"] <= at < measure["start"] + measure["len"]:
                        offset = at - measure["start"]
                        out.append(
                            '<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>'
                            f'<per-minute>{bpm:g}</per-minute></metronome></direction-type>'
                            + (f'<offset>{offset}</offset>' if offset else '')
                            + f'<sound tempo="{bpm:g}"/></direction>')
            state: dict[tuple[str, int], int] = {}
            alters = key_alters(part["fifths"])
            beams: dict[int, str] = {}
            for group in beam_groups(measure["events"], beat_unit(measure["sig"])):
                for k, index in enumerate(group):
                    beams[index] = "begin" if k == 0 else "end" if k == len(group) - 1 else "continue"
            for index, event in enumerate(measure["events"]):
                note = event["note"]
                out.append('<note>')
                accidental = None
                if note is None:
                    out.append('<rest measure="yes"/>' if event["full"] else '<rest/>')
                else:
                    step, alter, octave = spell(note["pitch"], part["fifths"])
                    out.append(f'<pitch><step>{step}</step>' + (f'<alter>{alter}</alter>' if alter else '')
                               + f'<octave>{octave}</octave></pitch>')
                    if not event["tieStop"]:
                        if state.get((step, octave), alters[step]) != alter:
                            accidental = ACCIDENTAL_NAMES[alter]
                        state[(step, octave)] = alter
                out.append(f'<duration>{event["dur"]}</duration>')
                if event["tieStop"]:
                    out.append('<tie type="stop"/>')
                if event["tieStart"]:
                    out.append('<tie type="start"/>')
                out.append('<voice>1</voice>')
                if not event["full"]:
                    out.append(f'<type>{event["type"]}</type>' + '<dot/>' * event["dots"])
                if accidental:
                    out.append(f'<accidental>{accidental}</accidental>')
                if index in beams:
                    out.append(f'<beam number="1">{beams[index]}</beam>')
                if event["tieStart"] or event["tieStop"]:
                    out.append('<notations>' + ('<tied type="stop"/>' if event["tieStop"] else '')
                               + ('<tied type="start"/>' if event["tieStart"] else '') + '</notations>')
                if note is not None and not event["tieStop"] and note.get("syllabic"):
                    text = xml_escape(shown_lyric(note["lyric"], options["niqqud"]))
                    out.append(f'<lyric number="1"><syllabic>{note["syllabic"]}</syllabic><text>{text}</text>'
                               + ('<extend/>' if note.get("extend") else '') + '</lyric>')
                out.append('</note>')
            if number == len(measures):
                out.append('<barline location="right"><bar-style>light-heavy</bar-style></barline>')
            out.append('</measure>')
        out.append('</part>')
    out.append('</score-partwise>')
    return "\n".join(out), list(dict.fromkeys(warnings))


# ====================================================================
# דף תווים להדפסה (SVG בתוך HTML)
# ====================================================================
WIDTH = 860
GAP = 10                 # מרחק בין קווי חמשה
HALF = GAP / 2
CLEF_BOTTOM = {"treble": 30, "treble8": 30, "bass": 18}     # מדרגה דיאטונית של הקו התחתון
KEY_STEPS = {"sharp": (8, 5, 9, 6, 3, 7, 4), "flat": (4, 7, 3, 6, 2, 5, 1)}   # מקום על החמשה (חצאי רווח)
MUSIC_FONT = "'Segoe UI Symbol','Noto Music','Bravura Text',serif"
TEXT_FONT = "'David','Times New Roman','Segoe UI',serif"
LYRIC_SIZE = 19
ACC_GLYPH = {-1: "♭", 0: "♮", 1: "♯"}


def text_width(text: str, size: float) -> float:
    return len(MARKS_RE.sub("", text)) * size * 0.58


def svg_text(x, y, text, size, anchor="middle", family=TEXT_FONT, extra="") -> str:
    return (f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" text-anchor="{anchor}" '
            f'font-family="{family}" {extra}>{html.escape(text)}</text>')


def line(x1, y1, x2, y2, width=1.0) -> str:
    return f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="#000" stroke-width="{width}"/>'


def layout_measure(measure, part, options) -> None:
    """מחשב לכל אירוע: מקום על החמשה, סימן היתק ורוחב נדרש."""
    state: dict[tuple[str, int], int] = {}
    alters = key_alters(part["fifths"])
    shift = 7 if part["clef"] == "treble8" else 0
    for event in measure["events"]:
        note = event["note"]
        event["acc"] = None
        event["text"] = ""
        if note is not None:
            step, alter, octave = spell(note["pitch"], part["fifths"])
            event["place"] = octave * 7 + STEPS.index(step) + shift - CLEF_BOTTOM[part["clef"]]
            if not event["tieStop"]:
                if state.get((step, octave), alters[step]) != alter:
                    event["acc"] = ACC_GLYPH[alter]
                state[(step, octave)] = alter
                event["text"] = shown_lyric(note["lyric"], options["niqqud"])
        width = 24 + 11 * math.log2(event["dur"]) if event["dur"] > 1 else 22
        if event["text"]:
            hyphen = 10 if note.get("syllabic") in ("begin", "middle") else 5
            width = max(width, text_width(event["text"], LYRIC_SIZE) + hyphen)
        event["lead"] = 11 if event["acc"] else 0
        event["width"] = width + event["lead"] + (5 if event["dots"] else 0)
    measure["width"] = sum(e["width"] for e in measure["events"]) + 14


def header_width(fifths: int, with_time: bool) -> float:
    return 44 + abs(fifths) * 11 + (28 if with_time else 0) + 6


def break_systems(measures, fifths: int) -> list[list[int]]:
    systems, current, used = [], [], 0.0
    for index, measure in enumerate(measures):
        extra = 28 if measure["changed"] and current else 0
        need = measure["width"] + extra
        if current and used + need > WIDTH - 4:
            systems.append(current)
            current, used = [], 0.0
            need = measure["width"]
        if not current:
            used = header_width(fifths, measure["changed"])
        current.append(index)
        used += need
    systems.append(current)
    return systems


def draw_notes(events, bottom: float, unit: int) -> list[str]:
    """ראשי תווים, גבעולים, קורות, דגלים, נקודות, היתקים והפסקות של תיבה אחת."""
    out = []
    y_of = lambda place: bottom - place * HALF
    groups = beam_groups(events, unit)
    beamed = {i: g for g in groups for i in g}
    stems = {}
    for i, event in enumerate(events):
        x = event["x"]
        if event["note"] is None:
            out.append(draw_rest(event, x, bottom))
            continue
        place, y = event["place"], y_of(event["place"])
        for ledger in range(-2, place - 1, -2):
            out.append(line(x - 9, y_of(ledger), x + 9, y_of(ledger)))
        for ledger in range(10, place + 1, 2):
            out.append(line(x - 9, y_of(ledger), x + 9, y_of(ledger)))
        hollow = event["type"] in ("whole", "half")
        fill = 'fill="#fff" stroke="#000" stroke-width="1.8"' if hollow else 'fill="#000"'
        out.append(f'<ellipse class="head" cx="{x:.1f}" cy="{y:.1f}" rx="6" ry="4.4" transform="rotate(-20 {x:.1f} {y:.1f})" {fill}/>')
        if event["acc"]:
            out.append(svg_text(x - 13, y + 5, event["acc"], 17, family=MUSIC_FONT))
        for dot in range(event["dots"]):
            out.append(f'<circle cx="{x + 11 + dot * 5:.1f}" cy="{y - (HALF if place % 2 == 0 else 0):.1f}" r="1.8"/>')
        if event["type"] != "whole":
            group = beamed.get(i)
            places = [events[j]["place"] for j in group] if group else [place]
            up = (max(places) + min(places)) / 2 < 4
            sx = x + 5.4 if up else x - 5.4
            stems[i] = (sx, y, up)
    for group in groups:
        if any(i not in stems for i in group):
            continue
        up = stems[group[0]][2]
        tip = (min(stems[i][1] for i in group) - 32) if up else (max(stems[i][1] for i in group) + 32)
        for i in group:
            sx, y, _ = stems[i]
            out.append(line(sx, y, sx, tip, 1.3))
        levels = {"eighth": 1, "16th": 2, "32nd": 3}
        for level in range(1, 4):
            by = tip + (level - 1) * 6 * (1 if up else -1)
            for k, i in enumerate(group):
                if levels[events[i]["type"]] < level:
                    continue
                if k + 1 < len(group) and levels[events[group[k + 1]]["type"]] >= level:
                    out.append(line(stems[i][0], by, stems[group[k + 1]][0], by, 3.6))
                elif not (k and levels[events[group[k - 1]]["type"]] >= level):
                    out.append(line(stems[i][0], by, stems[i][0] + (8 if k == 0 else -8), by, 3.6))
    for i, (sx, y, up) in stems.items():
        if i in beamed:
            continue
        tip = y - 32 if up else y + 32
        out.append(line(sx, y, sx, tip, 1.3))
        flags = {"eighth": 1, "16th": 2, "32nd": 3}.get(events[i]["type"], 0)
        sign = 1 if up else -1
        for f in range(flags):
            fy = tip + f * 7 * sign
            out.append(f'<path d="M{sx:.1f} {fy:.1f} q 1 {8 * sign} 8 {12 * sign} q 4 {5 * sign} 1 {11 * sign}" '
                       'fill="none" stroke="#000" stroke-width="1.8"/>')
    return out


def draw_rest(event, x: float, bottom: float) -> str:
    middle = bottom - 2 * GAP
    kind = event["type"]
    if kind == "whole":
        mark = f'<rect class="rest" x="{x - 7:.1f}" y="{middle - GAP:.1f}" width="14" height="5"/>'
    elif kind == "half":
        mark = f'<rect class="rest" x="{x - 7:.1f}" y="{middle - 5:.1f}" width="14" height="5"/>'
    elif kind == "quarter":
        mark = (f'<path class="rest" d="M{x - 3:.1f} {middle - 15:.1f} l7 9 q-6 6 1 13 q-9 -3 -8 3 q0 3 5 7 '
                f'q-10 -4 -9 -9 q1 -5 7 -3 l-6 -8 q7 -6 3 -12 z"/>')
    else:
        count = {"eighth": 1, "16th": 2, "32nd": 3}[kind]
        mark = f'<g class="rest">{line(x + 4, middle - 8, x - 2, middle + 12, 1.5)}'
        for k in range(count):
            y = middle - 6 + k * 7
            mark += (f'<circle cx="{x - 4 - k * 1.8:.1f}" cy="{y:.1f}" r="2.6"/>'
                     f'<path d="M{x - 4 - k * 1.8:.1f} {y + 2:.1f} q 5 2 {8 - k * 0.5:.1f} -4" fill="none" stroke="#000" stroke-width="1.3"/>')
        mark += "</g>"
    if event["dots"]:
        mark += f'<circle cx="{x + 10:.1f}" cy="{middle - HALF:.1f}" r="1.8"/>'
    return mark


def draw_system(measures, indexes, part, tempo_map, last: bool) -> str:
    fifths, clef = part["fifths"], part["clef"]
    chosen = [measures[i] for i in indexes]
    header = header_width(fifths, chosen[0]["changed"])
    natural = sum(m["width"] + (28 if m["changed"] and k else 0) for k, m in enumerate(chosen))
    room = WIDTH - 4 - header
    stretch = room / natural if natural else 1.0
    if last and stretch > 1.35:
        stretch = 1.35

    # מקומות אופקיים
    x = header
    for k, measure in enumerate(chosen):
        measure["x0"] = x
        if measure["changed"] and k:
            x += 28 * min(1.0, stretch)
        cursor = x + 7 * stretch
        for event in measure["events"]:
            if event["full"]:
                event["x"] = x + measure["width"] * stretch / 2
            else:
                event["x"] = cursor + (event["lead"] + event["width"] / 2 - event["lead"] / 2) * stretch
            cursor += event["width"] * stretch
        x += measure["width"] * stretch
        measure["x1"] = x
    right = x

    notes = [e for m in chosen for e in m["events"] if e["note"] is not None]
    top_place = max([e["place"] for e in notes] + [8])
    low_place = min([e["place"] for e in notes] + [0])
    top = max(34.0, (top_place - 8) * HALF + 44)
    bottom = top + 4 * GAP
    lyric_y = bottom + max(34.0, -low_place * HALF + 40)
    height = lyric_y + 14

    out = [line(2, bottom - k * GAP, right, bottom - k * GAP, 0.8) for k in range(5)]
    if clef == "bass":
        out.append(svg_text(22, top + 28, "\U0001D122", 38, family=MUSIC_FONT))
    else:
        out.append(svg_text(22, bottom + 5, "\U0001D11E", 50, family=MUSIC_FONT))
        if clef == "treble8":
            out.append(svg_text(22, bottom + 24, "8", 13))
    kind = "sharp" if fifths > 0 else "flat"
    for k in range(abs(fifths)):
        place = KEY_STEPS[kind][k] - (2 if clef == "bass" else 0)
        out.append(svg_text(46 + k * 11, bottom - place * HALF + 5, "♯" if fifths > 0 else "♭", 18, family=MUSIC_FONT))

    def time_sig(at, sig):
        bold = 'font-weight="700"'
        return (svg_text(at, top + 18, str(sig[0]), 22, extra=bold) + svg_text(at, top + 38, str(sig[1]), 22, extra=bold))

    if chosen[0]["changed"]:
        out.append(time_sig(header - 18, chosen[0]["sig"]))
    out.append(svg_text(2, top - 12, str(indexes[0] + 1), 11, anchor="start"))

    tempo_marks = [(round(beat * DIV), bpm) for beat, bpm in tempo_map]
    for k, measure in enumerate(chosen):
        if measure["changed"] and k:
            out.append(time_sig(measure["x0"] + 12, measure["sig"]))
        for at, bpm in tempo_marks:
            if measure["start"] <= at < measure["start"] + measure["len"]:
                out.append(svg_text(measure["x0"] + 6, top - 20, f"♩ = {bpm:g}", 14, anchor="start", family=MUSIC_FONT))
        out += draw_notes(measure["events"], bottom, beat_unit(measure["sig"]))
        out.append(line(measure["x1"], top, measure["x1"], bottom, 1))
    if last:
        out.append(line(right - 5, top, right - 5, bottom, 1))
        out.append(line(right - 1, top, right - 1, bottom, 3.5))

    # קשתות חיבור, מקפים בין הברות וקו המשך של הברה
    events = [e for m in chosen for e in m["events"]]
    for i, event in enumerate(events):
        note = event["note"]
        if note is None:
            continue
        y = bottom - event["place"] * HALF
        below = event["place"] < 4
        sign = 1 if below else -1
        if event["tieStop"] and i == 0:
            out.append(tie(header - 4, event["x"] - 7, y + 7 * sign, sign))
        if event["tieStart"]:
            end = events[i + 1]["x"] - 6 if i + 1 < len(events) else right - 2
            out.append(tie(event["x"] + 6, end, y + 7 * sign, sign))
        if not event["text"]:
            continue
        out.append(svg_text(event["x"], lyric_y, event["text"], LYRIC_SIZE, extra='direction="rtl" class="lyric"'))
        after = [e for e in events[i + 1:] if e["note"] is not None]
        if note.get("syllabic") in ("begin", "middle"):
            following = next((e for e in after if e["text"]), None)
            half = text_width(event["text"], LYRIC_SIZE) / 2
            end = following["x"] - text_width(following["text"], LYRIC_SIZE) / 2 if following else right
            out.append(svg_text((event["x"] + half + end) / 2, lyric_y - 2, "-", LYRIC_SIZE))
        if note.get("extend"):
            reach = event["x"]
            for e in after:
                if not (e["note"] is note or e["note"]["lyric"] == "-"):
                    break
                reach = e["x"]
            start = event["x"] + text_width(event["text"], LYRIC_SIZE) / 2 + 3
            if reach > start:
                out.append(line(start, lyric_y + 2, reach + 5, lyric_y + 2, 0.9))
    return (f'<svg class="system" viewBox="0 0 {max(WIDTH, right + 2):.0f} {height:.0f}" '
            f'xmlns="http://www.w3.org/2000/svg" direction="ltr">{"".join(out)}</svg>')


def tie(x1: float, x2: float, y: float, sign: int) -> str:
    mid = (x1 + x2) / 2
    return (f'<path class="tie" d="M{x1:.1f} {y:.1f} Q{mid:.1f} {y + 9 * sign:.1f} {x2:.1f} {y:.1f} '
            f'Q{mid:.1f} {y + 6 * sign:.1f} {x1:.1f} {y:.1f} z" fill="#000"/>')


SHEET_CSS = """
@page { size: A4; margin: 12mm 11mm; }
body { margin: 0; background: #fff; color: #000; font-family: 'David','Times New Roman','Segoe UI',serif; }
main { max-width: 190mm; margin: 0 auto; padding: 8mm 4mm; }
h1 { text-align: center; margin: 0 0 2mm; font-size: 22pt; }
.credit { text-align: center; margin: 0 0 4mm; font-size: 12pt; }
svg.system { display: block; width: 100%; height: auto; margin-bottom: 3mm; break-inside: avoid; page-break-inside: avoid; }
.words { margin-top: 7mm; text-align: center; font-size: 15pt; line-height: 1.8; break-inside: avoid-page; }
@media print { main { padding: 0; max-width: none; } }
"""


def sheet_html(song: dict, options: dict) -> tuple[str, list[str]]:
    track = song["tracks"][song["active"]]
    if not track["notes"]:
        raise server.ApiError("אין עדיין לבנים להדפיס")
    part = prepare_part(track, song, options)
    measures = measure_list(song["sigs"], max(n["b"] for n in part["notes"]))
    build_measures(part["notes"], measures)
    for measure in measures:
        layout_measure(measure, part, options)
    systems = break_systems(measures, part["fifths"])
    body = [draw_system(measures, s, part, song["tempoMap"], i == len(systems) - 1) for i, s in enumerate(systems)]
    words = "".join(f"<div>{html.escape(t)}</div>" for t in lyrics_text(part["notes"], song["tempoMap"], options["niqqud"]))
    title = html.escape(options["title"])
    credit = f'<p class="credit">{html.escape(options["credit"])}</p>' if options["credit"] else ""
    page = (f'<!doctype html>\n<html lang="he" dir="rtl"><head><meta charset="utf-8"><title>{title}</title>'
            f"<style>{SHEET_CSS}</style></head><body><main><h1>{title}</h1>{credit}"
            f'{"".join(body)}<div class="words">{words}</div></main></body></html>')
    return page, part["warnings"]


# ====================================================================
# וידאו קריוקי (ffmpeg + כתוביות ASS)
# ====================================================================
def ass_time(sec: float) -> str:
    cs = max(0, round(sec * 100))
    return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


def ass_safe(text: str) -> str:
    return re.sub(r"[{}\\]", "", text)


def karaoke_lines(song: dict, offset_sec: float, niqqud: bool) -> list[list[tuple[float, float, str, bool]]]:
    """שורות של (התחלה, סוף, הברה, מתחילה מילה) בשניות של קובץ השמע."""
    notes = song["tracks"][song["active"]]["notes"]
    tempo_map = song["tempoMap"]
    lines = []
    for group in split_lines(notes, tempo_map):
        syllables: list[list] = []
        word_open = False
        for note in group:
            start = beat_to_sec(tempo_map, note["start"]) - offset_sec
            end = beat_to_sec(tempo_map, note["start"] + note["len"]) - offset_sec
            if note["lyric"] == "-" and syllables:
                syllables[-1][1] = max(syllables[-1][1], end)
            elif is_head(note):
                syllables.append([start, end, ass_safe(shown_lyric(note["lyric"], niqqud)), not word_open])
                word_open = note["wordEnd"] is False
        syllables = [tuple([max(0.0, s[0]), s[1], s[2], s[3]]) for s in syllables if s[1] > 0]
        if syllables:
            lines.append(syllables)
    return lines


def karaoke_ass(song: dict, title: str, offset_sec: float = 0.0, niqqud: bool = True) -> str:
    lines = karaoke_lines(song, offset_sec, niqqud)
    if not lines:
        raise server.ApiError("אין מילים על הלבנים — אין מה להציג בקריוקי")
    head = [
        "[Script Info]", "ScriptType: v4.00+", "PlayResX: 1280", "PlayResY: 720", "WrapStyle: 0",
        "ScaledBorderAndShadow: yes", "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
        "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, "
        "MarginV, Encoding",
        "Style: Now,Arial,76,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,1,0,0,0,100,100,0,0,1,3,0,5,60,60,0,-1",
        "Style: Next,Arial,48,&H00A29A90,&H00A29A90,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,60,60,120,-1",
        "Style: Title,Arial,38,&H0054B4FF,&H0054B4FF,&H00000000,&H00000000,1,0,0,0,100,100,0,0,1,2,0,8,60,60,40,-1",
        "", "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    events: list[str] = []

    def add(start, end, style, text):
        if end - start >= 0.01:
            events.append(f"Dialogue: 0,{ass_time(start)},{ass_time(end)},{style},,0,0,0,,{text}")

    def render(syllables, sung: int) -> str:
        # צבע לכל הברה; בלי תגי \k כי הם ממלאים משמאל לימין
        out = ""
        for i, (_, _, text, new_word) in enumerate(syllables):
            colour = "&H33D7FF&" if i < sung else "&HFFFFFF&"
            out += (" " if new_word and i else "") + "{\\c" + colour + "}" + text
        return out

    total = max(line_[-1][1] for line_ in lines)
    shown_from = 0.0
    for index, syllables in enumerate(lines):
        following = lines[index + 1] if index + 1 < len(lines) else None
        end_of_line = max(s[1] for s in syllables)
        shown_to = end_of_line + 1.0
        if following:
            shown_to = max(syllables[-1][0] + 0.05, min(following[0][0], end_of_line + 0.5))
        marks = [shown_from] + [max(shown_from, s[0]) for s in syllables] + [shown_to]
        for sung in range(len(syllables) + 1):
            add(marks[sung], marks[sung + 1], "Now", render(syllables, sung))
        if following:
            add(shown_from, shown_to, "Next", render(following, 0).replace("{\\c&HFFFFFF&}", ""))
        shown_from = shown_to
    add(0.0, total + 2.0, "Title", ass_safe(title))
    return "\n".join(head + events) + "\n"


def write_tones(path: Path, song: dict) -> None:
    """מנגינה בצלילים פשוטים, כשאין עדיין שירה מוכנה."""
    import numpy as np

    rate = 22050
    notes = song["tracks"][song["active"]]["notes"]
    tempo_map = song["tempoMap"]
    length = max(beat_to_sec(tempo_map, n["start"] + n["len"]) for n in notes) + 1.0
    data = np.zeros(int(length * rate) + 1, dtype=np.float32)
    for note in notes:
        a = int(beat_to_sec(tempo_map, note["start"]) * rate)
        b = int(beat_to_sec(tempo_map, note["start"] + note["len"]) * rate)
        if b - a < 2:
            continue
        t = np.arange(b - a, dtype=np.float32) / rate
        hz = 440.0 * 2 ** ((note["pitch"] - 69) / 12)
        wave_ = np.sin(2 * np.pi * hz * t) + 0.3 * np.sin(4 * np.pi * hz * t)
        fade = min(int(0.015 * rate), (b - a) // 2)
        envelope = np.ones(b - a, dtype=np.float32)
        envelope[:fade] = np.linspace(0, 1, fade)
        envelope[-fade or None:] = np.linspace(1, 0, fade) if fade else 1
        data[a:b] += (wave_ * envelope * 0.25).astype(np.float32)
    samples = (np.clip(data, -1, 1) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(samples.tobytes())


def audio_duration(path: Path) -> float:
    probe = shutil.which("ffprobe")
    if not probe:
        return 0.0
    try:
        result = subprocess.run([probe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                                capture_output=True, text=True, timeout=60)
        return float(result.stdout.strip() or 0)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return 0.0


def run_ffmpeg(command: list[str], folder: Path, duration: float, report) -> tuple[int, str]:
    log = folder / "ffmpeg.log"
    with open(log, "w", encoding="utf-8", errors="replace") as errors:
        process = subprocess.Popen(command, cwd=folder, stdout=subprocess.PIPE, stderr=errors,
                                   text=True, errors="replace",
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        watchdog = threading.Timer(max(300.0, duration * 6), process.kill)
        watchdog.start()
        try:
            for row in process.stdout:
                if row.startswith("out_time_us="):
                    value = row.split("=", 1)[1].strip()
                    if value.isdigit():
                        report("מכין וידאו…", min(0.99, int(value) / 1e6 / duration))
            code = process.wait()
        finally:
            watchdog.cancel()
            process.stdout.close()
    return code, log.read_text(encoding="utf-8", errors="replace")[-600:]


def make_karaoke(ffmpeg: str, song: dict, ass: str, audio: Path | None, out_dir: Path, report) -> str:
    out_dir.mkdir(parents=True, exist_ok=True)
    name = f"karaoke_{datetime.now():%Y%m%d_%H%M%S}_{uuid.uuid4().hex[:6]}.mp4"
    with tempfile.TemporaryDirectory(prefix="shira-karaoke-", ignore_cleanup_errors=True) as temp:
        folder = Path(temp)
        (folder / "subs.ass").write_text(ass, encoding="utf-8")
        if audio is None:
            report("מכין את המנגינה…", 0.02)
            audio = folder / "tones.wav"
            write_tones(audio, song)
        notes = song["tracks"][song["active"]]["notes"]
        song_end = max(beat_to_sec(song["tempoMap"], n["start"] + n["len"]) for n in notes)
        duration = audio_duration(audio) or song_end + 1.0
        report("מכין וידאו…", 0.05)
        encoders = (
            ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "20", "-b:v", "0"],
            ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21"],
        )
        target = folder / "video.mp4"
        error = ""
        for encoder in encoders:
            command = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1",
                       "-f", "lavfi", "-i", f"color=c=0x14161c:s=1280x720:r=24:d={duration:.3f}",
                       "-i", str(Path(audio).resolve()), "-filter_complex", "[0:v]ass=subs.ass,format=yuv420p[v]",
                       "-map", "[v]", "-map", "1:a:0", *encoder, "-c:a", "aac", "-b:a", "192k",
                       "-t", f"{duration:.3f}", "-movflags", "+faststart", target.name]
            code, error = run_ffmpeg(command, folder, duration, report)
            if code == 0 and target.is_file() and target.stat().st_size:
                shutil.move(str(target), out_dir / name)
                return name
        raise RuntimeError("יצירת הווידאו נכשלה: " + error.strip()[-300:])


# ====================================================================
# ספרייה: שירים, תבניות וגרסאות קודמות
# ====================================================================
def library_dir() -> Path:
    chosen = getattr(server, "LIBRARY_DIR", None) or os.environ.get("SHIRA_LIBRARY_DIR")
    return Path(chosen) if chosen else Path(server.HERE) / "library"


def kind_dir(kind: str) -> Path:
    if kind not in KINDS:
        raise server.ApiError("הכתובת לא נמצאה", 404)
    return library_dir() / kind


def item_path(kind: str, item_id) -> Path:
    if not isinstance(item_id, str) or not ID_RE.match(item_id):
        raise server.ApiError("מזהה לא חוקי")
    return kind_dir(kind) / f"{item_id}.json"


def read_item(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and isinstance(data.get("project"), dict) else None


def write_item(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(temp, path)


def summary(path: Path, data: dict) -> dict:
    project = data["project"]
    notes = project.get("notes") if isinstance(project.get("notes"), list) else []
    words, glue = "", False
    for note in sorted((n for n in notes if isinstance(n, dict)), key=lambda n: _num(n.get("start"))):
        lyric = note.get("lyric")
        if isinstance(lyric, str) and lyric not in ("", "-"):
            words += lyric if glue else " " + lyric
            glue = note.get("wordEnd") is False
        if len(words) > 60:
            break
    return {"id": path.stem, "name": data.get("name", ""), "saved": data.get("saved", ""),
            "reason": data.get("reason", ""), "notes": len(notes), "preview": words.strip()[:60]}


def _num(value) -> float:
    return value if isinstance(value, (int, float)) else 0.0


def history_files() -> list[Path]:
    folder = kind_dir("history")
    return sorted(folder.glob("*.json"), reverse=True) if folder.is_dir() else []


def prune_history() -> None:
    """שומר את הגרסאות האחרונות בלבד. נמחקים רק קבצים שהספרייה עצמה יצרה."""
    seen = {"auto": 0, "safety": 0}
    for path in history_files():
        match = re.match(r"^\d{8}-\d{12}-([as])$", path.stem)
        if not match:
            continue
        group = "auto" if match.group(1) == "a" else "safety"
        seen[group] += 1
        if seen[group] > HISTORY_KEEP[group]:
            path.unlink(missing_ok=True)


def save_history(project: dict, name: str, reason: str) -> tuple[str, bool]:
    """שומר גרסה; גרסה זהה לאחרונה לא נשמרת פעם נוספת."""
    group = "s" if reason in SAFETY_REASONS else "a"
    now = datetime.now()
    files = history_files()
    if files:
        latest = read_item(files[0])
        if latest and latest["project"] == project and (group == "a" or latest.get("reason") == reason):
            return files[0].stem, False
    item_id = f"{now:%Y%m%d}-{now:%H%M%S%f}-{group}"
    while (kind_dir("history") / f"{item_id}.json").exists():
        now = datetime.now()
        item_id = f"{now:%Y%m%d}-{now:%H%M%S%f}-{group}"
    write_item(kind_dir("history") / f"{item_id}.json",
               {"name": name, "saved": now.isoformat(timespec="seconds"), "reason": reason, "project": project})
    prune_history()
    return item_id, True


# מזהי היסטוריה מסתיימים באות הקבוצה
HISTORY_ID_RE = re.compile(r"^\d{8}-\d{12}-[as]$")


def history_path(item_id: str) -> Path:
    if not HISTORY_ID_RE.match(item_id):
        raise server.ApiError("מזהה לא חוקי")
    return kind_dir("history") / f"{item_id}.json"


@bp.get("/api/library/<kind>")
def library_list(kind: str):
    folder = kind_dir(kind)
    paths = history_files() if kind == "history" else (list(folder.glob("*.json")) if folder.is_dir() else [])
    items = []
    for path in paths:
        data = read_item(path)
        if data:
            items.append(summary(path, data))
    if kind != "history":
        items.sort(key=lambda i: i["saved"], reverse=True)
    return jsonify(items=items)


@bp.get("/api/library/<kind>/<item_id>")
def library_get(kind: str, item_id: str):
    kind_dir(kind)
    path = history_path(item_id) if kind == "history" else item_path(kind, item_id)
    data = read_item(path) if path.is_file() else None
    if not data:
        raise server.ApiError("הפריט לא נמצא בספרייה", 404)
    return jsonify(data)


@bp.post("/api/library/<kind>")
def library_save(kind: str):
    kind_dir(kind)
    payload = server.json_body()
    project = payload.get("project")
    if not isinstance(project, dict) or not isinstance(project.get("notes"), list):
        raise server.ApiError("קובץ הפרויקט לא תקין")
    if len(json.dumps(project, ensure_ascii=False).encode("utf-8", "replace")) > MAX_PROJECT_BYTES:
        raise server.ApiError("השיר גדול מדי לספרייה")
    name = clean_text(payload.get("name"), 120)
    with _lock:
        if kind == "history":
            reason = server.choice(payload, "reason", ("auto",) + SAFETY_REASONS, "auto")
            item_id, created = save_history(project, name, reason)
            return jsonify(id=item_id, created=created)
        if not name:
            raise server.ApiError("צריך לתת שם")
        item_id = payload.get("id")
        if item_id:
            path = item_path(kind, item_id)
            old = read_item(path) if path.is_file() else None
            if not old:
                raise server.ApiError("הפריט לא נמצא בספרייה", 404)
            if old["project"] != project:       # הגרסה שנדרסת נשמרת בהיסטוריה
                save_history(old["project"], old.get("name", ""), "overwrite")
        else:
            item_id = uuid.uuid4().hex
            path = item_path(kind, item_id)
        write_item(path, {"name": name, "saved": datetime.now().isoformat(timespec="seconds"), "project": project})
    return jsonify(id=item_id)


@bp.delete("/api/library/<kind>/<item_id>")
def library_delete(kind: str, item_id: str):
    """לא מוחק באמת: מעביר לתיקיית trash בתוך הספרייה."""
    if kind not in ("songs", "templates"):
        raise server.ApiError("אי אפשר למחוק כאן", 405)
    path = item_path(kind, item_id)
    with _lock:
        if not path.is_file():
            raise server.ApiError("הפריט לא נמצא בספרייה", 404)
        trash = library_dir() / "trash"
        trash.mkdir(parents=True, exist_ok=True)
        os.replace(path, trash / f"{kind}-{datetime.now():%Y%m%d%H%M%S%f}-{path.name}")
    return jsonify(ok=True)


# ====================================================================
# נתיבי ייצוא
# ====================================================================
@bp.get("/api/export/info")
def export_info():
    return jsonify(ffmpeg=bool(shutil.which("ffmpeg")))


@bp.post("/api/export/musicxml")
def export_musicxml():
    payload = server.json_body()
    song = read_project(payload.get("project"))
    if not any(t["notes"] for t in song["tracks"]):
        raise server.ApiError("אין עדיין לבנים לייצא")
    xml, warnings = musicxml(song, read_options(payload))
    return jsonify(xml=xml, warnings=warnings)


@bp.post("/api/export/sheet")
def export_sheet():
    payload = server.json_body()
    page, warnings = sheet_html(read_project(payload.get("project")), read_options(payload))
    return jsonify(html=page, warnings=warnings)


@bp.post("/api/export/karaoke")
def export_karaoke():
    payload = server.json_body()
    song = read_project(payload.get("project"))
    notes = song["tracks"][song["active"]]["notes"]
    if not notes:
        raise server.ApiError("אין עדיין לבנים")
    if beat_to_sec(song["tempoMap"], max(n["start"] + n["len"] for n in notes)) > server.MAX_SONG_SEC:
        raise server.ApiError(f"השיר ארוך מדי (עד {server.MAX_SONG_SEC // 60} דקות)")
    options = read_options(payload)
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise server.ApiError("כדי ליצור וידאו צריך שהתוכנה ffmpeg תהיה מותקנת במחשב")
    audio = None
    name = payload.get("audio")
    if name:
        if not isinstance(name, str) or Path(name).name != name or Path(name).suffix.lower() not in server.AUDIO_EXTENSIONS:
            raise server.ApiError("שם קובץ לא חוקי")
        audio = server.OUT_DIR / name
        if not audio.is_file():
            raise server.ApiError("קובץ השירה לא נמצא")
    offset_beats = server.clamped(payload, "offsetBeats", 0.0, 0.0, MAX_BEATS) if audio else 0.0
    ass = karaoke_ass(song, options["title"], beat_to_sec(song["tempoMap"], offset_beats), options["niqqud"])
    out_dir = server.OUT_DIR

    def task(report):
        return {"file": make_karaoke(ffmpeg, song, ass, audio, out_dir, report)}

    return jsonify(job=server.launch_job(task))
