# -*- coding: utf-8 -*-
"""תמלול שירה חד-קולית לתווים בעזרת librosa.pyin (הקלטה -> תווי פיאנו-רול בפעימות)."""
from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Callable, Optional

import librosa
import numpy as np

SAMPLE_RATE = 22050
HOP_LENGTH = 256
FRAME_LENGTH = 2048
FRAME_SEC = HOP_LENGTH / SAMPLE_RATE
FMIN_HZ = 65.4                  # C2
FMAX_HZ = 1046.5                # C6
MAX_DURATION_SEC = 600.0
SILENCE_DB = 40.0               # פריים חלש מהשיא ביותר מזה נחשב שקט
SMOOTH_SEC = 0.19               # חלון חציון — בערך מחזור ויברטו אחד
SPLIT_SEMITONES = 0.7           # סטייה מגובה התו הנוכחי שפותחת תו חדש
SPLIT_HOLD_SEC = 0.07           # הסטייה צריכה להימשך לפחות כך (סינון ריצוד)
MERGE_GAP_SEC = 0.03            # רווח זעיר בין תווים באותו גובה מתאחד
MIN_NOTE_SEC = 0.09             # תווים קצרים מזה נזרקים
BEAT_GRID = 0.125               # עיגול לרשת של 1/32
VIBRATO_HALF_SEC = (0.07, 0.19)  # חצי מחזור ויברטו (בערך 2.6 עד 7 הרץ)
VIBRATO_DEPTH = (0.6, 3.8)       # משרעת שיא לשיא בחצאי טון
VIBRATO_MIN_HALVES = 3
VIBRATO_MID_SHARE = 0.22         # בגל חלק כשליש מהזמן באמצע הטווח; בטריל מדורג כמעט כלום


def load_audio(path: Path) -> np.ndarray:
    """טוען קובץ שמע כמונו; פורמטים ש-librosa לא פותח מומרים דרך ffmpeg אם הוא מותקן."""
    try:
        audio, _ = librosa.load(str(path), sr=SAMPLE_RATE, mono=True, duration=MAX_DURATION_SEC + 1)
    except Exception as exc:  # noqa: BLE001
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("לא ניתן לקרוא את קובץ השמע (נסה WAV או MP3)") from exc
        with tempfile.TemporaryDirectory() as temp_dir:
            wav_path = Path(temp_dir) / "decoded.wav"
            proc = subprocess.run(
                [ffmpeg, "-y", "-loglevel", "error", "-i", str(path), "-vn", "-ac", "1",
                 "-ar", str(SAMPLE_RATE), "-t", str(MAX_DURATION_SEC + 1), str(wav_path)],
                capture_output=True,
                timeout=300,
            )
            if proc.returncode != 0 or not wav_path.exists():
                raise RuntimeError("לא ניתן לקרוא את קובץ השמע (נסה WAV או MP3)") from exc
            audio, _ = librosa.load(str(wav_path), sr=SAMPLE_RATE, mono=True)
    if len(audio) > MAX_DURATION_SEC * SAMPLE_RATE:
        raise RuntimeError(f"ההקלטה ארוכה מדי (עד {int(MAX_DURATION_SEC // 60)} דקות)")
    return audio


def track_pitch(audio: np.ndarray) -> np.ndarray:
    """מחזיר עקומת MIDI לכל פריים; NaN בפריימים לא קוליים או שקטים."""
    f0, voiced, _ = librosa.pyin(
        audio, fmin=FMIN_HZ, fmax=FMAX_HZ, sr=SAMPLE_RATE,
        frame_length=FRAME_LENGTH, hop_length=HOP_LENGTH,
    )
    rms = librosa.feature.rms(y=audio, frame_length=FRAME_LENGTH // 4, hop_length=HOP_LENGTH)[0]
    count = min(len(f0), len(rms))
    f0, voiced, rms = f0[:count], voiced[:count], rms[:count]
    loud = rms > rms.max() * 10.0 ** (-SILENCE_DB / 20.0) if count else rms.astype(bool)
    midi = np.full(count, np.nan)
    mask = voiced & loud & np.isfinite(f0)
    midi[mask] = librosa.hz_to_midi(f0[mask])
    return midi


def voiced_regions(midi: np.ndarray) -> list[tuple[int, int]]:
    """רצפים [start, end) של פריימים קוליים."""
    mask = np.isfinite(midi).astype(np.int8)
    edges = np.flatnonzero(np.diff(np.concatenate(([0], mask, [0]))))
    return [(int(a), int(b)) for a, b in zip(edges[::2], edges[1::2])]


def median_smooth(values: np.ndarray, width: int) -> np.ndarray:
    """מסנן חציון עם ריפוד קצוות."""
    half = width // 2
    if half < 1 or len(values) < 3:
        return values
    padded = np.pad(values, half, mode="edge")
    windows = np.lib.stride_tricks.sliding_window_view(padded, 2 * half + 1)
    return np.median(windows, axis=1)


def turning_points(values: np.ndarray, threshold: float) -> list[int]:
    """אינדקסים של שיאים ושפלים לסירוגין, בהפרש של לפחות threshold."""
    points: list[int] = []
    low = high = 0
    direction = 0
    for idx in range(1, len(values)):
        if values[idx] > values[high]:
            high = idx
        if values[idx] < values[low]:
            low = idx
        if direction >= 0 and values[high] - values[idx] >= threshold:
            points.append(high)
            direction, low = -1, idx
        elif direction <= 0 and values[idx] - values[low] >= threshold:
            points.append(low)
            direction, high = 1, idx
    points.append(high if direction > 0 else low)
    return points


def flatten_vibrato(values: np.ndarray) -> np.ndarray:
    """מחליף קטעי ויברטו (תנודה מחזורית וחלקה) בקו האמצע שלהם, כדי שלא יפוצלו לתווים."""
    if len(values) < 3:
        return values
    smooth = median_smooth(values, 5)
    points = turning_points(smooth, VIBRATO_DEPTH[0])
    halves: list[tuple[int, int, float, float]] = []   # (התחלה, סוף, אמצע, משרעת)
    runs: list[list[tuple[int, int, float, float]]] = []
    for a, b in zip(points, points[1:]):
        depth = abs(float(smooth[b] - smooth[a]))
        mid = float(smooth[a] + smooth[b]) / 2.0
        valid = (
            VIBRATO_HALF_SEC[0] <= (b - a) * FRAME_SEC <= VIBRATO_HALF_SEC[1]
            and VIBRATO_DEPTH[0] <= depth <= VIBRATO_DEPTH[1]
            and float(np.mean(np.abs(smooth[a:b + 1] - mid) < depth / 4.0)) >= VIBRATO_MID_SHARE
        )
        if valid:
            halves.append((a, b, mid, depth))
        else:
            runs.append(halves)
            halves = []
    runs.append(halves)

    result = values.copy()
    for run in runs:
        if len(run) < VIBRATO_MIN_HALVES:
            continue
        centers = [(a + b) / 2.0 for a, b, _, _ in run]
        mids = [mid for _, _, mid, _ in run]
        start, end = run[0][0], run[-1][1]
        result[start:end + 1] = np.interp(np.arange(start, end + 1), centers, mids)
        # שולי הקטע: עד חצי מחזור לפני ואחרי, כל עוד הגובה נשאר בתוך תחום התנודה
        for edge, step, (_, _, mid, depth) in ((start, -1, run[0]), (end, 1, run[-1])):
            for offset in range(1, int(VIBRATO_HALF_SEC[1] / FRAME_SEC) + 1):
                idx = edge + step * offset
                if not 0 <= idx < len(values) or abs(values[idx] - mid) > depth / 2.0 + 0.35:
                    break
                result[idx] = mid
    return result


def split_region(values: np.ndarray) -> list[tuple[int, int]]:
    """מפצל רצף קולי לתווים לפי שינוי גובה שנמשך זמן מספיק."""
    smooth = median_smooth(values, int(round(SMOOTH_SEC / FRAME_SEC)) | 1)
    hold = max(1, int(round(SPLIT_HOLD_SEC / FRAME_SEC)))
    segments: list[tuple[int, int]] = []
    start = 0
    deviating = 0
    for idx in range(1, len(smooth)):
        stable_end = idx - deviating
        center = float(np.median(smooth[start:stable_end]))
        if abs(smooth[idx] - center) > SPLIT_SEMITONES:
            deviating += 1
            if deviating >= hold:
                cut = idx - deviating + 1
                segments.append((start, cut))
                start = cut
                deviating = 0
        else:
            deviating = 0
    segments.append((start, len(smooth)))
    return segments


def segment_notes(midi: np.ndarray) -> list[tuple[float, float, int]]:
    """הופך עקומת MIDI לרשימת (התחלה בשניות, סוף בשניות, גובה)."""
    raw: list[list] = []
    for region_start, region_end in voiced_regions(midi):
        values = flatten_vibrato(midi[region_start:region_end])
        for seg_start, seg_end in split_region(values):
            pitch = int(round(float(np.median(values[seg_start:seg_end]))))
            raw.append([(region_start + seg_start) * FRAME_SEC, (region_start + seg_end) * FRAME_SEC, pitch])

    merged: list[list] = []
    for note in raw:
        prev = merged[-1] if merged else None
        if prev and note[2] == prev[2] and note[0] - prev[1] <= MERGE_GAP_SEC:
            prev[1] = note[1]
        else:
            merged.append(note)

    kept: list[list] = []
    bridge_end = 0.0            # סוף רצף הריצוד שנזרק וצמוד לתו האחרון שנשמר
    for note in merged:
        prev = kept[-1] if kept else None
        reach = max(prev[1], bridge_end) if prev else 0.0
        touching = prev is not None and note[0] - reach <= MERGE_GAP_SEC
        if note[1] - note[0] < MIN_NOTE_SEC:
            if touching:
                bridge_end = note[1]
            continue
        # אחרי זריקת ריצוד קצר, שני חלקי אותו תו מתחברים בחזרה (שקט אמיתי מפריד ביניהם)
        if touching and note[2] == prev[2]:
            prev[1] = note[1]
        else:
            kept.append(note)
    return [(float(a), float(b), int(p)) for a, b, p in kept]


def notes_to_beats(notes: list[tuple[float, float, int]], tempo: float) -> list[dict]:
    """ממיר שניות לפעימות, מעגל לרשת ומונע חפיפה בין תווים."""
    result: list[dict] = []
    prev_end = 0.0
    for start_sec, end_sec, pitch in notes:
        start = max(prev_end, round(start_sec * tempo / 60.0 / BEAT_GRID) * BEAT_GRID)
        end = max(start + BEAT_GRID, round(end_sec * tempo / 60.0 / BEAT_GRID) * BEAT_GRID)
        result.append({"start": start, "len": end - start, "pitch": pitch, "lyric": ""})
        prev_end = end
    return result


def transcribe_audio(
    path: Path,
    tempo: float,
    report: Optional[Callable[[str, float | None], None]] = None,
) -> dict:
    """מתמלל הקלטת שירה חד-קולית: מחזיר {"notes": [...], "tempo": tempo}."""
    tell = report or (lambda message, progress=None: None)
    tell("טוען את ההקלטה…", 0.1)
    audio = load_audio(Path(path))
    if len(audio) < FRAME_LENGTH or float(np.abs(audio).max()) < 1e-4:
        raise RuntimeError("ההקלטה ריקה או קצרה מדי")
    tell("מזהה גובה צליל…", 0.3)
    midi = track_pitch(audio)
    tell("מפצל לתווים…", 0.85)
    notes = notes_to_beats(segment_notes(midi), tempo)
    if not notes:
        raise RuntimeError("לא זוהו תווים בהקלטה (נדרשת שירה של קול יחיד, בלי ליווי)")
    return {"notes": notes, "tempo": tempo}
