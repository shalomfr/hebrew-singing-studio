# -*- coding: utf-8 -*-
"""בדיקות למנוע השירה: תזמון, חפיפות, אזהרות, מטמון פראזות, ורינדור אמיתי קצר אחד."""
from __future__ import annotations

import sys
import threading
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import diffsinger_engine as engine  # noqa: E402

PHONES = ["<PAD>", "AP", "SP", "a", "eh", "iy", "oh", "uw", "ey", "l", "m", "s", "t", "sh", "dx", "hx"]


def note(start, length, lyric="לָ", pitch=60, **extra):
    """תו לבדיקה."""
    return {"start": start, "len": length, "pitch": pitch, "lyric": lyric, **extra}


class FakePool:
    """תחליף ל-TigerSingerPool בלי מודלים."""

    def __init__(self):
        self.ph_ac_map = self.ph_dur_map = self.ph_pitch_map = {p: i for i, p in enumerate(PHONES)}
        self.speakers = ("tiger_vinyl", "tiger_glam")
        self.run_lock = threading.Lock()

    def ensure_loaded(self):
        """אין מה לטעון."""


@pytest.fixture
def fake_analyze(monkeypatch):
    """מחליף את analyze_syllable בפונקציה ידועה מראש ורושם את הקריאות."""
    calls = []

    def analyze(syllable, r_style="rolled", havara="sefaradi", word_final=False, holam_lita="ey"):
        calls.append((syllable, r_style, havara, word_final, holam_lita))
        if syllable.startswith("["):
            return {"phonemes": syllable[1:-1].split(), "warnings": []}
        return {"phonemes": ["l", "a"], "warnings": []}

    monkeypatch.setattr(engine, "analyze_syllable", analyze)
    return calls


@pytest.fixture
def fake_render(monkeypatch, tmp_path, fake_analyze):
    """רינדור עם הסקה מזויפת ומטמון זמני; מחזיר (פונקציית רינדור, רשימת הסקות)."""
    inferred = []

    def inference(pool, seq, cfg):
        inferred.append(seq)
        frames = int(seq["word_dur"].sum()) - engine.HEAD_SP_FRAMES
        return np.full(frames * engine.HOP_SIZE, 0.1)

    monkeypatch.setattr(engine, "run_phrase_inference", inference)
    monkeypatch.setattr(engine, "PHRASE_CACHE_DIR", tmp_path / "phrases")

    def render(notes, **cfg):
        return engine.render_song_diffsinger(
            {"tempo": 120, "notes": notes}, FakePool(), tmp_path / "out",
            engine.RenderConfig(**cfg), lambda *_: None,
        )

    return render, inferred


def build(notes, **cfg):
    """בונה מערכים לפראזה אחת בטמפו 120."""
    sung, _ = engine.make_monophonic(notes)
    return engine.build_phrase_tensors(
        engine.group_runs(sung), 0.5, 0, engine.RenderConfig(**cfg), set(PHONES)
    )


def test_speakers_include_all_with_embeddings():
    for name in ("tiger_vinyl", "tiger_glam", "tiger_mystic", "tiger_royal"):
        assert name in engine.VALID_SPEAKERS


def test_providers():
    assert engine.select_providers(["AzureExecutionProvider", "CPUExecutionProvider"]) == ["CPUExecutionProvider"]
    assert engine.select_providers(["DmlExecutionProvider", "CPUExecutionProvider"])[0] == "DmlExecutionProvider"
    assert engine.select_providers(["CUDAExecutionProvider"]) == ["CUDAExecutionProvider", "CPUExecutionProvider"]


def test_very_short_notes_do_not_drift(fake_analyze):
    # 20 תווים של 5ms (פחות מפריים) ואחריהם תו רגיל
    notes = [note(i * 0.01, 0.01) for i in range(20)] + [note(4.0, 1.0), note(5.0, 1.0)]
    notes.insert(20, note(0.2, 3.8))
    seq, *_ = build(notes)
    assert seq["word_dur"].sum() == seq["note_dur"].sum()
    end = seq["note_dur"].sum() - engine.HEAD_SP_FRAMES - engine.TAIL_SP_FRAMES
    assert end == round(6.0 * 0.5 / engine.FRAME_SEC)
    ph_dur = engine.normalize_phoneme_durations(np.full(len(seq["ph_list"]), 5.0), seq)
    assert ph_dur.sum() == seq["word_dur"].sum()
    assert ph_dur.min() >= 1


def test_tiny_syllable_sums_exactly():
    rounded = engine.cap_syllable_consonants(np.array([2, 2, 1]), ["s", "t", "a"], 3)
    assert rounded.tolist() == [1, 1, 1]


def test_small_gap_is_absorbed_and_next_note_on_time(fake_analyze):
    seq, *_ = build([note(0, 0.98), note(1.0, 1.0)])
    assert seq["note_dur"][0][1] == round(1.0 * 0.5 / engine.FRAME_SEC)
    assert "SP" not in seq["ph_list"][1:-1]


def test_overlaps_are_truncated():
    notes, fixed = engine.make_monophonic([note(0, 2, pitch=60), note(1, 1, pitch=62)])
    assert fixed == 1 and notes[0]["len"] == 1
    chord, fixed = engine.make_monophonic([note(0, 1, pitch=60), note(0, 1, pitch=67)])
    assert fixed == 1 and [n["pitch"] for n in chord] == [67]
    silent, fixed = engine.make_monophonic([note(0, 2), note(1, 1, lyric="")])
    assert fixed == 0 and silent[0]["len"] == 2


def test_word_end_havara_and_velocity_are_passed(fake_analyze):
    seq, *_ = build(
        [note(0, 1, wordEnd=True), note(1, 1, lyric="-", velocity=1.5), note(2, 1, velocity=9)],
        havara="litai", holam_lita="oy", velocity=0.8,
    )
    assert fake_analyze[0][2:] == ("litai", True, "oy")
    assert fake_analyze[1][3] is False
    assert seq["note_velocity"][0].tolist() == pytest.approx([0.8, 0.8, 1.5, 2.0, 0.8])


def test_unknown_phoneme_warns(fake_render):
    render, _ = fake_render
    result = render([note(0, 1, lyric="[l qqq]")])
    assert any("qqq" in w for w in result.warnings)
    assert result.phoneme_preview[0]["phonemes"] == "l a"


def test_auto_octave_shift_applied(fake_render):
    render, _ = fake_render
    high = render([note(0, 1, pitch=72)])
    assert high.pitch_shift_applied == -12
    low = render([note(0, 1, pitch=45)])
    assert low.pitch_shift_applied == 12
    assert render([note(0, 1, pitch=60)]).pitch_shift_applied == 0


def test_cache_only_changed_phrases(fake_render):
    render, inferred = fake_render
    song = [note(0, 1), note(1, 1), note(8, 1)]
    first = render(song)
    # שתי הפראזות: הראשונה באורך 2 תווים, השנייה תו אחד
    assert len(inferred) == 2
    second = render(song)
    assert len(inferred) == 2 and second.filename != first.filename
    # הזזת הפראזה השנייה בזמן אינה מחייבת סינתזה מחדש
    render([note(0, 1), note(1, 1), note(11.3, 1)])
    assert len(inferred) == 2
    # שינוי גובה בפראזה השנייה בלבד
    render([note(0, 1), note(1, 1), note(8, 1, pitch=62)])
    assert len(inferred) == 3
    render(song, depth=0.4)
    assert len(inferred) == 5


def test_cache_is_bounded_and_survives_corruption(monkeypatch, tmp_path):
    monkeypatch.setattr(engine, "PHRASE_CACHE_DIR", tmp_path)
    monkeypatch.setattr(engine, "PHRASE_CACHE_MAX_FILES", 3)
    for i in range(6):
        engine.store_cached_phrase(f"k{i}", np.ones(10))
    assert len(list(tmp_path.glob("*.npy"))) == 3
    assert not list(tmp_path.glob("*.tmp"))
    (tmp_path / "bad.npy").write_bytes(b"junk")
    assert engine.load_cached_phrase("bad") is None


@pytest.mark.skipif(
    not (engine.DEFAULT_MODEL_DIR / "dsacoustic/acoustic.onnx").exists(), reason="חסר בנק הקול"
)
def test_real_render_and_cache_hit(monkeypatch, tmp_path):
    monkeypatch.setattr(engine, "PHRASE_CACHE_DIR", tmp_path / "phrases")
    calls = []
    original = engine.run_phrase_inference

    def counting(pool, seq, cfg):
        calls.append(1)
        return original(pool, seq, cfg)

    monkeypatch.setattr(engine, "run_phrase_inference", counting)
    pool = engine.TigerSingerPool(engine.DEFAULT_MODEL_DIR)
    project = {
        "tempo": 100,
        "notes": [
            note(0, 1, lyric="שָׁ", pitch=57), note(1, 1, lyric="לוֹם", pitch=60, wordEnd=True),
            note(2, 0.05, lyric="רוּ", pitch=62), note(2.05, 1, lyric="חַ", pitch=60, wordEnd=True, velocity=1.3),
        ],
    }
    cfg = engine.RenderConfig(speaker="tiger_royal", steps=10, pitch_steps=8, depth=0.5)
    first = engine.render_song_diffsinger(project, pool, tmp_path, cfg, lambda *_: None)
    second = engine.render_song_diffsinger(project, pool, tmp_path, cfg, lambda *_: None)
    assert len(calls) == 1
    wav_a, sr = sf.read(tmp_path / first.filename)
    wav_b, _ = sf.read(tmp_path / second.filename)
    assert sr == engine.SAMPLE_RATE and np.abs(wav_a).max() > 0.5
    assert np.isfinite(wav_a).all()
    assert np.allclose(wav_a, wav_b, atol=1e-3)
