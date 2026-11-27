# -*- coding: utf-8 -*-
"""בדיקות להרחבות המנוע של כלי העריכה: תווים מושתקים, עקומות גובה/ויברטו ועוצמה."""
from __future__ import annotations

import sys
import threading
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import diffsinger_engine as engine  # noqa: E402

PHONES = ["<PAD>", "AP", "SP", "a", "l"]


def note(start, length, lyric="לָ", pitch=60, **extra):
    """תו לבדיקה."""
    return {"start": start, "len": length, "pitch": pitch, "lyric": lyric, **extra}


@pytest.fixture(autouse=True)
def fake_analyze(monkeypatch):
    """ניתוח הברה קבוע."""
    monkeypatch.setattr(engine, "analyze_syllable", lambda *a, **k: {"phonemes": ["l", "a"], "warnings": []})


def build(notes):
    """מערכים לפראזה אחת בטמפו 120."""
    sung, _ = engine.make_monophonic(notes)
    return engine.build_phrase_tensors(engine.group_runs(sung), 0.5, 0, engine.RenderConfig(), set(PHONES))[0]


def test_muted_note_is_not_sung_and_does_not_truncate():
    notes, fixed = engine.make_monophonic([note(0, 2), note(1, 1, muted=True)])
    assert fixed == 0 and notes[0]["len"] == 2
    assert len(engine.group_runs(notes)) == 1
    original = note(0, 1, muted=True)
    engine.make_monophonic([original])
    assert original["lyric"] == "לָ"        # הקלט לא משתנה
    assert engine.group_runs(engine.make_monophonic([note(0, 1, muted=False)])[0])


def test_muted_head_silences_its_melisma():
    notes, _ = engine.make_monophonic([note(0, 1, muted=True), note(1, 1, "-"), note(2, 1)])
    runs = engine.group_runs(notes)
    assert [float(r[0]["start"]) for r in runs] == [2.0]


def test_no_curves_keeps_tensors_and_cache_key():
    plain = build([note(0, 1), note(1, 1)])
    zero = build([note(0, 1, gain=0, curves={"pitch": [[0, 0], [1, 0]]}), note(1, 1, curves="junk")])
    assert "pitch_offset" not in plain and "gain_db" not in plain
    assert "pitch_offset" not in zero and "gain_db" not in zero
    cfg = engine.RenderConfig()
    assert engine.phrase_cache_key(plain, cfg, "m") == engine.phrase_cache_key(zero, cfg, "m")


def test_pitch_curve_covers_only_its_note():
    seq = build([note(0, 1), note(1, 1, curves={"pitch": [[0, 0], [1, 2]]})])
    offset = seq["pitch_offset"]
    assert len(offset) == int(seq["note_dur"].sum())
    start = engine.HEAD_SP_FRAMES + int(round(0.5 / engine.FRAME_SEC))
    assert not np.any(offset[:start])
    assert offset[start] == pytest.approx(0, abs=0.1)
    body = offset[start : len(offset) - engine.TAIL_SP_FRAMES]
    assert body[-1] == pytest.approx(2, abs=0.1) and np.all(np.diff(body) >= 0)
    assert not np.any(offset[-engine.TAIL_SP_FRAMES :])
    cfg = engine.RenderConfig()
    assert engine.phrase_cache_key(seq, cfg, "m") != engine.phrase_cache_key(build([note(0, 1), note(1, 1)]), cfg, "m")


def test_vibrato_gain_and_dynamics():
    seq = build([note(0, 2, curves={"vib": [[0, 0.5], [1, 0.5]], "dyn": [[0, -6], [1, -6]]}, gain=-6)])
    offset, gain = seq["pitch_offset"], seq["gain_db"]
    assert 0.4 < offset.max() <= 0.5 and -0.5 <= offset.min() < -0.4
    assert gain.min() == pytest.approx(-12)


def test_curve_values_are_clamped_and_junk_ignored():
    xs, ys = engine.curve_points({"curves": {"pitch": [[2, 99], "x", [None, 1], [-1, float("nan")], [0, -99]]}}, "pitch")
    assert xs.tolist() == [0.0, 1.0] and ys.tolist() == [-12.0, 12.0]
    assert engine.note_gain_db({"gain": "abc"}) == 0.0
    assert engine.note_gain_db({"gain": 500}) == engine.GAIN_LIMITS[1]


class FakeSession:
    """session מזויף שמחזיר פלטים לפי הפונקציה שניתנה."""

    def __init__(self, fn):
        self.fn = fn

    def run(self, names, feed):
        return self.fn(feed)


def test_inference_applies_pitch_offset_and_gain():
    seen = {}

    def acoustic(feed):
        seen["f0"] = feed["f0"]
        return [np.zeros((1, feed["f0"].shape[1], 4), dtype=np.float32)]

    class Pool:
        speakers = ("tiger_vinyl",)
        run_lock = threading.Lock()
        ph_ac_map = ph_dur_map = ph_pitch_map = {p: i for i, p in enumerate(PHONES)}
        dur_embeds = pitch_embeds = ac_embeds = {"tiger_vinyl": np.zeros(engine.HIDDEN_SIZE, dtype=np.float32)}
        sessions = {
            "ling_dur": FakeSession(lambda f: [np.zeros(1), np.zeros(1)]),
            "dur": FakeSession(lambda f: [np.full((1, f["ph_midi"].shape[1]), 5.0)]),
            "ling_pitch": FakeSession(lambda f: [np.zeros(1), np.zeros(1)]),
            "pitch": FakeSession(lambda f: [np.zeros_like(f["pitch"])]),
            "acoustic": FakeSession(acoustic),
            "vocoder": FakeSession(lambda f: [np.ones((1, f["f0"].shape[1] * engine.HOP_SIZE))]),
        }

    flat = engine.run_phrase_inference(Pool(), build([note(0, 1)]), engine.RenderConfig())
    plain_f0 = seen["f0"].copy()
    shaped = engine.run_phrase_inference(
        Pool(), build([note(0, 1, gain=-20, curves={"pitch": [[0, 12], [1, 12]]})]), engine.RenderConfig()
    )
    middle = engine.HEAD_SP_FRAMES + 20
    assert seen["f0"][0, middle] == pytest.approx(plain_f0[0, middle] * 2, rel=1e-4)
    assert len(shaped) == len(flat)
    assert shaped[20 * engine.HOP_SIZE] == pytest.approx(0.1, rel=1e-3)
    assert flat[20 * engine.HOP_SIZE] == pytest.approx(1.0)
