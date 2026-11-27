# -*- coding: utf-8 -*-
"""בדיקות ל-nakdan.py — כל הרשת מדומה (בלי קריאות אמת ל-Dicta)."""
from __future__ import annotations

import sys
import threading
import unicodedata
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import nakdan  # noqa: E402

HELLO = "שָׁלוֹם"
SHLOM = "שְׁלוֹם"
KOL = "כׇּל"  # עם קמץ קטן
KOL2 = "כֹּל"


def nfd(text):
    """מנרמל סדר סימני ניקוד להשוואה."""
    return unicodedata.normalize("NFD", text)


def tok(word, *options, confident=False):
    return {"word": word, "sep": False, "options": list(options), "fconfident": confident}


def sep(word):
    return {"word": word, "sep": True, "options": []}


class Resp:
    def __init__(self, data):
        self.data = data

    def raise_for_status(self):
        pass

    def json(self):
        return self.data


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("קריאת רשת לא מדומה")

    monkeypatch.setattr(nakdan.requests, "post", fail)


def fake_net(monkeypatch, dicta=None):
    """dicta: רשימת טוקנים או None (תקלה)."""
    calls = []

    def post(url, **kwargs):
        calls.append((url, kwargs["json"]))
        assert url == nakdan.DICTA_API_URL
        if dicta is None:
            raise ConnectionError("down")
        return Resp(dicta)

    monkeypatch.setattr(nakdan.requests, "post", post)
    return calls


def test_options_cleaned_unique_and_qamats_qatan(monkeypatch, tmp_path):
    calls = fake_net(monkeypatch, dicta=[tok("כל", KOL, KOL2, KOL[:2] + "|" + KOL[2:])])
    result = nakdan.vocalize_words("כָּל", tmp_path)
    assert result["words"] == [
        {"original": "כָּל", "best": KOL, "options": [KOL, KOL2], "ambiguous": True, "source": "dicta"}
    ]
    assert result["warnings"] == []
    assert calls[0][1]["keepqq"] is True
    assert calls[0][1]["data"] == "כל"


def test_alignment_by_letters_when_dicta_splits_and_skips(monkeypatch, tmp_path):
    fake_net(monkeypatch, dicta=[
        tok("ג'ורג", "ג'וֹרְג"), sep("' "), tok('צה"ל', 'צַהַ"ל'), sep(" "),
        sep("אבג"), sep(" "), tok("שלום", HELLO),
    ])
    result = nakdan.vocalize_words("ג'ורג' צה\"ל אבג שלום", tmp_path)
    assert [w["best"] for w in result["words"]] == ["ג'וֹרְג'", 'צַהַ"ל', "אבג", HELLO]
    assert "אבג" in result["warnings"][0]


def test_missing_token_does_not_shift_words(monkeypatch, tmp_path):
    fake_net(monkeypatch, dicta=[tok("שלום", HELLO)])
    result = nakdan.vocalize_words("כל שלום", tmp_path)
    assert [w["best"] for w in result["words"]] == ["כל", HELLO]
    assert result["warnings"]


def test_confident_word_not_ambiguous(monkeypatch, tmp_path):
    fake_net(monkeypatch, dicta=[tok("שלום", HELLO, SHLOM, confident=True)])
    assert nakdan.vocalize_words("שלום", tmp_path)["words"][0]["ambiguous"] is False


def test_vocalize_text_preserves_layout_punctuation_melisma(monkeypatch, tmp_path):
    fake_net(monkeypatch, dicta=[
        tok("כל", KOL), sep(" "), tok("שלום", HELLO), sep(" "), tok("בן", "בֶּן"), sep(" "), tok("שלום", HELLO),
    ])
    out = nakdan.vocalize_text("כל,  - \nש-לום! בן־שלום [a b]", tmp_path)
    assert nfd(out) == nfd(f"{KOL},  - \nשָׁ-לוֹם! בֶּן־{HELLO} [a b]")


def test_hyphen_position_when_dicta_drops_vav(monkeypatch, tmp_path):
    fake_net(monkeypatch, dicta=[tok("ציפור", "צִפּוֹר")])
    assert nfd(nakdan.vocalize_text("צי-פור", tmp_path)) == nfd("צִ-פּוֹר")
    fake_net(monkeypatch, dicta=[tok("שולחן", "שֻׁלְחָן")])
    assert nfd(nakdan.vocalize_text("שול-חן", tmp_path)) == nfd("שֻׁלְ-חָן")


def test_split_syllables(monkeypatch, tmp_path):
    split = nakdan.split_vocalized_word_to_syllables
    assert nfd(split(HELLO)) == nfd("שָׁ-לוֹם")
    assert nfd(split("חׇכְמָה")) == nfd("חׇכְ-מָה")
    assert nfd(split(f"({HELLO}),")) == nfd("(שָׁ-לוֹם),")
    assert nfd(split("[a b]")) == nfd("[a b]")
    assert nfd(split('צַהַ"ל')) == nfd('צַהַ"ל')
    fake_net(monkeypatch, dicta=[tok("שלום", HELLO)])
    assert nfd(nakdan.vocalize_text("שלום.", tmp_path, split_syllables=True)) == nfd("שָׁ-לוֹם.")


def test_dictionary_roundtrip_and_wins(monkeypatch, tmp_path):
    nakdan.save_user_word(tmp_path, HELLO, SHLOM)  # המפתח נשמר בלי ניקוד
    assert nakdan.load_user_dictionary(tmp_path) == {"שלום": SHLOM}
    fake_net(monkeypatch, dicta=[tok("שלום", HELLO)])
    word = nakdan.vocalize_words("ש-לום", tmp_path)["words"][0]
    assert (word["best"], word["source"], word["ambiguous"]) == (SHLOM, "dict", False)
    assert word["options"] == [SHLOM, HELLO]
    assert nfd(nakdan.vocalize_text("ש-לום", tmp_path)) == nfd("שְׁ-לוֹם")
    nakdan.save_user_word(tmp_path, "שלום", "")
    assert nakdan.load_user_dictionary(tmp_path) == {}
    assert [p.name for p in tmp_path.iterdir()] == [nakdan.USER_DICTIONARY_NAME]


def test_dictionary_answers_when_dicta_down(monkeypatch, tmp_path):
    nakdan.save_user_word(tmp_path, "שלום", SHLOM)
    calls = fake_net(monkeypatch)
    result = nakdan.vocalize_words("שלום", tmp_path)
    assert result["words"][0]["best"] == SHLOM
    assert result["warnings"]
    assert len(calls) == 1  # רק הניסיון לדיקטה


def test_dictionary_validation_and_corrupt_file(tmp_path):
    for bad in ("", "abc", "שתי מילים"):
        with pytest.raises(ValueError):
            nakdan.save_user_word(tmp_path, bad, HELLO)
    with pytest.raises(ValueError):
        nakdan.save_user_word(tmp_path, "שלום", "שתי מילים")
    path = tmp_path / nakdan.USER_DICTIONARY_NAME
    path.write_text("{broken", encoding="utf-8")
    assert nakdan.load_user_dictionary(tmp_path) == {}
    with pytest.raises(RuntimeError):
        nakdan.save_user_word(tmp_path, "שלום", HELLO)
    assert path.read_text(encoding="utf-8") == "{broken"


def test_dictionary_thread_safe(tmp_path):
    words = ["ש" + c for c in "אבגדהוזחטיכלמנסעפצקר"]
    threads = [threading.Thread(target=nakdan.save_user_word, args=(tmp_path, w, w)) for w in words]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(nakdan.load_user_dictionary(tmp_path)) == len(words)


def test_dicta_down_raises(monkeypatch, tmp_path):
    fake_net(monkeypatch)
    with pytest.raises(ConnectionError):
        nakdan.vocalize_words("כל", tmp_path)


def test_no_hebrew_no_network(tmp_path):
    assert nakdan.vocalize_words("abc - 123", tmp_path) == {"words": [], "warnings": []}
    assert nakdan.vocalize_text("  - ", tmp_path) == "  - "


def test_word_regex_geresh_rules():
    text = "ה' ג' ג'ורג' 'שלום' בן־אדם צה\"ל \"כל\""
    assert nakdan.WORD_RE.findall(text) == ["ה'", "ג'", "ג'ורג'", "שלום", "בן", "אדם", 'צה"ל', "כל"]


def test_word_split_by_dicta_is_rejoined(monkeypatch, tmp_path):
    fake_net(monkeypatch, dicta=[tok("של", "שֶׁל"), tok("ום", "וֹם")])
    assert nakdan.vocalize_words("שלום", tmp_path)["words"][0]["best"] == "שֶׁלוֹם"
