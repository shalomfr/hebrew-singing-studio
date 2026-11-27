# -*- coding: utf-8 -*-
"""נקדן עברי (Dicta Nakdan החינמי), מילון אישי וחלוקה אוטומטית להברות."""
from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import unicodedata
from difflib import SequenceMatcher
from pathlib import Path
from typing import Optional

import requests

from hebrew_phonemes import (
    DAGESH,
    HEBREW_LETTERS,
    HOLAM_MARKS,
    SHVA,
    VOWEL_NIQQUD_MAP,
    LetterCluster,
    extract_vowel_from_marks,
    is_divine_name,
    parse_hebrew_clusters,
)

DICTA_API_URL = "https://nakdan-u1-0.loadbalancer.dicta.org.il/api"
HTTP_TIMEOUT_SEC = 20

VALID_GENRES = {"rabbinic", "modern", "premodern"}

USER_DICTIONARY_NAME = "user_dictionary.json"
QAMATS_QATAN = "ׇ"
DICTA_CHUNK_CHARS = 2000          # דיקטה מחזיר 503 על בקשות ארוכות
CGJ = "͏"                    # מחבר בלתי נראה שמגיע בהדבקה מתנ"ך דיגיטלי
_NIQQUD_RE = re.compile("[ְ-ׇֻ]")   # תנועות ושווא
_COMPARED_MARKS = frozenset(chr(c) for c in range(0x05B0, 0x05BD)) | {"ׁ", "ׂ", "ׇ"}

# סימני ניקוד וטעמים בלבד — בלי מקף עברי (05BE), פסק (05C0) וסוף פסוק (05C3) שהם פיסוק
_MARKS = "֑-ׇֽֿׁׂׅׄ"
_MARKS_RE = re.compile("[" + _MARKS + "]")
_UNIT = "[א-ת][" + _MARKS + "]*"
# מילה: אותיות מנוקדות, כולל גרש/גרשיים פנימיים ומקפי פיצול הברות.
# גרש סופי נחשב חלק מהמילה רק אחרי ג/ז/צ/ץ/ת או באות בודדת (אחרת זה פיסוק, כמו מירכאה).
WORD_RE = re.compile(
    _UNIT
    + "(?:(?:['׳][" + _MARKS + "]*|[\"״\\-–])?" + _UNIT + ")*"
    + "(?:(?:(?<=[גזצץת])|(?<=[גזצץת][" + _MARKS + "])"
    + "|(?<![א-ת" + _MARKS + "'׳\"״\\-–][א-ת]))['׳])?"
)

_dictionary_lock = threading.RLock()


def clean_dicta_option(option: str) -> str:
    """מסיר תווי מפריד פנימיים של דיקטה (|) ושומר אותיות וניקוד נקיים."""
    return option.replace("|", "")


def call_dicta_api(text: str, genre: str) -> list[dict]:
    """מנקד טקסט דרך API של דיקטה ומחזיר את רשימת הטוקנים הגולמית (word, sep, options, fconfident)."""
    safe_genre = genre if genre in VALID_GENRES else "rabbinic"
    payload = {
        "task": "nakdan",
        "data": text,
        "genre": safe_genre,
        "addmorph": False,
        "keepqq": True,  # שומר קמץ קטן (U+05C7) ולא ממיר אותו לקמץ רגיל
        "nodageshdefective": False,
        "patach": False,
        "keepmetagim": False,
    }
    resp = requests.post(DICTA_API_URL, json=payload, timeout=HTTP_TIMEOUT_SEC)
    resp.raise_for_status()
    items = resp.json()
    if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
        raise RuntimeError("תגובה לא צפויה מ-Dicta")
    return items


def format_cluster(cluster: LetterCluster) -> str:
    """משחזר מחרוזת עברית מאשכול אות + ניקוד + גרש."""
    # סדר ניקוד תקני: שי"ן/שׂי"ן -> דגש -> תנועה/שווא -> גרש
    ordered = sorted(cluster.marks, key=lambda m: (0 if m in ("ׁ", "ׂ") else 1 if m == DAGESH else 2, ord(m)))
    return cluster.letter + "".join(ordered) + ("'" if cluster.geresh else "")


def has_vowel_mark(cluster: LetterCluster) -> bool:
    """בודק אם לאשכול יש תנועה, כולל קמץ קטן."""
    return QAMATS_QATAN in cluster.marks or extract_vowel_from_marks(cluster) is not None


def is_mater_vav(cluster: LetterCluster) -> bool:
    """בודק אם ו׳ היא אם קריאה (חולם מלא או שורוק)."""
    if cluster.letter != "ו":
        return False
    has_holam = bool(cluster.marks & HOLAM_MARKS)
    has_shuruq = DAGESH in cluster.marks and not (cluster.marks & (set(VOWEL_NIQQUD_MAP) | {QAMATS_QATAN}))
    return has_holam or has_shuruq


def is_mater_yod_or_silent(cluster: LetterCluster, is_last: bool) -> bool:
    """בודק אם י׳/ה׳/א׳ ללא ניקוד משמשות כאם קריאה של ההברה הנוכחית."""
    if has_vowel_mark(cluster) or SHVA in cluster.marks:
        return False
    if cluster.letter == "י":
        return True
    if cluster.letter in ("ה", "א") and is_last and DAGESH not in cluster.marks:
        return True
    return False


def split_vocalized_word_to_syllables(word: str) -> str:
    """מפצל מילה עברית מנוקדת להברות מופרדות במקף (-), מותאם לשירה.

    פיסוק שמסביב למילה נשמר. ראשי תיבות (גרשיים), מילה שכבר מפוצלת ותחביר [פונמות] נשארים כמות שהם.
    """
    if "[" in word:
        return word
    return WORD_RE.sub(lambda m: _split_single_word(m.group(0)), word)


def _split_single_word(word: str) -> str:
    """מפצל מילה אחת (בלי פיסוק) להברות."""
    if any(ch in word for ch in "\"״-–"):
        return word
    clusters = parse_hebrew_clusters(word)
    # שם הוויה נשאר יחידה אחת, כדי שייקרא כשם ולא אות באות
    if len(clusters) <= 1 or is_divine_name(clusters):
        return word

    syllables: list[list[LetterCluster]] = []
    cur: list[LetterCluster] = []
    cur_has_vowel = False

    for idx, cl in enumerate(clusters):
        is_last = idx == len(clusters) - 1
        next_cl = clusters[idx + 1] if not is_last else None
        has_vowel = has_vowel_mark(cl)
        has_shva = SHVA in cl.marks
        opens_with_mater_vav = (
            not has_vowel and not has_shva and next_cl is not None and is_mater_vav(next_cl)
        )

        # ו׳ שהיא אם קריאה (חולם מלא / שורוק) מצטרפת לעיצור הפותח של ההברה הנוכחית
        if is_mater_vav(cl) and cur and not cur_has_vowel:
            cur.append(cl)
            cur_has_vowel = True
            continue

        # אם קריאה (י/ה/א ללא ניקוד) מצטרפת להברה הנוכחית
        if is_mater_yod_or_silent(cl, is_last) and cur_has_vowel and not opens_with_mater_vav:
            cur.append(cl)
            continue

        # אם כבר יש תנועה בהברה הנוכחית ומתחיל עיצור עם תנועה חדשה (או לפני וֹ/וּ) -> הברה חדשה
        if cur_has_vowel and (has_vowel or opens_with_mater_vav):
            syllables.append(cur)
            cur = [cl]
            cur_has_vowel = has_vowel
            continue

        # אות סוגרת (שווא נח או עיצור סופי) נדבקת לסוף ההברה הנוכחית
        if cur_has_vowel and (has_shva or not has_vowel):
            cur.append(cl)
            if not is_last:
                syllables.append(cur)
                cur = []
                cur_has_vowel = False
            continue

        cur.append(cl)
        if has_vowel:
            cur_has_vowel = True

    if cur:
        if not cur_has_vowel and syllables:
            syllables[-1].extend(cur)
        else:
            syllables.append(cur)

    return "-".join("".join(format_cluster(c) for c in syl) for syl in syllables)


def restore_internal_hyphens(vocalized_word: str, split_positions: list[int]) -> str:
    """מוסיף '-' לפני האות העברית באינדקס המבוקש, בלי לגעת בשאר התווים."""
    if not split_positions:
        return vocalized_word
    pos_set = set(split_positions)
    out: list[str] = []
    letter_idx = 0
    for ch in vocalized_word:
        if ch in HEBREW_LETTERS:
            if letter_idx in pos_set and letter_idx > 0:
                out.append("-")
            letter_idx += 1
        out.append(ch)
    return "".join(out)


def strip_niqqud(text: str) -> str:
    """מסיר ניקוד וטעמים (פיסוק עברי כמו מקף עליון נשמר) כדי לאפשר ניקוד מחדש נקי."""
    return _MARKS_RE.sub("", text)


def _letters(text: str) -> str:
    """רק האותיות העבריות של מחרוזת."""
    return "".join(ch for ch in text if ch in HEBREW_LETTERS)


def _plain_word(word: str) -> str:
    """מילה בלי ניקוד ובלי מקפי הברות, עם גרש/גרשיים אחידים. משמשת גם כמפתח במילון."""
    return re.sub("[-–]", "", strip_niqqud(word)).replace("׳", "'").replace("״", '"')


def _map_positions(source: str, target: str) -> dict[int, int]:
    """מיפוי אינדקס-אות במקור לאינדקס-אות ביעד, עבור אותיות תואמות בלבד."""
    mapping: dict[int, int] = {}
    for a, b, size in SequenceMatcher(None, source, target, autojunk=False).get_matching_blocks():
        for k in range(size):
            mapping[a + k] = b + k
    return mapping


def _split_positions(typed_word: str, vocalized: str) -> list[int]:
    """מתרגם את מקפי ההברות שהוקלדו למיקומים במילה המנוקדת (דיקטה עשוי להשמיט ו/י)."""
    segments = re.split("[-–]", typed_word)
    positions: list[int] = []
    count = 0
    for seg in segments[:-1]:
        count += len(_letters(seg))
        positions.append(count)
    if not positions:
        return []
    source = _letters(typed_word)
    mapping = _map_positions(source, _letters(vocalized))
    result = []
    for pos in positions:
        target = next((mapping[i] for i in range(pos, len(source)) if i in mapping), None)
        if target is not None:
            result.append(target)
    return result


# ---------- מילון אישי ----------
# ערך: "מִלָּה", או ניקוד ואחריו "~סוגהברה:פונמות;פונמות" (תיקון הגייה להברה, לכל סוג הברה בנפרד).
# בתוך תיקון: '+' בין פונמות, ';' בין הברות, קטע ריק = אוטומטי.
PRON_SEP = "~"


def vocalization_of(value: str) -> str:
    """החלק המנוקד של ערך במילון, בלי תיקוני ההגייה."""
    return value.split(PRON_SEP, 1)[0]


def _merge_value(old: str, new: str) -> str:
    """שמירת ניקוד בלי תיקוני הגייה לא מוחקת תיקונים קיימים לאותו ניקוד.

    ערך שמסתיים ב-'~' מוחק את התיקונים במפורש.
    """
    if PRON_SEP in new:
        return new.rstrip(PRON_SEP)
    if PRON_SEP not in old:
        return new

    def key(text: str, hyphens: bool) -> str:
        text = vocalization_of(text)
        return unicodedata.normalize("NFD", text if hyphens else re.sub("[-–]", "", text))

    # אותו ניקוד ואותה חלוקה (או שמירה בלי חלוקה) -> הערך הקיים, עם התיקונים
    if key(old, True) == key(new, True) or (not re.search("[-–]", new) and key(old, False) == key(new, False)):
        return old
    return new


def _read_dictionary(project_dir: Path) -> dict[str, str]:
    """קורא את קובץ המילון. זורק ValueError אם הקובץ פגום."""
    path = Path(project_dir) / USER_DICTIONARY_NAME
    with _dictionary_lock:
        if not path.exists():
            return {}
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise ValueError("מבנה לא תקין")
    return {str(k): v for k, v in data.items() if isinstance(v, str) and v}


def load_user_dictionary(project_dir: Path) -> dict[str, str]:
    """טוען את המילון האישי (מילה בלי ניקוד -> מילה מנוקדת). קובץ חסר או פגום -> מילון ריק."""
    try:
        return _read_dictionary(project_dir)
    except (OSError, ValueError):
        return {}


def save_user_word(project_dir: Path, plain_word: str, vocalized: str) -> None:
    """שומר מילה במילון האישי בכתיבה אטומית. ניקוד ריק מוחק את הערך.

    זורק ValueError על קלט לא תקין ו-RuntimeError אם קובץ המילון פגום.
    """
    key = _plain_word(str(plain_word or "").strip())
    if not WORD_RE.fullmatch(key):
        raise ValueError("יש להזין מילה עברית אחת")
    value = str(vocalized or "").strip()
    if value and (any(ch.isspace() for ch in value) or not _letters(vocalization_of(value))):
        raise ValueError("הניקוד חייב להיות מילה עברית אחת")

    path = Path(project_dir) / USER_DICTIONARY_NAME
    with _dictionary_lock:
        try:
            words = _read_dictionary(project_dir)
        except ValueError as exc:
            # לא דורסים קובץ פגום — אחרת כל המילון יאבד
            raise RuntimeError(f"קובץ המילון {USER_DICTIONARY_NAME} פגום, יש לתקן או להסיר אותו") from exc
        if value:
            words[key] = _merge_value(words.get(key, ""), value)
        elif words.pop(key, None) is None:
            return
        fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=".user_dictionary-", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as tmp:
                json.dump(words, tmp, ensure_ascii=False, indent=2, sort_keys=True)
                tmp.flush()
                os.fsync(tmp.fileno())
            os.replace(tmp_name, path)
        finally:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)


# ---------- ניקוד ----------


def _unique_options(raw_options: list) -> list[str]:
    """מנקה '|' ומסיר כפילויות תוך שמירה על הסדר של דיקטה."""
    seen: set[str] = set()
    result: list[str] = []
    for raw in raw_options:
        option = clean_dicta_option(str(raw)).strip()
        key = unicodedata.normalize("NFD", option)
        if _letters(option) and key not in seen:
            seen.add(key)
            result.append(option)
    return result


def _chunk_words(words: list[str], limit: int = DICTA_CHUNK_CHARS) -> list[str]:
    """מחלק את המילים למקטעים של עד limit תווים (בלי לשבור מילה)."""
    chunks: list[str] = []
    current: list[str] = []
    size = 0
    for word in words:
        if current and size + 1 + len(word) > limit:
            chunks.append(" ".join(current))
            current, size = [], 0
        size += len(word) + (1 if current else 0)
        current.append(word)
    if current:
        chunks.append(" ".join(current))
    return chunks


def _fits_typed(typed: str, option: str) -> bool:
    """האם האפשרות מכילה את כל הניקוד שהמשתמש הקליד, על אותן אותיות."""
    mine = parse_hebrew_clusters(typed)
    other = parse_hebrew_clusters(option)
    if len(mine) != len(other):
        return False
    for a, b in zip(mine, other):
        marks = b.marks
        # מקלדות רגילות כותבות קמץ גם במקום קמץ קטן; קמץ קטן שהוקלד נשאר קטן
        if "ׇ" in marks:
            marks = marks | {"ָ"}
        if a.letter != b.letter or not (a.marks & _COMPARED_MARKS) <= marks:
            return False
    return True


def _align_tokens(plain_words: list[str], items: list[dict]) -> list[Optional[list[dict]]]:
    """מתאים לכל מילת קלט את טוקני דיקטה לפי רצף האותיות העבריות (לא לפי אינדקס).

    מחזיר None למילה שלא נמצאה לה התאמה מלאה.
    """
    tokens = [(item, _letters(str(item.get("word", "")))) for item in items]
    tokens = [(item, letters) for item, letters in tokens if letters]
    starts: dict[int, int] = {}
    ends: dict[int, int] = {}
    offset = 0
    for idx, (_, letters) in enumerate(tokens):
        starts[offset] = idx
        offset += len(letters)
        ends[offset] = idx

    source = "".join(_letters(w) for w in plain_words)
    mapping = _map_positions(source, "".join(letters for _, letters in tokens))

    aligned: list[Optional[list[dict]]] = []
    pos = 0
    for word in plain_words:
        size = len(_letters(word))
        targets = [mapping.get(i) for i in range(pos, pos + size)]
        pos += size
        first = targets[0]
        if (
            first is None
            or targets != list(range(first, first + size))
            or first not in starts
            or first + size not in ends
        ):
            aligned.append(None)
            continue
        aligned.append([item for item, _ in tokens[starts[first] : ends[first + size] + 1]])
    return aligned


def _options_from_tokens(plain: str, tokens: list[dict]) -> tuple[list[str], bool]:
    """בונה (אפשרויות, דו-משמעי) ממילה אחת של טוקני דיקטה. רשימה ריקה אם אין ניקוד."""
    per_token = [[] if t.get("sep") else _unique_options(t.get("options") or []) for t in tokens]
    if not any(per_token):
        return [], False

    if len(tokens) == 1:
        options = per_token[0]
    else:
        # דיקטה פיצל את המילה — מחברים את האפשרות הראשונה של כל חלק
        options = ["".join(opts[0] if opts else str(t.get("word", "")) for t, opts in zip(tokens, per_token))]
    # אפשרות בלי ניקוד אינה נבחרת כשיש אפשרויות מנוקדות (המיון יציב)
    options = sorted(options, key=lambda o: not _MARKS_RE.search(o))
    # גרש סופי שדיקטה הפריד לטוקן פיסוק
    if plain.endswith("'"):
        options = [o if o.endswith(("'", "׳")) else o + "'" for o in options]

    # דו-משמעי: יש כמה אפשרויות ודיקטה לא סימן ביטחון
    confident = all(t.get("fconfident", False) for t in tokens if not t.get("sep"))
    return options, len(options) > 1 and not confident


def vocalize_words(
    text: str,
    project_dir: Path,
    genre: str = "rabbinic",
) -> dict:
    """מנקד טקסט ומחזיר לכל מילה את הניקוד הנבחר ואת כל האפשרויות.

    מחזיר {"words": [{original, best, options, ambiguous, source}], "warnings": [...]}.
    מקור: dict (מילון אישי, גובר תמיד) או dicta.
    """
    text = (text or "").replace(CGJ, "")
    typed = [m.group(0) for m in WORD_RE.finditer(text)]
    warnings: list[str] = []
    if not typed:
        return {"words": [], "warnings": warnings}

    try:
        user_words = _read_dictionary(project_dir)
    except (OSError, ValueError):
        user_words = {}
        warnings.append("קובץ המילון האישי פגום ולא נטען")

    plain = [_plain_word(w) for w in typed]
    items: list[dict] = []
    try:
        for chunk in _chunk_words(plain):
            items.extend(call_dicta_api(chunk, genre))
    except Exception:  # noqa: BLE001
        items = []
        if not all(word in user_words for word in plain):
            raise
        warnings.append("שרת דיקטה אינו זמין — הניקוד נלקח מהמילון האישי")

    words: list[dict] = []
    failed: list[str] = []
    for original, key, tokens in zip(typed, plain, _align_tokens(plain, items)):
        options, ambiguous = _options_from_tokens(key, tokens) if tokens else ([], False)
        word_source = "dicta"
        if key in user_words:
            best = vocalization_of(user_words[key])
            options = [best] + [o for o in options if o != best]
            ambiguous, word_source = False, "dict"
        elif _NIQQUD_RE.search(original):
            # המשתמש ניקד בעצמו: בוחרים אפשרות שמתיישבת עם הניקוד, ואחרת שומרים כמו שהוקלד
            mine = re.sub("[-–]", "", original)
            exact = unicodedata.normalize("NFD", mine)
            best = next((o for o in options if unicodedata.normalize("NFD", o) == exact), None)
            if best is None:
                best = next((o for o in options if _fits_typed(mine, o)), mine)
            if best not in options:
                options = [best] + options
        elif options:
            best = options[0]
        else:
            best, options, word_source = original, [original], "dicta"
            failed.append(key)
        words.append(
            {"original": original, "best": best, "options": options, "ambiguous": ambiguous, "source": word_source}
        )
    if failed:
        warnings.append("לא נמצא ניקוד למילים: " + ", ".join(dict.fromkeys(failed)))

    return {"words": words, "warnings": warnings}


def vocalize_text(
    text: str,
    project_dir: Path,
    genre: str = "rabbinic",
    split_syllables: bool = False,
) -> str:
    """מנקד טקסט עברי תוך שמירה על רווחים, פיסוק, מליזמות (-) ופיצולי הברות, עם אפשרות פיצול להברות."""
    if not text or not text.strip():
        return text
    text = text.replace(CGJ, "")

    words = iter(vocalize_words(text, project_dir, genre=genre)["words"])

    def replace(match: re.Match) -> str:
        typed = match.group(0)
        best = next(words)["best"]
        # בלי פיצול, או כשכבר פוצל ידנית: מילה שלא השתנתה נשארת בדיוק כמו שהוקלדה
        if best == typed and (not split_syllables or re.search("[-–]", typed)):
            return typed
        # פיצול ידני או [פונמות] שנשמרו במילון גוברים
        if "[" in best:
            return best
        if re.search("[-–]", best):
            if split_syllables:
                return best
            best = re.sub("[-–]", "", best)
        if split_syllables:
            return split_vocalized_word_to_syllables(best)
        return restore_internal_hyphens(best, _split_positions(typed, best))

    return WORD_RE.sub(replace, text)
