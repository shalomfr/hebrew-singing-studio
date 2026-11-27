# -*- coding: utf-8 -*-
"""שווא לפי מיקום במילה, ותיקוני הגייה במילון האישי. בלי רשת."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import nakdan  # noqa: E402
from hebrew_phonemes import analyze_syllable  # noqa: E402


@pytest.mark.parametrize(
    "prev,syllable,expected",
    [
        ("תִּכְ", "תְּבוּ", "t eh v uw"),    # שני מבין שני שוואים
        ("הַ", "לְלוּ", "l eh l uw"),          # לפני אות זהה
        ("שׁוֹ", "מְרִים", "m eh dx iy m"),   # אחרי תנועה גדולה
        ("שִׁי", "תְּפוּ", "t eh f uw"),       # דגש
        ("הִ", "נְנִי", "n eh n iy"),         # אות זהה גם אחרי תנועה קטנה
        ("מַ", "לְכֵי", "l hx eh y"),          # אחרי תנועה קטנה: נח, גם באות מקבוצת ילמנרו
    ],
)
def test_medial_shva(prev, syllable, expected):
    for result in (
        analyze_syllable(syllable, prev_syllable=prev),
        analyze_syllable("{" + prev + "}" + syllable),
    ):
        assert " ".join(result["phonemes"]) == expected
        assert result["warnings"] == []


def test_word_start_and_unknown_position_unchanged():
    for syllable in ("תְּבוּ", "לְכֵי", "שְׁלוֹם", "מְ"):
        plain = analyze_syllable(syllable)
        assert analyze_syllable(syllable, prev_syllable="") == plain
    assert analyze_syllable("לְכֵי")["phonemes"][:2] == ["l", "eh"]
    # הברה של אות אחת נשארת עם תנועה כדי שאפשר יהיה לשיר אותה
    assert analyze_syllable("מְ", prev_syllable="מַ")["phonemes"] == ["m", "eh"]


def test_context_does_not_touch_raw_phonemes():
    assert analyze_syllable("[sh a]", prev_syllable="תִּכְ")["phonemes"] == ["sh", "a"]


VOC = "שָׁ-לוֹם"
FIXED = VOC + "~chasidi:sh+uw;l+oy+m"


def test_dictionary_keeps_pronunciation(tmp_path):
    nakdan.save_user_word(tmp_path, "שלום", FIXED)
    assert nakdan.load_user_dictionary(tmp_path)["שלום"] == FIXED
    # שמירת אותו ניקוד בלי חלוקה (כפתור המילון בכרטיס) לא מוחקת את התיקון
    nakdan.save_user_word(tmp_path, "שלום", "שָׁלוֹם")
    assert nakdan.load_user_dictionary(tmp_path)["שלום"] == FIXED
    # ניקוד אחר מחליף
    nakdan.save_user_word(tmp_path, "שלום", "שְׁלוֹם")
    assert nakdan.load_user_dictionary(tmp_path)["שלום"] == "שְׁלוֹם"
    # '~' בסוף מוחק את התיקון
    nakdan.save_user_word(tmp_path, "שלום", FIXED)
    nakdan.save_user_word(tmp_path, "שלום", VOC + "~")
    assert nakdan.load_user_dictionary(tmp_path)["שלום"] == VOC


def test_vocalize_never_returns_the_pronunciation_suffix(monkeypatch, tmp_path):
    nakdan.save_user_word(tmp_path, "שלום", FIXED)
    monkeypatch.setattr(
        nakdan, "call_dicta_api",
        lambda text, genre: [{"word": "שלום", "sep": False, "options": ["שָׁלוֹם"]}],
    )
    word = nakdan.vocalize_words("שלום", tmp_path)["words"][0]
    assert word["best"] == VOC and word["source"] == "dict"
    assert all("~" not in option for option in word["options"])
    assert "~" not in nakdan.vocalize_text("שלום", tmp_path, split_syllables=True)


def test_dictionary_rejects_suffix_without_letters(tmp_path):
    with pytest.raises(ValueError):
        nakdan.save_user_word(tmp_path, "שלום", "~sefaradi:a")
