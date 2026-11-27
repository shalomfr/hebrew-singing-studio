# -*- coding: utf-8 -*-
"""מנוע שירה גברי DiffSinger ONNX (TIGER v106 Reflow + pitch.onnx + dur.onnx)."""
from __future__ import annotations

import hashlib
import json
import os
import secrets
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import numpy as np
import onnxruntime as ort
import soundfile as sf

from hebrew_phonemes import VOWEL_PHONEMES, analyze_syllable

SAMPLE_RATE = 44100
HOP_SIZE = 512
FRAME_SEC = HOP_SIZE / SAMPLE_RATE
HIDDEN_SIZE = 256
HEAD_SP_FRAMES = 20
TAIL_SP_FRAMES = 30
MAX_CONSONANT_FRAMES = 7        # תקרת עיצור (~81ms) ללגאטו חלק ללא תקיעות
MALE_HIGH_MIDI_THRESHOLD = 65.0  # חציון מעל F4 -> מוריד אוטומטית אוקטבה לטווח טנור גברי
MALE_LOW_MIDI_THRESHOLD = 48.0   # חציון מתחת ל-C3 -> מעלה אוטומטית אוקטבה
MIN_PAUSE_FRAMES = 3             # רווח קצר מזה נבלע בתו הקודם (לגאטו)
PHRASE_SPLIT_GAP_SEC = 0.65
SUNG_PITCH_RANGE = (36, 84)      # C2..C6: מחוץ לזה המודל קורס או מחזיר רעש רווי
BREATH_GAP_SEC = 0.25
MODEL_MAX_DEPTH = 0.6            # max_depth מתוך dsconfig.yaml של המודל האקוסטי
VELOCITY_RANGE = (0.5, 2.0)      # טווח מתיחת הזמן שעליו אומן המודל
# עקומות שהמשתמש צייר על התו: (מינימום, מקסימום) לערך
CURVE_LIMITS = {"pitch": (-12.0, 12.0), "vib": (0.0, 2.0), "dyn": (-48.0, 12.0)}
GAIN_LIMITS = (-48.0, 12.0)      # עוצמת תו ב-dB
VIBRATO_HZ = 5.5

PROJECT_DIR = Path(__file__).resolve().parent
DEFAULT_MODEL_DIR = PROJECT_DIR / "models" / "tiger" / "TIGER_DS_v106_PACK" / "Voice Library" / "TIGER_DS_v106"
PHRASE_CACHE_DIR = Path(os.environ.get("SHIRA_DATA_DIR") or PROJECT_DIR) / "cache" / "phrases"
PHRASE_CACHE_MAX_BYTES = 300 * 1024 * 1024
PHRASE_CACHE_MAX_FILES = 600
PHRASE_CACHE_VERSION = 1         # להעלות בכל שינוי בצינור הסינתזה כדי לפסול מטמון ישן

# תנועות לצורך חלוקת משכים (כולל תנועות שנכתבות ישירות בסוגריים מרובעים)
ENGINE_VOWELS = frozenset(VOWEL_PHONEMES) | frozenset(
    "a aa ae ah ao aw ax ay ee eh er ey ih iy oh oo ow oy uh uw".split()
)

KNOWN_SPEAKERS = (
    "tiger_vinyl", "tiger_fresh", "tiger_electric", "tiger_disco",
    "tiger_glam", "tiger_mystic", "tiger_royal",
)


def discover_speakers(model_dir: Path) -> tuple[str, ...]:
    """מחזיר את כל הזמרים שיש להם קובץ emb גם למודל האקוסטי, גם למשכים וגם לגובה."""
    folders = ("dsacoustic", "dsdur/files", "dspitch/files")
    found = set.intersection(*({p.stem for p in (model_dir / sub).glob("*.emb")} for sub in folders))
    ordered = [s for s in KNOWN_SPEAKERS if s in found]
    return tuple(ordered + sorted(found - set(ordered)))


# אם בנק הקול חסר, נשארים עם הרשימה הידועה (הטעינה עצמה תיתן שגיאה ברורה)
VALID_SPEAKERS = discover_speakers(DEFAULT_MODEL_DIR) or KNOWN_SPEAKERS


def select_providers(available: list[str] | None = None) -> list[str]:
    """בוחר CUDA/DirectML אם onnxruntime מציע אותם, ותמיד CPU כגיבוי."""
    if available is None:
        available = ort.get_available_providers()
    gpu = [p for p in ("CUDAExecutionProvider", "DmlExecutionProvider") if p in available]
    return gpu + ["CPUExecutionProvider"]


@dataclass(frozen=True)
class RenderConfig:
    """הגדרות יצירת השירה הגברית ב-TIGER v106."""

    r_style: str = "rolled"         # "rolled" (dx) | "guttural" (rx)
    speaker: str = "tiger_vinyl"    # קול גברי בוגר ועמוק כברירת מחדל
    expr: float = 1.0               # עוצמת הבעה וויברטו במודל pitch.onnx (0.0..1.5)
    gender: float = 0.0             # עובי קול (-4.0..4.0; 0 = טבעי של הזמר)
    steps: int = 25                 # צעדי דיפוזיה Reflow (10..30)
    octave_shift: int | None = None  # None = אוטומטי לטווח גבר, או -12/0/+12 ידני
    havara: str = "sefaradi"        # הגייה: "sefaradi" | "litai" | "chasidi"
    holam_lita: str = "ey"          # חולם בהגייה ליטאית: "ey" | "oy"
    depth: float = 0.6              # עומק הדיפוזיה (עד max_depth של המודל)
    pitch_steps: int = 12           # צעדי דיפוזיה במודל הגובה
    velocity: float = 1.0           # מהירות עיצורים (0.5..2.0)


@dataclass(frozen=True)
class RenderResult:
    """תוצאת רינדור השירה."""

    filename: str
    pitch_shift_applied: int
    phoneme_preview: list[dict[str, str]]
    warnings: list[str] = field(default_factory=list)


def load_phoneme_txt(path: Path) -> dict[str, int]:
    """קורא קובץ phonemes.txt למילון {פונמה: אינדקס שורה}."""
    lines = [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    return {ph: idx for idx, ph in enumerate(lines)}


def create_session(path: Path, providers: list[str]) -> ort.InferenceSession:
    """יוצר session של ONNX; אם ה-GPU נכשל חוזר ל-CPU."""
    if providers != ["CPUExecutionProvider"]:
        options = ort.SessionOptions()
        if "DmlExecutionProvider" in providers:
            options.enable_mem_pattern = False
            options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        try:
            return ort.InferenceSession(str(path), sess_options=options, providers=providers)
        except Exception:  # noqa: BLE001
            pass
    return ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])


class TigerSingerPool:
    """מטמון Thread-Safe חד-פעמי של מודלי ONNX הגבריים של TIGER v106."""

    def __init__(self, model_dir: Path) -> None:
        self._dir = model_dir
        self._lock = threading.Lock()
        self._loaded = False
        self.run_lock = threading.Lock()  # DirectML אינו תומך בהרצות מקבילות על אותו session
        self.providers: list[str] = []
        self.speakers: tuple[str, ...] = ()
        self.ph_ac_map: dict[str, int] = {}
        self.ph_dur_map: dict[str, int] = {}
        self.ph_pitch_map: dict[str, int] = {}
        self.sessions: dict[str, ort.InferenceSession] = {}
        self.dur_embeds: dict[str, np.ndarray] = {}
        self.pitch_embeds: dict[str, np.ndarray] = {}
        self.ac_embeds: dict[str, np.ndarray] = {}

    @property
    def model_dir(self) -> Path:
        """תיקיית בנק הקול."""
        return self._dir

    def ensure_loaded(self) -> None:
        """טוען את כל מודלי ONNX פעם אחת בלבד בצורה מוגנת מפני Race Conditions."""
        if self._loaded:
            return
        with self._lock:
            if self._loaded:
                return
            if not (self._dir / "dsacoustic/acoustic.onnx").exists():
                raise RuntimeError(f"חסר בנק הקול הגברי TIGER בתיקייה: {self._dir}")

            self.ph_ac_map = load_phoneme_txt(self._dir / "dsacoustic/phonemes.txt")
            self.ph_dur_map = load_phoneme_txt(self._dir / "dsdur/files/phonemes.txt")
            self.ph_pitch_map = load_phoneme_txt(self._dir / "dspitch/files/phonemes.txt")

            model_paths = {
                "ling_dur": "dsdur/files/linguistic.onnx",
                "dur": "dsdur/files/dur.onnx",
                "ling_pitch": "dspitch/files/linguistic.onnx",
                "pitch": "dspitch/files/pitch.onnx",
                "acoustic": "dsacoustic/acoustic.onnx",
                "vocoder": "dsvocoder/tgm_hifigan.onnx",
            }
            providers = select_providers()
            for name, rel_path in model_paths.items():
                self.sessions[name] = create_session(self._dir / rel_path, providers)
            self.providers = self.sessions["acoustic"].get_providers()

            self.speakers = discover_speakers(self._dir)
            for spk in self.speakers:
                self.dur_embeds[spk] = np.frombuffer(
                    (self._dir / f"dsdur/files/{spk}.emb").read_bytes(), dtype=np.float32
                ).copy()
                self.pitch_embeds[spk] = np.frombuffer(
                    (self._dir / f"dspitch/files/{spk}.emb").read_bytes(), dtype=np.float32
                ).copy()
                self.ac_embeds[spk] = np.frombuffer(
                    (self._dir / f"dsacoustic/{spk}.emb").read_bytes(), dtype=np.float32
                ).copy()

            self._loaded = True


def midi_to_hz(midi_values: np.ndarray) -> np.ndarray:
    """ממיר מערך MIDI לתדרים בהרץ."""
    return 440.0 * (2.0 ** ((midi_values - 69.0) / 12.0))


def make_monophonic(notes: list[dict]) -> tuple[list[dict], int]:
    """מסדר את התווים לקו קולי יחיד: תו מושר חופף מקצר את הקודם. מחזיר (תווים, מספר שתוקנו).

    תווים בלי מילה אינם מושרים ולכן אינם מקצרים תווים אחרים, אבל נשמרים כדי לנתק מליסמה.
    בשני תווים עם אותה התחלה נשאר זה שיש בו מילה (ולא '-'), ובתיקו - הגבוה.
    """

    def rank(note: dict) -> tuple:
        lyric = (note.get("lyric") or "").strip()
        return (float(note["start"]), lyric not in ("", "-"), lyric != "", int(note["pitch"]))

    result: list[dict] = []
    last_sung: int | None = None
    fixed = 0
    # תו מושתק אינו מושר ואינו מקצר תווים אחרים
    notes = [{**n, "lyric": ""} if n.get("muted") else n for n in notes]
    for note in sorted(notes, key=rank):
        if float(note["len"]) <= 0:
            continue
        current = dict(note)
        if not (current.get("lyric") or "").strip():
            result.append(current)
            continue
        if last_sung is not None:
            prev = result[last_sung]
            prev_start, start = float(prev["start"]), float(current["start"])
            if prev_start + float(prev["len"]) > start + 1e-6:
                fixed += 1
                if start - prev_start > 1e-6:
                    prev["len"] = start - prev_start
                else:
                    # אותה נקודת התחלה: התו המאוחר בדירוג מחליף את הקודם
                    del result[last_sung]
        result.append(current)
        last_sung = len(result) - 1
    return result, fixed


def group_runs(notes: list[dict], max_gap_beats: float | None = None) -> list[list[dict]]:
    """מקבץ תווים להברות (תו ראשי + תווי המשך '-').

    תו המשך שמתחיל אחרי הפסקה ארוכה מ-max_gap_beats אינו נצמד להברה (ואינו מושר).
    """
    ordered = sorted(notes, key=lambda n: float(n["start"]))
    runs: list[list[dict]] = []
    current: list[dict] | None = None
    for note in ordered:
        lyric = (note.get("lyric") or "").strip()
        if not lyric:
            current = None
            continue
        if lyric == "-":
            if current is not None and max_gap_beats is not None:
                prev_end = float(current[-1]["start"]) + float(current[-1]["len"])
                if float(note["start"]) - prev_end > max_gap_beats + 1e-6:
                    current = None
            if current is not None:
                current.append(note)
            continue
        current = [note]
        runs.append(current)
    return runs


def clamp_run_pitches(runs: list[list[dict]], shift: int) -> tuple[list[list[dict]], int]:
    """מגביל את הגובה שאחרי ההסטה לטווח המודל. מחזיר (עותק, מספר התווים שהוגבלו)."""
    low, high = SUNG_PITCH_RANGE
    count = 0
    result: list[list[dict]] = []
    for run in runs:
        new_run = []
        for note in run:
            target = float(note["pitch"]) + shift
            limited = min(high, max(low, target))
            if limited != target:
                count += 1
                note = {**note, "pitch": limited - shift}
            new_run.append(note)
        result.append(new_run)
    return result, count


def split_into_phrases(runs: list[list[dict]], sec_per_beat: float) -> list[list[list[dict]]]:
    """מפצל את השיר לפראזות נפרדות בכל רווח ארוך מ-0.65 שניות."""
    if not runs:
        return []
    phrases: list[list[list[dict]]] = [[runs[0]]]
    for run in runs[1:]:
        prev_end = (phrases[-1][-1][-1]["start"] + phrases[-1][-1][-1]["len"]) * sec_per_beat
        cur_start = run[0]["start"] * sec_per_beat
        if cur_start - prev_end > PHRASE_SPLIT_GAP_SEC:
            phrases.append([run])
        else:
            phrases[-1].append(run)
    return phrases


def resolve_phonemes(
    run: list[dict], cfg: RenderConfig, valid_phonemes: set[str] | dict[str, int]
) -> tuple[list[str], list[str]]:
    """ממיר את מילת ההברה לפונמות ומחזיר גם אזהרות (כולל פונמות שהמודל לא מכיר)."""
    lyric = run[0]["lyric"].strip()
    analysis = analyze_syllable(
        lyric,
        r_style=cfg.r_style,
        havara=cfg.havara,
        holam_lita=cfg.holam_lita,
        word_final=any(bool(note.get("wordEnd")) for note in run),
    )
    warnings = [f"«{lyric}»: {w}" for w in analysis.get("warnings", [])]
    phones: list[str] = []
    for ph in analysis["phonemes"]:
        if ph in valid_phonemes and ph != "<PAD>":
            phones.append(ph)
        else:
            warnings.append(f"«{lyric}»: הפונמה '{ph}' אינה מוכרת למודל והוחלפה ב-'a'")
            phones.append("a")
    return phones or ["a"], warnings


def clamp_velocity(value: object, default: float) -> float:
    """מגביל ערך velocity לטווח המודל; ערך חסר או לא תקין מוחלף בברירת המחדל."""
    try:
        number = float(default if value is None else value)
    except (TypeError, ValueError):
        number = float(default)
    if not np.isfinite(number):
        number = 1.0
    return float(min(VELOCITY_RANGE[1], max(VELOCITY_RANGE[0], number)))


def curve_points(note: dict, name: str) -> tuple[np.ndarray, np.ndarray] | None:
    """קורא עקומה [[x, y], ...] (x בין 0 ל-1 לאורך התו). קלט לא תקין מתעלמים ממנו."""
    curves = note.get("curves")
    raw = curves.get(name) if isinstance(curves, dict) else None
    if not isinstance(raw, list):
        return None
    low, high = CURVE_LIMITS[name]
    points = []
    for item in raw[:1000]:
        try:
            x, y = float(item[0]), float(item[1])
        except (TypeError, ValueError, IndexError, KeyError):
            continue
        if np.isfinite(x) and np.isfinite(y):
            points.append((min(1.0, max(0.0, x)), min(high, max(low, y))))
    if not points:
        return None
    points.sort(key=lambda p: p[0])
    xs, ys = zip(*points)
    return np.array(xs), np.array(ys)


def note_gain_db(note: dict) -> float:
    """עוצמת התו ב-dB (0 כשאין או כשהערך לא תקין)."""
    try:
        value = float(note.get("gain") or 0.0)
    except (TypeError, ValueError):
        return 0.0
    if not np.isfinite(value):
        return 0.0
    return float(min(GAIN_LIMITS[1], max(GAIN_LIMITS[0], value)))


def expression_curves(
    segments: list[tuple[dict, int, int]], total_frames: int, phrase_start_beat: float, sec_per_beat: float
) -> dict[str, np.ndarray]:
    """בונה עקומות לפי פריימים: הסטת גובה (חצאי טונים) ועוצמה (dB). מחזיר רק עקומות שאינן אפס.

    segments = (תו, פריים ראשון, מספר פריימים).
    """
    pitch = np.zeros(total_frames, dtype=np.float32)
    gain = np.zeros(total_frames, dtype=np.float32)
    for note, first, count in segments:
        bend, vib, dyn = (curve_points(note, name) for name in ("pitch", "vib", "dyn"))
        level = note_gain_db(note)
        if bend is None and vib is None and dyn is None and level == 0.0:
            continue
        # המקום היחסי של כל פריים בתוך התו, לפי הזמן האמיתי שלו
        seconds = np.arange(first - HEAD_SP_FRAMES, first - HEAD_SP_FRAMES + count) * FRAME_SEC - (float(note["start"]) - phrase_start_beat) * sec_per_beat
        x = np.clip(seconds / max(1e-6, float(note["len"]) * sec_per_beat), 0.0, 1.0)
        span = slice(first, first + count)
        if bend is not None:
            pitch[span] += np.interp(x, *bend).astype(np.float32)
        if vib is not None:
            wave = np.sin(2.0 * np.pi * VIBRATO_HZ * np.maximum(seconds, 0.0))
            pitch[span] += (np.interp(x, *vib) * wave).astype(np.float32)
        gain[span] += level
        if dyn is not None:
            gain[span] += np.interp(x, *dyn).astype(np.float32)
    result = {}
    if np.any(pitch):
        result["pitch_offset"] = pitch
    if np.any(gain):
        result["gain_db"] = gain
    return result


def apply_gain(wav: np.ndarray, gain_db: np.ndarray) -> np.ndarray:
    """מחיל עקומת עוצמה (ערך לכל פריים) על הגל, במעברים חלקים בין פריימים."""
    frames = np.arange(len(wav)) / HOP_SIZE - 0.5
    envelope = np.interp(frames, np.arange(len(gain_db)), 10.0 ** (gain_db.astype(np.float64) / 20.0))
    return wav * envelope


def build_phrase_tensors(
    phrase_runs: list[list[dict]],
    sec_per_beat: float,
    pitch_offset: int,
    cfg: RenderConfig,
    valid_phonemes: set[str] | dict[str, int],
) -> tuple[dict, float, list[dict[str, str]], list[str]]:
    """בונה מערכי פונמות ותווים מסונכרנים לפריימים (כולל note_rest למודל הגובה).

    כל גבולות הפריימים מחושבים ביחס לתחילת הפראזה (ולא בצבירת משכים), כך שתו קצר
    שהוארך למינימום נבלע בתו שאחריו ואינו מזיז את התזמון.
    """
    phrase_start_beat = float(phrase_runs[0][0]["start"])
    phrase_start_sec = phrase_start_beat * sec_per_beat

    def to_frame(beat: float) -> int:
        return int(round(round(beat - phrase_start_beat, 6) * sec_per_beat / FRAME_SEC))

    first_midi = float(phrase_runs[0][0]["pitch"]) + pitch_offset
    default_vel = clamp_velocity(cfg.velocity, 1.0)

    ph_list: list[str] = ["SP"]
    ph_midi: list[int] = [int(round(first_midi))]
    word_div: list[int] = [1]
    word_dur: list[int] = [HEAD_SP_FRAMES]
    note_midi: list[float] = [first_midi]
    note_rest: list[bool] = [True]
    note_dur: list[int] = [HEAD_SP_FRAMES]
    note_vel: list[float] = [default_vel]
    preview: list[dict[str, str]] = []
    warnings: list[str] = []

    cursor_frame = 0
    segments: list[tuple[dict, int, int]] = []     # (תו, פריים ראשון כולל ראש, מספר פריימים)
    for run in phrase_runs:
        phones, run_warnings = resolve_phonemes(run, cfg, valid_phonemes)
        warnings.extend(run_warnings)
        preview.append({"lyric": run[0]["lyric"].strip(), "phonemes": " ".join(phones)})

        gap_frames = to_frame(float(run[0]["start"])) - cursor_frame
        if gap_frames >= MIN_PAUSE_FRAMES:
            pause_ph = "AP" if gap_frames * FRAME_SEC >= BREATH_GAP_SEC else "SP"
            p_midi = float(run[0]["pitch"]) + pitch_offset
            ph_list.append(pause_ph)
            ph_midi.append(int(round(p_midi)))
            word_div.append(1)
            word_dur.append(gap_frames)
            note_midi.append(p_midi)
            note_rest.append(True)
            note_dur.append(gap_frames)
            note_vel.append(default_vel)
            cursor_frame += gap_frames
        elif gap_frames > 0:
            # רווח זעיר: מאריכים את התו הקודם כדי שהתו הבא יתחיל בזמן
            word_dur[-1] += gap_frames
            note_dur[-1] += gap_frames
            cursor_frame += gap_frames

        run_start_frame = cursor_frame
        for i, note in enumerate(run):
            if i + 1 < len(run):
                # בתוך מליסמה כל תו נמשך עד תחילת הבא
                end_frame = to_frame(float(run[i + 1]["start"]))
                min_frames = 1
            else:
                end_frame = to_frame(float(note["start"]) + float(note["len"]))
                # לכל פונמה בהברה נדרש לפחות פריים אחד
                min_frames = max(1, len(phones) - (cursor_frame - run_start_frame))
            nf = max(min_frames, end_frame - cursor_frame)
            segments.append((note, HEAD_SP_FRAMES + cursor_frame, nf))
            note_midi.append(float(note["pitch"]) + pitch_offset)
            note_rest.append(False)
            note_dur.append(nf)
            note_vel.append(clamp_velocity(note.get("velocity"), default_vel))
            cursor_frame += nf

        base_midi = int(round(float(run[0]["pitch"]) + pitch_offset))
        for ph in phones:
            ph_list.append(ph)
            ph_midi.append(base_midi)
        word_div.append(len(phones))
        word_dur.append(cursor_frame - run_start_frame)

    last_midi = float(phrase_runs[-1][-1]["pitch"]) + pitch_offset
    ph_list.append("SP")
    ph_midi.append(int(round(last_midi)))
    word_div.append(1)
    word_dur.append(TAIL_SP_FRAMES)
    note_midi.append(last_midi)
    note_rest.append(True)
    note_dur.append(TAIL_SP_FRAMES)
    note_vel.append(default_vel)

    tensors = {
        "ph_list": ph_list,
        "ph_midi": np.array([ph_midi], dtype=np.int64),
        "word_div": np.array([word_div], dtype=np.int64),
        "word_dur": np.array([word_dur], dtype=np.int64),
        "note_midi": np.array([note_midi], dtype=np.float32),
        "note_rest": np.array([note_rest], dtype=bool),
        "note_dur": np.array([note_dur], dtype=np.int64),
        "note_velocity": np.array([note_vel], dtype=np.float32),
    }
    # נוסף רק כשיש עקומות, כך שמפתחות המטמון של שירים בלעדיהן לא משתנים
    tensors.update(expression_curves(segments, sum(note_dur), phrase_start_beat, sec_per_beat))
    return tensors, phrase_start_sec, preview, warnings


def resolve_male_pitch_shift(runs: list[list[dict]], octave_shift: int | None) -> int:
    """קובע הסטת אוקטבה לטווח גברי טבעי (אוטומטית או לפי בחירת המשתמש)."""
    if octave_shift is not None:
        return int(octave_shift)
    pitches = [float(note["pitch"]) for run in runs for note in run]
    median_pitch = float(np.median(pitches)) if pitches else 60.0
    if median_pitch > MALE_HIGH_MIDI_THRESHOLD:
        return -12
    if median_pitch < MALE_LOW_MIDI_THRESHOLD:
        return 12
    return 0


def fit_to_target(rounded: np.ndarray, target_frames: int) -> np.ndarray:
    """בהברות קצרות מאוד: מקצץ מהפונמות הארוכות עד שהסכום שווה בדיוק למשך ההברה."""
    while int(rounded.sum()) > target_frames and int(rounded.max()) > 1:
        rounded[int(np.argmax(rounded))] -= 1
    return rounded


def cap_syllable_consonants(rounded: np.ndarray, chunk_phones: list[str], target_frames: int) -> np.ndarray:
    """מגביל משך עיצורים ומעביר את היתרה לתנועה למניעת תקיעות וגמגום."""
    v_pos = next((i for i, ph in enumerate(chunk_phones) if ph in ENGINE_VOWELS), None)
    if v_pos is None or len(chunk_phones) <= 1:
        diff = target_frames - int(rounded.sum())
        if diff != 0:
            idx_max = int(np.argmax(rounded))
            rounded[idx_max] = max(1, rounded[idx_max] + diff)
        return fit_to_target(rounded, target_frames)

    cons_cap = min(MAX_CONSONANT_FRAMES, max(2, target_frames // 4))
    for i, ph in enumerate(chunk_phones):
        if ph not in ENGINE_VOWELS and rounded[i] > cons_cap:
            rounded[i] = cons_cap
    diff = target_frames - int(rounded.sum())
    rounded[v_pos] = max(1, rounded[v_pos] + diff)
    return fit_to_target(rounded, target_frames)


def normalize_phoneme_durations(raw_dur: np.ndarray, seq: dict) -> np.ndarray:
    """מנרמל משכי פונמות חזויים עם תקרת עיצור כך שכל הברה תזרום בדיוק במשך התווים שלה."""
    ph_dur_int = np.zeros(len(raw_dur), dtype=np.int64)
    idx = 0
    for count, target_frames in zip(seq["word_div"][0], seq["word_dur"][0]):
        chunk = np.maximum(raw_dur[idx : idx + count], 0.5).astype(np.float64)
        scaled = chunk * (float(target_frames) / float(chunk.sum()))
        rounded = np.maximum(1, np.round(scaled).astype(np.int64))
        chunk_phones = seq["ph_list"][idx : idx + count]
        ph_dur_int[idx : idx + count] = cap_syllable_consonants(rounded, chunk_phones, int(target_frames))
        idx += count
    return ph_dur_int[None, :]


def run_phrase_inference(pool: TigerSingerPool, seq: dict, cfg: RenderConfig) -> np.ndarray:
    """מריץ את 3 שלבי TIGER v106: dur.onnx -> pitch.onnx (נוירוני!) -> acoustic.onnx + tgm_hifigan."""
    spk = cfg.speaker if cfg.speaker in pool.speakers else "tiger_vinyl"
    dur_tokens = np.array([[pool.ph_dur_map[p] for p in seq["ph_list"]]], dtype=np.int64)
    pitch_tokens = np.array([[pool.ph_pitch_map[p] for p in seq["ph_list"]]], dtype=np.int64)
    ac_tokens = np.array([[pool.ph_ac_map[p] for p in seq["ph_list"]]], dtype=np.int64)

    # 1. חיזוי משכי פונמות
    enc_dur, x_masks = pool.sessions["ling_dur"].run(
        ["encoder_out", "x_masks"],
        {"tokens": dur_tokens, "word_div": seq["word_div"], "word_dur": seq["word_dur"]},
    )
    dur_emb = np.broadcast_to(pool.dur_embeds[spk][None, None, :], (1, dur_tokens.shape[1], HIDDEN_SIZE)).astype(np.float32)
    raw_dur = pool.sessions["dur"].run(
        ["ph_dur_pred"],
        {"encoder_out": enc_dur, "x_masks": x_masks, "ph_midi": seq["ph_midi"], "spk_embed": dur_emb},
    )[0][0]
    ph_dur = normalize_phoneme_durations(raw_dur, seq)
    total_frames = int(ph_dur.sum())

    # 2. חיזוי עקומת גובה אנושית וטבעית ב-pitch.onnx (Reflow pitch predictor)
    base_pitch = np.repeat(seq["note_midi"][0], seq["note_dur"][0]).astype(np.float32)[:total_frames][None, :]
    enc_pitch, _ = pool.sessions["ling_pitch"].run(
        ["encoder_out", "x_masks"],
        {"tokens": pitch_tokens, "ph_dur": ph_dur},
    )
    pitch_emb = np.broadcast_to(pool.pitch_embeds[spk][None, None, :], (1, total_frames, HIDDEN_SIZE)).astype(np.float32)
    pitch_pred = pool.sessions["pitch"].run(
        ["pitch_pred"],
        {
            "encoder_out": enc_pitch,
            "ph_dur": ph_dur,
            "note_midi": seq["note_midi"],
            "note_rest": seq["note_rest"],
            "note_dur": seq["note_dur"],
            "pitch": base_pitch,
            "expr": np.full((1, total_frames), float(cfg.expr), dtype=np.float32),
            "retake": np.ones((1, total_frames), dtype=bool),
            "spk_embed": pitch_emb,
            "steps": np.array(max(1, min(100, int(cfg.pitch_steps))), dtype=np.int64),
        },
    )[0]
    pitch_midi = (base_pitch + pitch_pred if float(np.median(np.abs(pitch_pred))) < 20.0 else pitch_pred).astype(np.float32)
    if "pitch_offset" in seq:
        offset = np.zeros(pitch_midi.shape[-1], dtype=np.float32)
        count = min(len(offset), len(seq["pitch_offset"]))
        offset[:count] = seq["pitch_offset"][:count]
        pitch_midi = (pitch_midi + offset[None, :]).astype(np.float32)
    f0_hz = midi_to_hz(pitch_midi).astype(np.float32)

    # 3. מודל אקוסטי Reflow + ווקודר גברי tgm_hifigan
    ac_emb = np.broadcast_to(pool.ac_embeds[spk][None, None, :], (1, total_frames, HIDDEN_SIZE)).astype(np.float32)
    velocity = np.repeat(seq["note_velocity"][0], seq["note_dur"][0]).astype(np.float32)[:total_frames][None, :]
    mel = pool.sessions["acoustic"].run(
        ["mel"],
        {
            "tokens": ac_tokens,
            "durations": ph_dur,
            "f0": f0_hz,
            "gender": np.full((1, total_frames), float(cfg.gender), dtype=np.float32),
            "velocity": velocity,
            "spk_embed": ac_emb,
            "depth": np.array(max(0.1, min(MODEL_MAX_DEPTH, float(cfg.depth))), dtype=np.float32),
            "steps": np.array(int(cfg.steps), dtype=np.int64),
        },
    )[0]
    wav = pool.sessions["vocoder"].run(["waveform"], {"mel": mel, "f0": f0_hz})[0].reshape(-1).astype(np.float64)
    if "gain_db" in seq:
        wav = apply_gain(wav, seq["gain_db"])
    return wav[HEAD_SP_FRAMES * HOP_SIZE :]


def phrase_cache_key(seq: dict, cfg: RenderConfig, model_id: str) -> str:
    """גיבוב של תוכן הפראזה (תזמון יחסי לתחילתה) וההגדרות המשפיעות על הצליל.

    r_style, הגייה, הסטת אוקטבה ו-velocity כבר מגולמים בתוך המערכים עצמם.
    """
    payload = {
        "version": PHRASE_CACHE_VERSION,
        "model": model_id,
        "seq": {k: (v if isinstance(v, list) else v.tolist()) for k, v in seq.items()},
        "speaker": cfg.speaker,
        "expr": round(float(cfg.expr), 4),
        "gender": round(float(cfg.gender), 4),
        "steps": int(cfg.steps),
        "depth": round(float(cfg.depth), 4),
        "pitch_steps": int(cfg.pitch_steps),
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()[:32]


def load_cached_phrase(key: str) -> np.ndarray | None:
    """טוען פראזה מהמטמון (ומרענן את זמן השימוש), או None אם אין או שהקובץ פגום."""
    path = PHRASE_CACHE_DIR / f"{key}.npy"
    try:
        wav = np.load(path, allow_pickle=False).astype(np.float64)
    except (OSError, ValueError, EOFError):
        return None
    try:
        os.utime(path)
    except OSError:
        pass
    return wav if wav.ndim == 1 and wav.size else None


def store_cached_phrase(key: str, wav: np.ndarray) -> None:
    """שומר פראזה בכתיבה אטומית וגוזם את המטמון. כשל כתיבה אינו מפיל את הרינדור."""
    tmp = PHRASE_CACHE_DIR / f"{key}.{secrets.token_hex(4)}.tmp"
    try:
        PHRASE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        with open(tmp, "wb") as handle:
            np.save(handle, wav.astype(np.float32), allow_pickle=False)
        os.replace(tmp, PHRASE_CACHE_DIR / f"{key}.npy")
        prune_phrase_cache()
    except OSError:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass


def prune_phrase_cache() -> None:
    """מוחק את הפראזות שלא נעשה בהן שימוש הכי הרבה זמן, עד שהמטמון בתוך המגבלות."""
    entries = []
    for path in PHRASE_CACHE_DIR.glob("*.npy"):
        try:
            stat = path.stat()
        except OSError:
            continue
        entries.append((stat.st_mtime, stat.st_size, path))
    entries.sort(key=lambda e: e[0], reverse=True)
    total = 0
    for count, (_, size, path) in enumerate(entries, start=1):
        total += size
        if total > PHRASE_CACHE_MAX_BYTES or count > PHRASE_CACHE_MAX_FILES:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass


def model_fingerprint(pool: TigerSingerPool) -> str:
    """מזהה את בנק הקול כדי שהחלפת מודל תפסול את המטמון."""
    model_dir = getattr(pool, "model_dir", None)
    if model_dir is None:
        return "unknown"
    parts = [str(model_dir)]
    for rel in ("dsacoustic/acoustic.onnx", "dspitch/files/pitch.onnx", "dsvocoder/tgm_hifigan.onnx"):
        path = model_dir / rel
        parts.append(str(path.stat().st_size) if path.exists() else "-")
    return "|".join(parts)


def render_song_diffsinger(
    project: dict,
    pool: TigerSingerPool,
    out_dir: Path,
    cfg: RenderConfig,
    report: Callable[[str, float | None], None],
) -> RenderResult:
    """מרנדר פרויקט שלם מהפיאנו-רול לקובץ WAV שירה גברית רציפה ומדויקת."""
    tempo = float(project.get("tempo", 100.0))
    if not tempo > 0:
        raise RuntimeError("הטמפו חייב להיות מספר חיובי")
    sec_per_beat = 60.0 / tempo
    notes, overlaps = make_monophonic(project.get("notes") or [])
    runs = group_runs(notes, PHRASE_SPLIT_GAP_SEC / sec_per_beat)
    if not runs:
        raise RuntimeError("אין תווים עם מילים בפרויקט")

    report("טוען מודל זמר גברי TIGER v106 (חד-פעמי)…", 0.05)
    pool.ensure_loaded()

    warnings: list[str] = []
    if overlaps:
        warnings.append(f"נמצאו {overlaps} תווים חופפים; השירה היא בקול אחד ולכן התו המוקדם קוצר או הושמט")
    if cfg.speaker not in pool.speakers:
        warnings.append(f"הזמר '{cfg.speaker}' לא קיים; נעשה שימוש ב-tiger_vinyl")
    # פונמה תקפה רק אם שלושת המודלים מכירים אותה
    valid_phonemes = set(pool.ph_ac_map) & set(pool.ph_dur_map) & set(pool.ph_pitch_map)

    orphans = sum((n.get("lyric") or "").strip() == "-" for n in notes) - sum(len(r) - 1 for r in runs)
    if orphans > 0:
        warnings.append(f"{orphans} תווי '-' בלי הברה לפניהם (למשל אחרי הפסקה ארוכה) לא מושרים")
    pitch_shift = resolve_male_pitch_shift(runs, cfg.octave_shift)
    runs, clamped_count = clamp_run_pitches(runs, pitch_shift)
    if clamped_count:
        warnings.append(f"{clamped_count} תווים מחוץ לטווח השירה של המודל (C2 עד C6) הוגבלו לקצה הטווח")
    phrases = split_into_phrases(runs, sec_per_beat)
    total_sec = max((float(n["start"]) + float(n["len"])) for n in notes) * sec_per_beat + 1.0
    output_buf = np.zeros(int(np.ceil(total_sec * SAMPLE_RATE)), dtype=np.float64)
    all_previews: list[dict[str, str]] = []
    model_id = model_fingerprint(pool)

    for idx, phrase_runs in enumerate(phrases):
        progress = 0.12 + 0.80 * (idx / max(1, len(phrases)))
        seq, start_sec, preview, phrase_warnings = build_phrase_tensors(
            phrase_runs, sec_per_beat, pitch_shift, cfg, valid_phonemes
        )
        all_previews.extend(preview)
        warnings.extend(phrase_warnings)

        key = phrase_cache_key(seq, cfg, model_id)
        phrase_wav = load_cached_phrase(key)
        if phrase_wav is None:
            report(f"מסנתז פראזה {idx + 1}/{len(phrases)} (TIGER + pitch נוירוני)…", progress)
            with pool.run_lock:
                phrase_wav = run_phrase_inference(pool, seq, cfg)
            store_cached_phrase(key, phrase_wav)
        else:
            report(f"פראזה {idx + 1}/{len(phrases)} נלקחה מהמטמון", progress)

        fade_len = min(int(0.015 * SAMPLE_RATE), len(phrase_wav) // 4)
        if fade_len > 1:
            phrase_wav[:fade_len] *= np.linspace(0.0, 1.0, fade_len)
            phrase_wav[-fade_len:] *= np.linspace(1.0, 0.0, fade_len)

        start_sample = max(0, int(round(start_sec * SAMPLE_RATE)))
        end_sample = min(len(output_buf), start_sample + len(phrase_wav))
        if end_sample > start_sample:
            output_buf[start_sample:end_sample] += phrase_wav[: end_sample - start_sample]

    peak = float(np.abs(output_buf).max())
    if peak > 0:
        output_buf *= 0.9 / peak

    out_dir.mkdir(parents=True, exist_ok=True)
    filename = f"guide-tiger-{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}.wav"
    sf.write(out_dir / filename, output_buf.astype(np.float32), SAMPLE_RATE, subtype="PCM_16")
    report("מוכן ✔", 1.0)
    return RenderResult(
        filename=filename,
        pitch_shift_applied=pitch_shift,
        phoneme_preview=all_previews,
        warnings=list(dict.fromkeys(warnings)),
    )
