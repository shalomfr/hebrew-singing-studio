# -*- coding: utf-8 -*-
"""בדיקות מונחות-טבלה להמרת הברות לפונמות בשלוש ההברות."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from hebrew_phonemes import (  # noqa: E402
    VOWEL_PHONEMES,
    analyze_syllable,
    extract_vowel_from_marks,
    parse_hebrew_clusters,
    syllable_to_phonemes,
)

HAVAROT = ("sefaradi", "litai", "chasidi")

# (טקסט, סוף מילה, ספרדית, ליטאית, חסידית); None = זהה לספרדית
TABLE = [
    # קמץ גדול - פתוחה/סגורה
    ("בָּ", False, "b a", "b oh", "b uw"),
    ("דָם", True, "d a m", "d oh m", "d oh m"),
    ("מָה", True, "m a", "m oh", "m uw"),
    ("לָּא", True, "l a", "l oh", "l uw"),
    ("שָׁ", False, "sh a", "sh oh", "sh uw"),
    ("יָד", True, "y a d", "y oh d", "y oh d"),
    ("נָי", True, "n a y", "n oh y", "n oh y"),
    ("אָמֵן", True, "a m eh n", "oh m ey n", "uw m ay n"),
    # קמץ קטן וחטף קמץ
    ("כׇּל", True, "k oh l", None, None),
    ("חׇכְ", False, "hx oh hx", None, None),
    ("אֳ", False, "oh", None, None),
    # פתח וחטף פתח
    ("בַּ", False, "b a", None, None),
    ("גַּם", True, "g a m", None, None),
    ("אֲ", False, "a", None, None),
    ("חַי", True, "hx a y", None, None),
    # צירה
    ("צֵ", False, "ts eh", "ts ey", "ts ay"),
    ("בֵּן", True, "b eh n", "b ey n", "b ay n"),
    ("בֵּית", True, "b eh y t", "b ey s", "b ay s"),
    ("אֵין", True, "eh y n", "ey n", "ay n"),
    # סגול
    ("מֶ", False, "m eh", None, None),
    ("אֶל", True, "eh l", None, None),
    ("לֶי", False, "l eh", None, None),
    ("אֱ", False, "eh", None, None),
    # חולם
    ("לוֹם", True, "l oh m", "l ey m", "l oy m"),
    ("תּוֹ", False, "t oh", "t ey", "t oy"),
    ("רָה", True, "dx a", "dx oh", "dx uw"),
    ("מֹ", False, "m oh", "m ey", "m oy"),
    ("לֹא", True, "l oh", "l ey", "l oy"),
    ("גּוֹי", True, "g oh y", "g ey", "g oy"),
    ("אוֹר", True, "oh dx", "ey dx", "oy dx"),
    ("שֹׂ", False, "s oh", "s ey", "s oy"),
    ("לֹו", True, "l oh", "l ey", "l oy"),
    ("וֹת", True, "v oh t", "v ey s", "v oy s"),
    ("וֺ", False, "v oh", "v ey", "v oy"),
    # שורוק וקובוץ
    ("וּ", False, "uw", None, "iy"),
    ("צוּר", True, "ts uw dx", None, "ts iy dx"),
    ("קֻ", False, "k uw", None, "k iy"),
    ("לוּ", False, "l uw", None, "l iy"),
    ("הַלְלוּ", False, "hh a l l uw", None, "hh a l l iy"),
    # חיריק
    ("מִ", False, "m iy", None, None),
    ("שִׁיר", True, "sh iy dx", None, None),
    ("אִם", True, "iy m", None, None),
    ("יִ", False, "y iy", None, None),
    # תי״ו
    ("בַּת", True, "b a t", "b a s", "b a s"),
    ("תַּ", False, "t a", None, None),
    ("תִ", False, "t iy", "s iy", "s iy"),
    ("אֶת", True, "eh t", "eh s", "eh s"),
    ("בָּת", True, "b a t", "b oh s", "b oh s"),
    # פתח גנובה
    ("חַ", True, "a hx", None, None),
    ("עַ", True, "a", None, None),
    ("הַּ", True, "a hh", None, None),
    ("חַ", False, "hx a", None, None),
    ("רוּחַ", False, "dx uw a hx", None, "dx iy a hx"),
    ("נֹחַ", False, "n oh a hx", "n ey a hx", "n oy a hx"),
    ("שִׂיחַ", False, "s iy a hx", None, None),
    ("רֵעַ", False, "dx eh a", "dx ey a", "dx ay a"),
    ("בוֹהַּ", False, "v oh a hh", "v ey a hh", "v oy a hh"),
    ("חַ.", False, "a hx", None, None),
    ("נַחַ", False, "n a hx a", None, None),
    # עיצורים, אותיות שותקות וסיומות
    ("בְ", False, "v eh", None, None),
    ("כָךְ", True, "hx a hx", "hx oh hx", "hx oh hx"),
    ("לָיו", True, "l a v", "l oh v", "l oh v"),
    ("יָהּ", True, "y a hh", "y oh hh", "y oh hh"),
    ("פֶּה", True, "p eh", None, None),
    ("ג'ַ", False, "jh a", None, None),
    ("מִצְ", False, "m iy ts", None, None),
]


def cases():
    """פורס את הטבלה למקרה בדיקה לכל הברה (מסורת הגייה)."""
    for row, (text, final, sef, lit, chas) in enumerate(TABLE):
        for havara, expected in zip(HAVAROT, (sef, lit or sef, chas or sef)):
            yield pytest.param(text, final, havara, expected, id=f"{row}-{havara}")


@pytest.mark.parametrize("text,final,havara,expected", list(cases()))
def test_table(text, final, havara, expected):
    result = analyze_syllable(text, havara=havara, word_final=final)
    assert " ".join(result["phonemes"]) == expected
    assert result["warnings"] == []


def test_holam_lita_oy():
    assert syllable_to_phonemes("לוֹם", havara="litai", holam_lita="oy") == ["l", "oy", "m"]
    # הפרמטר משפיע רק על ליטאית
    assert syllable_to_phonemes("לוֹם", havara="sefaradi", holam_lita="oy") == ["l", "oh", "m"]


def test_positional_signature_and_r_style():
    assert syllable_to_phonemes("רַ", "guttural", "sefaradi", False, "ey") == ["rx", "a"]
    assert syllable_to_phonemes("רַ") == ["dx", "a"]


def test_raw_brackets():
    assert analyze_syllable("[sh a l]", havara="chasidi") == {"phonemes": ["sh", "a", "l"], "warnings": []}
    assert analyze_syllable("[]")["phonemes"] == ["a"]
    assert analyze_syllable("[]")["warnings"]


@pytest.mark.parametrize("text,expected", [("ם", "m a"), ("אם", "a m"), ("דג", "d a g")])
def test_default_vowel_warns(text, expected):
    result = analyze_syllable(text)
    assert " ".join(result["phonemes"]) == expected
    assert any("תנועה" in w for w in result["warnings"])


@pytest.mark.parametrize("text", ["abc", "מַx", "7", ""])
def test_unknown_or_empty_warns(text):
    result = analyze_syllable(text)
    assert result["phonemes"]
    assert result["warnings"]


def test_unvocalized_tav_stays_t():
    assert syllable_to_phonemes("תו", havara="chasidi") == ["t", "oh"]


def test_presentation_forms():
    assert syllable_to_phonemes("וֹ") == ["v", "oh"]


def test_qamats_qatan_recognized_by_helpers():
    assert extract_vowel_from_marks(parse_hebrew_clusters("כׇ")[0]) == "oh"


def test_all_output_symbols_exist_in_model():
    base = ROOT / "models/tiger/TIGER_DS_v106_PACK/Voice Library/TIGER_DS_v106"
    files = ("dsacoustic/phonemes.txt", "dsdur/files/phonemes.txt", "dspitch/files/phonemes.txt")
    if not (base / files[0]).exists():
        pytest.skip("מודל TIGER לא מותקן")
    letters = "אבגדהוזחטיךכלםמןנסעףפץצקרשת"
    marks = ["", "ׂ", "'"] + [chr(c) for c in range(0x05B0, 0x05BD)] + ["ׇ"]
    used: set[str] = set()
    for letter in letters:
        for mark in marks:
            for havara in HAVAROT:
                for holam in ("ey", "oy"):
                    for r_style in ("rolled", "guttural"):
                        used.update(syllable_to_phonemes(letter + mark, r_style, havara, True, holam))
    for name in files:
        symbols = {line.strip() for line in (base / name).read_text(encoding="utf-8").splitlines()}
        assert used <= symbols, (name, used - symbols)
        assert {"a", "eh", "ey", "ay", "oh", "oy", "uw", "iy"} <= symbols, name
    assert {"ey", "ay", "oy"} <= VOWEL_PHONEMES
