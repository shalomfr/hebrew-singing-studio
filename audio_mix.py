# -*- coding: utf-8 -*-
"""קולות נוספים, אקורדים, ליווי מדגימות אמיתיות (SoundFont) ומיקס.

הכול מקומי: numpy/scipy/soundfile, ו-sf2utils לקריאת קובץ ה-sf2. ffmpeg רק אם קיים.
"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy import ndimage, signal

SR = 44100
HERE = Path(__file__).resolve().parent

# ---------- תורת המוזיקה: סולמות, הרמוניה ואקורדים ----------
SCALES: dict[str, tuple[int, ...]] = {
    "major": (0, 2, 4, 5, 7, 9, 11),
    "minor": (0, 2, 3, 5, 7, 8, 10),
    "harmonic": (0, 2, 3, 5, 7, 8, 11),
    "freygish": (0, 1, 4, 5, 7, 8, 10),        # אהבה רבה
    "misheberach": (0, 2, 3, 6, 7, 9, 10),     # מי שברך
}
# עדיפות קלה כשכמה סולמות מתאימים באותה מידה
MODE_BIAS = {"major": 0.06, "minor": 0.05, "freygish": 0.02, "harmonic": 0.01, "misheberach": 0.0}
INTERVALS = {"third_up": 2, "third_down": -2, "sixth_down": -5, "fifth_up": 4, "octave_down": -7, "octave_up": 7}
TRIADS = {"maj": (0, 4, 7), "min": (0, 3, 7), "dim": (0, 3, 6), "aug": (0, 4, 8)}


def detect_key(notes: list[dict]) -> dict:
    """מנחש טוניקה וסולם. notes: {start, len, pitch}. הצליל המסיים שוקל הרבה (כמקובל בניגון)."""
    if not notes:
        return {"tonic": 0, "mode": "major"}
    ordered = sorted(notes, key=lambda n: (n["start"], n["pitch"]))
    hist = np.zeros(12)
    for n in ordered:
        hist[int(n["pitch"]) % 12] += float(n["len"])
    total = float(hist.sum()) or 1.0
    first, last = int(ordered[0]["pitch"]) % 12, int(ordered[-1]["pitch"]) % 12
    best = None
    for tonic in range(12):
        for mode, scale in SCALES.items():
            inside = sum(hist[(tonic + d) % 12] for d in scale) / total
            triad = sum(hist[(tonic + scale[i]) % 12] for i in (0, 2, 4)) / total
            score = 4.0 * inside + 0.8 * triad + 0.8 * (last == tonic) + 0.25 * (first == tonic) + MODE_BIAS[mode]
            if best is None or score > best[0]:
                best = (score, tonic, mode)
    return {"tonic": best[1], "mode": best[2]}


def harmony_pitch(pitch: int, interval: str, key: dict) -> int:
    """מזיז תו במספר מדרגות בסולם. תו זר לסולם שומר על אותו מרחק כרומטי מהמדרגה שמתחתיו."""
    scale, steps = SCALES[key["mode"]], INTERVALS[interval]
    octave, pc = divmod(int(pitch) - int(key["tonic"]), 12)
    degree = max(i for i, d in enumerate(scale) if d <= pc)
    up, new_degree = divmod(degree + steps, 7)
    result = int(key["tonic"]) + 12 * (octave + up) + scale[new_degree] + (pc - scale[degree])
    return max(0, min(127, result))


def scale_chords(key: dict) -> list[dict]:
    """המשולשים של הסולם (ובמינור גם דומיננטה מז'ורית). degree = מדרגה 0..6."""
    scale, tonic = SCALES[key["mode"]], int(key["tonic"])
    chords = []
    for degree in range(7):
        root = scale[degree]
        third = (scale[(degree + 2) % 7] - root) % 12
        fifth = (scale[(degree + 4) % 7] - root) % 12
        quality = next((q for q, t in TRIADS.items() if t[1] == third and t[2] == fifth), None)
        if quality:
            chords.append({"root": (tonic + root) % 12, "quality": quality, "degree": degree})
    if key["mode"] == "minor":
        chords.append({"root": (tonic + 7) % 12, "quality": "maj", "degree": 4})
    return chords


def detect_chords(notes: list[dict], segments: list[dict], key: dict | None = None) -> list[dict]:
    """אקורד לכל קטע {beat, len}: התאמה לצלילי המנגינה + העדפה למהלכים טבעיים (Viterbi)."""
    key = key or detect_key(notes)
    candidates = scale_chords(key)
    if not segments:
        return []
    degree_prior = {0: 0.18, 3: 0.12, 4: 0.12}
    quality_prior = {"maj": 0.0, "min": 0.0, "dim": -0.3, "aug": -0.4}
    emit = np.zeros((len(segments), len(candidates)))
    for s, seg in enumerate(segments):
        start, end = float(seg["beat"]), float(seg["beat"]) + float(seg["len"])
        hist, total = np.zeros(12), 0.0
        for n in notes:
            overlap = min(end, n["start"] + n["len"]) - max(start, n["start"])
            if overlap > 1e-9:
                weight = overlap * (1.6 if abs(n["start"] - start) < 1e-6 else 1.0)
                hist[int(n["pitch"]) % 12] += weight
                total += weight
        for c, chord in enumerate(candidates):
            tones = [(chord["root"] + i) % 12 for i in TRIADS[chord["quality"]]]
            fit = (sum(hist[t] for t in tones) * 1.6 - total * 0.6) / total if total else 0.0
            prior = degree_prior.get(chord["degree"], 0.0) + quality_prior[chord["quality"]]
            if s in (0, len(segments) - 1) and chord["degree"] == 0:
                prior += 0.35
            emit[s, c] = fit + prior

    def move(a: dict, b: dict) -> float:
        if a is b:
            return 0.08
        return 0.1 if a["degree"] == 4 and b["degree"] == 0 else 0.0

    trans = np.array([[move(a, b) for b in candidates] for a in candidates])
    score, back = emit[0].copy(), []
    for s in range(1, len(segments)):
        table = score[:, None] + trans
        back.append(table.argmax(axis=0))
        score = table.max(axis=0) + emit[s]
    path = [int(score.argmax())]
    for pointers in reversed(back):
        path.append(int(pointers[path[-1]]))
    path.reverse()
    return [
        {"beat": seg["beat"], "len": seg["len"], "root": candidates[i]["root"], "quality": candidates[i]["quality"]}
        for seg, i in zip(segments, path)
    ]


# ---------- SoundFont: דגימות אמיתיות ----------
INSTRUMENTS = {
    # מזהה: (שם לתצוגה, מספר preset בבנק 0, סוג)
    "harmonium": ("הרמוניום (Reed Organ)", 20, "organ"),
    "guitar": ("גיטרה קלאסית", 24, "guitar"),
    "steel": ("גיטרה אקוסטית (מיתרי פלדה)", 25, "guitar"),
}
_font_lock = threading.Lock()
_zone_cache: dict[tuple[str, int], list[dict]] = {}


def soundfont_candidates() -> list[Path]:
    """היכן מחפשים sf2: משתנה הסביבה SF2_PATH, ואחריו כל קובץ sf2 בתיקיית models."""
    found = []
    env = os.environ.get("SF2_PATH")
    if env:
        found.append(Path(env))
    models = HERE / "models"
    if models.is_dir():
        found.extend(sorted(models.glob("**/*.sf2"), key=lambda p: -p.stat().st_size))
    return [p for p in found if p.is_file()]


def find_soundfont() -> Path | None:
    candidates = soundfont_candidates()
    return candidates[0] if candidates else None


def soundfont_status() -> dict:
    """מצב הליווי: איזה קובץ ואילו כלים זמינים, או סיבה בעברית אם אין."""
    try:
        import sf2utils  # noqa: F401
    except ImportError:
        return {"soundfont": None, "instruments": [], "reason": "הספרייה sf2utils לא מותקנת, ולכן אין ליווי"}
    path = find_soundfont()
    if path is None:
        return {"soundfont": None, "instruments": [], "reason": "לא נמצא במחשב קובץ דגימות (sf2), ולכן אין ליווי"}
    return {"soundfont": path.name, "instruments": [{"id": k, "name": v[0]} for k, v in INSTRUMENTS.items()], "reason": ""}


def load_zones(path: Path, preset_number: int) -> list[dict]:
    """קורא את אזורי הדגימה של כלי מהבנק (בנק 0)."""
    key = (str(path), preset_number)
    with _font_lock:
        if key in _zone_cache:
            return _zone_cache[key]
        from sf2utils.sf2parse import Sf2File

        logger = logging.getLogger()
        previous = logger.level
        logger.setLevel(logging.ERROR)      # sf2utils מזהיר בהרחבה על פרטים לא חשובים
        try:
            with open(path, "rb") as handle:
                zones = _parse_zones(Sf2File(handle), preset_number)
        finally:
            logger.setLevel(previous)
        if not zones:
            raise RuntimeError(f"בקובץ הדגימות אין את הכלי המבוקש (preset {preset_number})")
        _zone_cache[key] = zones
        return zones


def _signed(gen) -> int:
    return gen.amount - 65536 if gen.amount >= 32768 else gen.amount


def _parse_zones(font, preset_number: int) -> list[dict]:
    presets = [p for p in font.presets if getattr(p, "bank", None) == 0 and getattr(p, "preset", None) == preset_number]
    if not presets:
        return []
    zones, seen = [], {}
    for preset_bag in presets[0].bags:
        instrument = preset_bag.instrument
        if instrument is None:
            continue
        shared: dict = {}
        for bag in instrument.bags:
            sample = bag.sample
            if sample is None:
                if not zones or not shared:
                    shared = dict(bag.gens)      # אזור גלובלי: ברירות מחדל לכל האזורים
                continue
            gens = {**shared, **bag.gens}
            if sample.sample_rate < 8000 or getattr(sample, "in_rom", 0):
                continue

            def value(oper: int, default: int = 0) -> int:
                return _signed(gens[oper]) if oper in gens else default

            data = seen.get(sample.name)
            if data is None:
                data = seen[sample.name] = np.frombuffer(sample.raw_sample_data, np.int16).astype(np.float32) / 32768.0
            keys = bag.key_range or [0, 127]
            velocities = bag.velocity_range or [0, 127]
            root = value(58, -1)
            zones.append({
                "keys": (keys[0], keys[1]),
                "vels": (velocities[0], velocities[1]),
                "data": data,
                "rate": sample.sample_rate,
                "root": (root if 0 <= root <= 127 else sample.original_pitch) - (sample.pitch_correction or 0) / 100.0,
                "tune": value(51) + value(52) / 100.0,
                "loop": (sample.start_loop + value(2) + 32768 * value(45), sample.end_loop + value(3) + 32768 * value(50)),
                "loops": bool(value(54) & 1),
                "gain": 10 ** (-max(0, value(48)) * 0.4 / 200.0),   # מקדם 0.4 כמו בנגני SoundFont מקובלים
            })
    return zones


def sample_note(zones: list[dict], midi: int, seconds: float, velocity: int) -> np.ndarray:
    """צליל אחד מהדגימה: כל האזורים המתאימים (שכבות), בהזזת מהירות לגובה המדויק ובלולאה."""
    n = max(1, int(seconds * SR))
    matching = [z for z in zones if z["keys"][0] <= midi <= z["keys"][1] and z["vels"][0] <= velocity <= z["vels"][1]]
    if not matching:
        matching = [min(zones, key=lambda z: abs(z["root"] - midi))]
    out = np.zeros(n, np.float64)
    for zone in matching[:2]:
        ratio = 2 ** ((midi + zone["tune"] - zone["root"]) / 12.0) * zone["rate"] / SR
        position = np.arange(n) * ratio
        data = zone["data"]
        start, end = zone["loop"]
        if zone["loops"] and 0 <= start < end <= len(data) and end - start > 8:
            position = np.where(position < end, position, start + np.mod(position - start, end - start))
        out += np.interp(position, np.arange(len(data)), data, right=0.0) * zone["gain"]
    return out / max(1, len(matching[:2]))


def _envelope(n: int, attack: float, release: float, decay: float = 0.0) -> np.ndarray:
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / max(attack, 1e-4)) * np.clip((n / SR - t) / max(release, 1e-4), 0.0, 1.0)
    if decay:
        env *= np.exp(-t / decay)
    return env


def chord_voicing(root: int, quality: str) -> tuple[int, list[int]]:
    """(צליל בס, שלושת צלילי האקורד באמצע המקלדת)."""
    bass = 40 + (root - 40) % 12
    upper = sorted(55 + (root + i - 55) % 12 for i in TRIADS[quality])
    return bass, upper


PATTERNS = {"organ": ("sustain", "pulse", "drone"), "guitar": ("arpeggio", "strum", "bass_chord")}


def accompaniment_events(chords: list[dict], kind: str, pattern: str, tonic: int | None = None) -> list[tuple]:
    """רשימת (זמן, תו, אורך, עוצמה 1..127). chords: {start, len (שניות), beats, root, quality}."""
    events: list[tuple] = []
    if not chords:
        return events
    if pattern not in PATTERNS[kind]:
        pattern = PATTERNS[kind][0]
    if pattern == "drone":
        start = chords[0]["start"]
        length = chords[-1]["start"] + chords[-1]["len"] - start
        base = 43 + ((chords[0]["root"] if tonic is None else tonic) - 43) % 12
        return [(start, base, length, 80), (start, base + 7, length, 66), (start, base + 12, length, 60)]
    for chord in chords:
        bass, upper = chord_voicing(chord["root"], chord["quality"])
        beats = max(1, int(round(chord.get("beats") or 4)))
        step = chord["len"] / beats
        at = chord["start"]
        if pattern == "sustain":
            events.append((at, bass, chord["len"] + 0.08, 78))
            events += [(at, note, chord["len"] + 0.08, 66) for note in upper]
        elif pattern == "pulse":
            events.append((at, bass, chord["len"], 76))
            for i in range(beats):
                events += [(at + i * step, note, step * 0.8, 70 if i == 0 else 58) for note in upper]
        elif pattern == "strum":
            strings = [bass, bass + 7, *upper, upper[0] + 12]
            for i in range(beats):
                for k, note in enumerate(strings):
                    events.append((at + i * step + k * 0.016, note, step + 0.5, 96 if i == 0 else 74))
        elif pattern == "bass_chord":
            for i in range(beats):
                if i % 2 == 0:
                    events.append((at + i * step, bass if i % 4 == 0 else bass + 7, step + 0.4, 100))
                else:
                    events += [(at + i * step + k * 0.012, note, step + 0.2, 72) for k, note in enumerate(upper)]
        else:  # arpeggio: שתי פריטות בכל פעמה
            third = (TRIADS[chord["quality"]][1])
            cycle = [(bass, 104), (bass + 7, 62), (bass + 12, 78), (bass + 12 + third, 70),
                     (bass + 19, 62), (bass + 12 + third, 70), (bass + 12, 72), (bass + 7, 60)]
            for i in range(beats * 2):
                note, velocity = cycle[i % len(cycle)]
                events.append((at + i * step / 2, note, 2.0, velocity))
    return events


def render_accompaniment(chords: list[dict], instrument: str, pattern: str, total_sec: float,
                         tonic: int | None = None, font: Path | None = None) -> np.ndarray:
    """מנגן את האקורדים בדגימות האמיתיות של הכלי. מחזיר מונו ב-SR."""
    font = font or find_soundfont()
    if font is None:
        raise RuntimeError(soundfont_status()["reason"] or "אין קובץ דגימות")
    _, preset, kind = INSTRUMENTS[instrument]
    zones = load_zones(font, preset)
    out = np.zeros(int(total_sec * SR) + 1)
    cache: dict[tuple, np.ndarray] = {}
    for when, note, length, velocity in accompaniment_events(chords, kind, pattern, tonic):
        at = int(max(0.0, when) * SR)
        if at >= len(out):
            continue
        length = min(length, (len(out) - at) / SR)
        key = (note, round(length, 3), velocity)
        wave = cache.get(key)
        if wave is None:
            wave = sample_note(zones, int(note), length, int(velocity))
            if kind == "organ":
                wave = wave * _envelope(len(wave), 0.07, 0.12)
            else:
                wave = wave * _envelope(len(wave), 0.003, 0.25, decay=1.7)
            wave = cache[key] = wave * (velocity / 127.0) ** 1.5
        end = min(len(out), at + len(wave))
        out[at:end] += wave[: end - at]
    peak = float(np.abs(out).max())
    return out * (0.8 / peak) if peak > 0 else out


# ---------- עיבוד קול ----------
def biquad(kind: str, freq: float, gain_db: float, q: float = 0.707) -> np.ndarray:
    """מקדמי RBJ בצורת sos: low_shelf, high_shelf, peak."""
    a = 10 ** (gain_db / 40.0)
    w = 2 * np.pi * freq / SR
    cos, alpha = np.cos(w), np.sin(w) / (2 * q)
    if kind == "peak":
        b = [1 + alpha * a, -2 * cos, 1 - alpha * a]
        den = [1 + alpha / a, -2 * cos, 1 - alpha / a]
    else:
        sign = 1 if kind == "low_shelf" else -1
        root = 2 * np.sqrt(a) * alpha
        b = [a * ((a + 1) - sign * (a - 1) * cos + root),
             sign * 2 * a * ((a - 1) - sign * (a + 1) * cos),
             a * ((a + 1) - sign * (a - 1) * cos - root)]
        den = [(a + 1) + sign * (a - 1) * cos + root,
               -sign * 2 * ((a - 1) + sign * (a + 1) * cos),
               (a + 1) + sign * (a - 1) * cos - root]
    return np.array([[*(np.array(b) / den[0]), 1.0, den[1] / den[0], den[2] / den[0]]])


def equalize(x: np.ndarray, low: float = 0.0, mid: float = 0.0, high: float = 0.0) -> np.ndarray:
    """EQ של שלושה אזורים בדציבלים. x: (n,) או (n, 2)."""
    for kind, freq, gain, q in (("low_shelf", 200, low, 0.707), ("peak", 1800, mid, 0.8), ("high_shelf", 5500, high, 0.707)):
        if abs(gain) > 0.05:
            x = signal.sosfilt(biquad(kind, freq, gain, q), x, axis=0)
    return x


def low_cut(x: np.ndarray, freq: float = 70.0) -> np.ndarray:
    return signal.sosfilt(signal.butter(2, freq, "highpass", fs=SR, output="sos"), x, axis=0)


def compress(x: np.ndarray, amount: float) -> np.ndarray:
    """דחיסה. amount 0..1 קובע סף ויחס. הגברת הפיצוי נקבעת אחר כך בנרמול העוצמה."""
    if amount <= 0 or not len(x):
        return x
    peak = float(np.abs(x).max())
    if peak <= 0:
        return x
    threshold = -12.0 - 14.0 * amount          # יחסית לשיא
    ratio = 1.0 + 4.0 * amount
    block = 256
    mono = np.abs(x) if x.ndim == 1 else np.abs(x).max(axis=1)
    padded = np.pad(mono, (0, (-len(mono)) % block))
    rms = np.sqrt(np.mean(padded.reshape(-1, block) ** 2, axis=1)) / peak
    level = 20 * np.log10(np.maximum(rms * np.sqrt(2), 1e-6))
    target = -np.maximum(0.0, level - threshold) * (1 - 1 / ratio)
    attack, release = np.exp(-block / SR / 0.008), np.exp(-block / SR / 0.15)
    smooth, current = np.empty_like(target), 0.0
    for i, value in enumerate(target):
        coefficient = attack if value < current else release
        current = value + coefficient * (current - value)
        smooth[i] = current
    gain = 10 ** (np.interp(np.arange(len(mono)), np.arange(len(smooth)) * block + block / 2, smooth) / 20.0)
    return x * (gain if x.ndim == 1 else gain[:, None])


def reverb(stereo: np.ndarray, amount: float, seconds: float = 1.8) -> np.ndarray:
    """הדהוד בקונבולוציה עם תגובת חלל סינתטית (זרע קבוע, תוצאה חוזרת)."""
    if amount <= 0 or not len(stereo):
        return stereo
    n = int(seconds * SR)
    t = np.arange(n) / SR
    noise = np.random.default_rng(7).standard_normal((n, 2))
    ir = noise * np.exp(-6.9 * t / seconds)[:, None]
    ir = signal.sosfilt(signal.butter(2, [180, 6500], "bandpass", fs=SR, output="sos"), ir, axis=0)
    ir = np.vstack([np.zeros((int(0.022 * SR), 2)), ir])
    ir /= np.sqrt(np.sum(ir ** 2, axis=0, keepdims=True))
    send = stereo.mean(axis=1)
    wet = np.stack([signal.oaconvolve(send, ir[:, c])[: len(stereo)] for c in range(2)], axis=1)
    return stereo + wet * (0.75 * amount)


def _k_weight(x: np.ndarray) -> np.ndarray:
    """מסנן K של ITU-R BS.1770 לקצב הדגימה שלנו."""
    def shelf():
        f0, gain, q = 1681.974450955533, 3.999843853973347, 0.7071752369554196
        k = np.tan(np.pi * f0 / SR)
        vh = 10 ** (gain / 20)
        vb = vh ** 0.4996667741545416
        a0 = 1 + k / q + k * k
        return [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0,
                1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]

    def highpass():
        f0, q = 38.13547087602444, 0.5003270373238773
        k = np.tan(np.pi * f0 / SR)
        a0 = 1 + k / q + k * k
        return [1, -2, 1, 1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]

    return signal.sosfilt(np.array([shelf(), highpass()]), x, axis=0)


def loudness(stereo: np.ndarray) -> float:
    """עוצמה משולבת ב-LUFS (BS.1770 עם שערים). ‎-inf לשקט."""
    x = _k_weight(stereo if stereo.ndim == 2 else stereo[:, None])
    block, hop = int(0.4 * SR), int(0.1 * SR)
    if len(x) < block:
        x = np.pad(x, ((0, block - len(x)), (0, 0)))
    squares = np.vstack([np.zeros((1, x.shape[1])), np.cumsum(x ** 2, axis=0)])
    starts = np.arange(0, len(x) - block + 1, hop)
    power = ((squares[starts + block] - squares[starts]) / block).sum(axis=1)
    to_db = lambda p: -0.691 + 10 * np.log10(np.maximum(p, 1e-12))
    gated = power[to_db(power) > -70.0]
    if not len(gated):
        return float("-inf")
    gated = gated[to_db(gated) > to_db(gated.mean()) - 10.0]
    return float(to_db(gated.mean()))


def limit(stereo: np.ndarray, ceiling_db: float = -1.0) -> np.ndarray:
    """מגביל שיאים עם הסתכלות קדימה; אף דגימה לא עוברת את התקרה."""
    ceiling = 10 ** (ceiling_db / 20.0)
    peaks = np.abs(stereo).max(axis=1)
    if not len(peaks) or peaks.max() <= ceiling:
        return stereo
    need = np.minimum(1.0, ceiling / np.maximum(peaks, 1e-9))
    width = int(0.005 * SR) | 1
    held = ndimage.minimum_filter1d(need, size=2 * width + 1)
    gain = ndimage.uniform_filter1d(held, size=width)
    return stereo * gain[:, None]


def pan_gains(pan: float) -> tuple[float, float]:
    """פנורמה בהספק קבוע; pan בין ‎-1 (שמאל) ל-1 (ימין)."""
    angle = (max(-1.0, min(1.0, pan)) + 1.0) * np.pi / 4
    return float(np.cos(angle) * np.sqrt(2)), float(np.sin(angle) * np.sqrt(2))


def mix(stems: list[dict], duration: float, reverb_amount: float = 0.0, low: float = 0.0, mid: float = 0.0,
        high: float = 0.0, compression: float = 0.0, target_lufs: float | None = -14.0) -> np.ndarray:
    """מחבר ערוצים לסטריאו. stem: {audio (מונו או סטריאו ב-SR), volume, pan, delay (שניות), vocal, wet}.

    EQ ודחיסה חלים על ערוצי השירה; ההדהוד על כל ערוץ לפי wet; העוצמה והמגביל על הסכום.
    """
    tail = 1.6 if reverb_amount > 0 else 0.4
    n = max(1, int((duration + tail) * SR))
    dry, send = np.zeros((n, 2)), np.zeros((n, 2))
    for stem in stems:
        audio = np.asarray(stem["audio"], np.float64)
        if stem.get("vocal"):
            audio = equalize(low_cut(audio), low, mid, high)
            audio = compress(audio, compression)
        if audio.ndim == 1:
            audio = np.stack([audio, audio], axis=1)
        left, right = pan_gains(stem.get("pan", 0.0))
        audio = audio * (np.array([left, right]) * stem.get("volume", 1.0))
        shift = int(max(0.0, stem.get("delay", 0.0)) * SR)
        end = min(n, shift + len(audio))
        if end <= shift:
            continue
        dry[shift:end] += audio[: end - shift]
        send[shift:end] += audio[: end - shift] * stem.get("wet", 1.0)
    if reverb_amount > 0:
        dry += reverb(send, reverb_amount) - send
    fade = min(n, int(0.25 * SR))
    dry[-fade:] *= np.linspace(1.0, 0.0, fade)[:, None]
    if target_lufs is not None:
        level = loudness(dry)
        if np.isfinite(level):
            dry *= 10 ** (min(30.0, target_lufs - level) / 20.0)
    else:
        peak = float(np.abs(dry).max())
        if peak > 0.89:
            dry *= 0.89 / peak
    return limit(dry)


# ---------- קבצים ----------
def ffmpeg_path() -> str | None:
    return shutil.which("ffmpeg")


def mp3_available() -> bool:
    return ffmpeg_path() is not None or "MP3" in sf.available_formats()


def load_audio(path: Path) -> np.ndarray:
    """טוען קובץ שמע ל-float ב-SR (מונו או סטריאו). משתמש ב-ffmpeg אם קיים, אחרת soundfile."""
    ffmpeg = ffmpeg_path()
    if ffmpeg and Path(path).suffix.lower() != ".wav":
        with tempfile.TemporaryDirectory(prefix="shira-dec-") as folder:
            target = Path(folder) / "decoded.wav"
            run = subprocess.run([ffmpeg, "-v", "error", "-y", "-i", str(path), "-vn", "-ac", "2", "-ar", str(SR), str(target)],
                                 capture_output=True, timeout=600)
            if run.returncode != 0:
                raise RuntimeError("לא הצלחתי לקרוא את קובץ הליווי")
            return sf.read(target, dtype="float64")[0]
    try:
        data, rate = sf.read(path, dtype="float64")
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError("לא הצלחתי לקרוא את קובץ השמע (בלי ffmpeg נתמכים WAV, MP3, OGG, FLAC)") from exc
    if data.ndim == 2:
        data = data[:, :2] if data.shape[1] >= 2 else data[:, 0]
    if rate != SR:
        data = signal.resample_poly(data, SR, rate, axis=0)
    return data


def write_wav(path: Path, stereo: np.ndarray) -> None:
    sf.write(path, np.clip(stereo, -1.0, 1.0).astype(np.float32), SR, subtype="PCM_16")


def write_mp3(wav_path: Path, mp3_path: Path) -> None:
    ffmpeg = ffmpeg_path()
    if ffmpeg:
        run = subprocess.run([ffmpeg, "-v", "error", "-y", "-i", str(wav_path), "-codec:a", "libmp3lame", "-b:a", "192k",
                              str(mp3_path)], capture_output=True, timeout=600)
        if run.returncode != 0:
            raise RuntimeError("יצירת קובץ ה-MP3 נכשלה")
        return
    if "MP3" not in sf.available_formats():
        raise RuntimeError("אין אפשרות ליצור MP3 במחשב הזה (חסר ffmpeg)")
    data, rate = sf.read(wav_path)
    sf.write(mp3_path, data, rate, format="MP3")
