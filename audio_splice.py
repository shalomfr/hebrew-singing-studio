# -*- coding: utf-8 -*-
"""החלפת קטע בשירה שכבר רונדרה: מסנתזים את המשפטים שנוגעים בקטע, ומחליפים רק אותו.

כל מה שמחוץ לקטע (ולמעבר הרך שבקצותיו) נשאר זהה דגימה-לדגימה לקובץ הקודם.
המנוע (diffsinger_engine) לא משתנה — רק קוראים לפונקציות שלו, באותו סדר כמו
ב-render_song_diffsinger, כולל מטמון הפראזות.
"""
from __future__ import annotations

import math
import secrets
import time
from pathlib import Path
from typing import Callable

import numpy as np
import soundfile as sf

import diffsinger_engine as engine

SR = engine.SAMPLE_RATE
PAD_SEC = 0.08          # ריפוד סביב התו שהשתנה (מעברי גובה ועיצורים)
XFADE_SEC = 0.04        # אורך המעבר הרך
SEARCH_SEC = 0.10       # כמה מותר להתרחק כדי למצוא נקודה שקטה למעבר
PHRASE_FADE_SEC = 0.015  # כמו במנוע


def merge_regions(regions: list[tuple[float, float]], pad: float, join: float) -> list[tuple[float, float]]:
    """מרפד קטעים (בשניות) ומאחד קטעים קרובים."""
    out: list[list[float]] = []
    for a, b in sorted((max(0.0, a - pad), b + pad) for a, b in regions):
        if out and a - out[-1][1] < join:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return [(a, b) for a, b in out]


def _quietest(old: np.ndarray, new: np.ndarray, low: int, high: int, size: int) -> int:
    """תחילת החלון (באורך size) השקט ביותר בשני האותות, בטווח [low, high]. בתיקו - הקרוב ל-high."""
    best, best_energy = high, None
    for start in range(high, low - 1, -max(1, size // 8)):
        o, n = old[start : start + size], new[start : start + size]
        energy = float(np.dot(o, o) + np.dot(n, n))
        if best_energy is None or energy < best_energy - 1e-12:
            best, best_energy = start, energy
    return best


def _fade(old: np.ndarray, new: np.ndarray, rising: bool) -> np.ndarray:
    """מעבר רך מ-old ל-new (rising) או בחזרה. אותות דומים: ליניארי; שונים: שווה-עוצמה."""
    size = len(old)
    w = (np.arange(size) + 0.5) / size
    if not rising:
        w = w[::-1]
    norm = float(np.linalg.norm(old) * np.linalg.norm(new))
    if norm > 0 and float(np.dot(old, new)) / norm > 0.6:
        return old * (1.0 - w) + new * w
    return old * np.cos(w * math.pi / 2) + new * np.sin(w * math.pi / 2)


def splice_samples(
    old: np.ndarray, new: np.ndarray, regions: list[tuple[float, float]]
) -> tuple[np.ndarray, list[tuple[int, int]]]:
    """מחליף ב-old (int16) את הקטעים מתוך new (ממשי, אותו אורך). מחזיר (פלט, טווחי הדגימות ששונו)."""
    if len(old) != len(new):
        raise ValueError("אורכי האותות שונים")
    total = len(old)
    xf, search = int(XFADE_SEC * SR), int(SEARCH_SEC * SR)
    out = old.copy()
    old_f = old.astype(np.float64) / 32768.0
    applied: list[tuple[int, int]] = []
    for a_sec, b_sec in merge_regions(regions, PAD_SEC, 2 * (XFADE_SEC + SEARCH_SEC)):
        a = min(total, int(a_sec * SR))
        b = min(total, int(math.ceil(b_sec * SR)))
        if b <= a:
            continue
        if a - xf <= 0:
            start, head = 0, 0
        else:
            start = _quietest(old_f, new, max(0, a - xf - search), a - xf, xf)
            head = xf
        if b + xf >= total:
            end, tail = total, 0
        else:
            high = min(total - xf, b + search)
            # מחפשים מהקרוב לקטע (b) והלאה
            t = _quietest(old_f[::-1], new[::-1], total - high - xf, total - b - xf, xf)
            end, tail = total - t, xf
        mixed = new[start:end].copy()
        if head:
            mixed[:head] = _fade(old_f[start : start + head], new[start : start + head], True)
        if tail:
            mixed[-tail:] = _fade(old_f[end - tail : end], new[end - tail : end], False)
        out[start:end] = np.clip(np.round(mixed * 32768.0), -32768, 32767).astype(np.int16)
        applied.append((start, end))
    return out, applied


def plan_phrases(project: dict, pool, cfg) -> tuple[list[dict], list[str], float]:
    """אותו פירוק לפראזות כמו במנוע. מחזיר (פראזות, אזהרות, סוף השיר בשניות)."""
    sec_per_beat = 60.0 / float(project["tempo"])
    notes, _ = engine.make_monophonic(project.get("notes") or [])
    runs = engine.group_runs(notes, engine.PHRASE_SPLIT_GAP_SEC / sec_per_beat)
    if not runs:
        return [], [], 0.0
    pool.ensure_loaded()
    valid = set(pool.ph_ac_map) & set(pool.ph_dur_map) & set(pool.ph_pitch_map)
    shift = engine.resolve_male_pitch_shift(runs, cfg.octave_shift)
    runs, _ = engine.clamp_run_pitches(runs, shift)
    phrases, warnings = [], []
    for phrase_runs in engine.split_into_phrases(runs, sec_per_beat):
        seq, start_sec, _, phrase_warnings = engine.build_phrase_tensors(phrase_runs, sec_per_beat, shift, cfg, valid)
        warnings.extend(phrase_warnings)
        frames = max(0, int(seq["word_dur"].sum()) - engine.HEAD_SP_FRAMES)
        start = max(0, int(round(start_sec * SR)))
        phrases.append({"seq": seq, "start": start, "end": start + frames * engine.HOP_SIZE})
    end_sec = max(float(n["start"]) + float(n["len"]) for n in notes) * sec_per_beat
    return phrases, list(dict.fromkeys(warnings)), end_sec


def _faded(wav: np.ndarray) -> np.ndarray:
    wav = wav.copy()
    size = min(int(PHRASE_FADE_SEC * SR), len(wav) // 4)
    if size > 1:
        wav[:size] *= np.linspace(0.0, 1.0, size)
        wav[-size:] *= np.linspace(1.0, 0.0, size)
    return wav


def _lstsq_gain(old: np.ndarray, phrase: dict, wav: np.ndarray) -> float | None:
    """אם הפראזה מהמטמון היא בדיוק מה שנמצא בקובץ, מחזיר את ההגברה שהופעלה עליה."""
    wav = _faded(wav)
    part = old[phrase["start"] : phrase["start"] + len(wav)]
    wav = wav[: len(part)]
    power = float(np.dot(wav, wav))
    norm = math.sqrt(power) * float(np.linalg.norm(part))
    if norm <= 0 or float(np.dot(part, wav)) / norm < 0.98:
        return None
    return float(np.dot(part, wav)) / power


def estimate_gain(old, phrases, affected, rendered, windows, cfg, model_id, hint) -> float:
    """ההגברה (נרמול) של הקובץ המקורי, כדי שהקטע החדש יהיה באותה עוצמה."""
    tried = 0
    for index, phrase in enumerate(phrases):
        if index in affected or tried >= 6:
            continue
        wav = engine.load_cached_phrase(engine.phrase_cache_key(phrase["seq"], cfg, model_id))
        if wav is None:
            continue
        tried += 1
        gain = _lstsq_gain(old, phrase, wav)
        if gain:
            return gain
    if hint and math.isfinite(hint) and 0.001 < hint < 100:
        return float(hint)
    # יחס עוצמות בחלקים שלא השתנו, ואם אין כאלה - על כל מה שרונדר
    for outside_only in (True, False):
        old_sum = new_sum = 0.0
        count = 0
        for index, wav in rendered.items():
            start = phrases[index]["start"]
            part = old[start : start + len(wav)]
            mask = np.abs(wav[: len(part)]) > 0.01
            if outside_only:
                for a, b in windows:
                    mask[max(0, a - start) : max(0, b - start)] = False
            old_sum += float(np.dot(part[mask], part[mask]))
            new_sum += float(np.dot(wav[: len(part)][mask], wav[: len(part)][mask]))
            count += int(mask.sum())
        if count > SR // 4 and old_sum > 0 and new_sum > 0:
            return math.sqrt(old_sum / new_sum)
    peak = max((float(np.abs(w).max()) for w in rendered.values() if len(w)), default=0.0)
    return 0.9 / peak if peak > 0 else 1.0


def splice_render(
    base: Path,
    project: dict,
    regions: list[tuple[float, float]],
    pool,
    out_dir: Path,
    cfg,
    report: Callable[[str, float | None], None],
    gain_hint: float | None = None,
) -> dict:
    """יוצר קובץ חדש שבו רק הקטעים שב-regions (שניות מתחילת הקובץ) מרונדרים מחדש."""
    old_int, rate = sf.read(base, dtype="int16", always_2d=False)
    if rate != SR or old_int.ndim != 1:
        raise RuntimeError("קובץ הבסיס אינו שירה שנוצרה בכלי הזה")
    report("מכין את הקטע שהשתנה…", 0.05)
    phrases, warnings, end_sec = plan_phrases(project, pool, cfg)
    needed = int(math.ceil((end_sec + 1.0) * SR)) if end_sec else 0
    if needed > len(old_int):
        old_int = np.concatenate([old_int, np.zeros(needed - len(old_int), dtype=np.int16)])
    total = len(old_int)

    margin = int((PAD_SEC + XFADE_SEC + SEARCH_SEC) * SR)
    merged = merge_regions(regions, PAD_SEC, 2 * (XFADE_SEC + SEARCH_SEC))
    # splice_samples מרפד בעצמו; כאן רק בוחרים אילו פראזות צריך לסנתז
    windows = [(max(0, int(a * SR) - margin), int(b * SR) + margin) for a, b in merged]
    affected = {i for i, p in enumerate(phrases) if any(p["start"] < b and p["end"] > a for a, b in windows)}

    model_id = engine.model_fingerprint(pool)
    rendered: dict[int, np.ndarray] = {}
    for done, index in enumerate(sorted(affected)):
        seq = phrases[index]["seq"]
        key = engine.phrase_cache_key(seq, cfg, model_id)
        wav = engine.load_cached_phrase(key)
        if wav is None:
            report(f"שר מחדש משפט {done + 1}/{len(affected)}…", 0.1 + 0.8 * done / len(affected))
            with pool.run_lock:
                wav = engine.run_phrase_inference(pool, seq, cfg)
            engine.store_cached_phrase(key, wav)
        rendered[index] = _faded(wav)

    old_f = old_int.astype(np.float64) / 32768.0
    gain = estimate_gain(old_f, phrases, affected, rendered, windows, cfg, model_id, gain_hint)
    new = np.zeros(total, dtype=np.float64)
    for index, wav in rendered.items():
        start = phrases[index]["start"]
        stop = min(total, start + len(wav))
        if stop > start:
            new[start:stop] += wav[: stop - start] * gain

    out, applied = splice_samples(old_int, new, regions)
    out_dir.mkdir(parents=True, exist_ok=True)
    filename = f"guide-tiger-{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}-splice.wav"
    sf.write(out_dir / filename, out, SR, subtype="PCM_16")
    report("מוכן ✔", 1.0)
    return {
        "file": filename,
        "ranges": [[a / SR, b / SR] for a, b in applied],
        "gain": gain,
        "duration": total / SR,
        "phrases": len(rendered),
        "warnings": warnings,
    }
