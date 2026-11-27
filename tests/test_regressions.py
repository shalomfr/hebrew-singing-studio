# -*- coding: utf-8 -*-
"""בדיקות רגרסיה לממצאי הסקירה. כל הרשת מדומה."""
from __future__ import annotations

import sys
import unicodedata
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import diffsinger_engine as engine  # noqa: E402
import nakdan  # noqa: E402
import transcribe  # noqa: E402
from hebrew_phonemes import syllable_to_phonemes  # noqa: E402


def nfd(text):
    return unicodedata.normalize("NFD", text)


def echo_dicta(monkeypatch, options=None):
    """דיקטה מדומה: לכל מילה האפשרויות שבמילון options (או המילה עצמה)."""
    calls = []

    def fake(text, genre):
        calls.append(text)
        return [{"word": w, "sep": False, "options": (options or {}).get(w, [w])} for w in text.split()]

    monkeypatch.setattr(nakdan, "call_dicta_api", fake)
    return calls


@pytest.mark.parametrize("typed,expected", [("אָמְרוּ", "אָמְ-רוּ"), ("חׇכְמָה", "חׇכְ-מָה")])
def test_typed_niqqud_kept_and_split(monkeypatch, tmp_path, typed, expected):
    echo_dicta(monkeypatch, {"אמרו": ["אִמְרוּ"], "חכמה": ["חָכְמָה"]})
    assert nfd(nakdan.vocalize_text(typed, tmp_path, split_syllables=True)) == nfd(expected)


def test_unvocalized_option_not_preferred_and_long_text_chunked(monkeypatch, tmp_path):
    calls = echo_dicta(monkeypatch, {"כח": ["כח", "כֹּחַ"]})
    words = nakdan.vocalize_words("כח " * 3000, tmp_path)["words"]
    assert len(words) == 3000 and words[-1]["best"] == "כֹּחַ"
    assert len(calls) > 1 and max(map(len, calls)) <= nakdan.DICTA_CHUNK_CHARS


@pytest.mark.parametrize("text,expected", [
    ("וְקַ", "v eh k a"), ("יְרוּ", "y eh dx uw"), ("מְשִׁי", "m eh sh iy"), ("אַתְּ", "a t"),
    ("לִַם", "l a y iy m"), ("יְהוָה", "a d oh n a y"), ("וַיהוָה", "v a d oh n a y"), ("ה'", "hh a sh eh m"),
])
def test_shva_na_and_holy_names(text, expected):
    assert " ".join(syllable_to_phonemes(text)) == expected


def test_divine_name_not_split():
    assert nakdan.split_vocalized_word_to_syllables("לַיהוָה") == "לַיהוָה"


def test_melisma_after_long_pause_detached_and_pitch_clamped():
    notes = [{"start": 0, "len": 1, "pitch": 60, "lyric": "לָ"}, {"start": 8, "len": 1, "pitch": 60, "lyric": "-"}]
    assert [len(r) for r in engine.group_runs(notes, 1.3)] == [1]
    runs, count = engine.clamp_run_pitches([[{"pitch": 127, "lyric": "לָ"}]], 12)
    assert count == 1 and runs[0][0]["pitch"] + 12 == engine.SUNG_PITCH_RANGE[1]


def test_slow_wide_vibrato_is_one_note():
    sr = transcribe.SAMPLE_RATE
    t = np.arange(3 * sr) / sr
    freq = 440 * 2 ** ((60 + 1.5 * np.sin(2 * np.pi * 4 * t) - 69) / 12)
    audio = (0.4 * np.sin(2 * np.pi * np.cumsum(freq) / sr)).astype(np.float32)
    assert [n[2] for n in transcribe.segment_notes(transcribe.track_pitch(audio))] == [60]
