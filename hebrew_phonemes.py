# -*- coding: utf-8 -*-
"""המרת הברות בעברית (מנוקדת או ללא ניקוד) לפונמות DiffSinger הגבריות של TIGER v106."""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

VOWEL_PHONEMES: frozenset[str] = frozenset(
    {"aa", "ee", "iy", "oo", "uu", "a", "eh", "ih", "oh", "uw", "ah", "uh", "ey", "ow", "ay", "oy", "aw"}
)
HEBREW_LETTERS: frozenset[str] = frozenset("אבגדהוזחטיךכלםמןנסעףפץצקרשת")

# סימני ניקוד עבריים
DAGESH = "ּ"
SHIN_DOT = "ׁ"
SIN_DOT = "ׂ"
SHVA = "ְ"
HOLAM_MARKS = frozenset({"ֹ", "ֺ"})
HOLAM_HASER_FOR_VAV = "ֺ"  # חולם על ו׳ עיצורית
HIRIQ = "ִ"
TSERE = "ֵ"
SEGOL = "ֶ"
PATAH = "ַ"
QAMATS = "ָ"
HOLAM = "ֹ"
QUBUTS = "ֻ"
QAMATS_QATAN = "ׇ"

# תנועות בהגייה ספרדית (בסיס לכל ההברות)
VOWEL_NIQQUD_MAP: dict[str, str] = {
    "ֱ": "eh",  # חטף סגול
    "ֲ": "a",   # חטף פתח
    "ֳ": "oh",  # חטף קמץ
    "ִ": "iy",  # חיריק
    "ֵ": "eh",  # צירה
    "ֶ": "eh",  # סגול
    "ַ": "a",   # פתח
    "ָ": "a",   # קמץ
    "ֹ": "oh",  # חולם
    "ֺ": "oh",  # חולם חסר
    "ֻ": "uw",  # קובוץ
    "ׇ": "oh",  # קמץ קטן
}

# תנועות שמשתנות לפי ההברה (מסורת ההגייה); כל סימן שאינו כאן זהה בכל ההברות
HAVARA_VOWELS: dict[str, dict[str, str]] = {
    "litai": {TSERE: "ey", QAMATS: "oh"},
    "chasidi": {TSERE: "ay", HOLAM: "oy", HOLAM_HASER_FOR_VAV: "oy", QUBUTS: "iy"},
}
VALID_HAVAROT = ("sefaradi", "litai", "chasidi")
VALID_HOLAM_LITA = ("ey", "oy")

# תנועות שאחריהן פתח בסוף אותו טקסט הוא בוודאות פתח גנובה (חיריק, צירה, חולם; שורוק נבדק בנפרד)
GENUVAH_TRIGGER_MARKS = frozenset({HIRIQ, TSERE, HOLAM, HOLAM_HASER_FOR_VAV})
WORD_END_PUNCTUATION = ".,!?;:׃"
# תווים שאינם אותיות אך מותרים בטקסט בלי אזהרה
IGNORED_CHARS = frozenset(
    WORD_END_PUNCTUATION
    + "'\"-()[]׳״–—‘’“”…͏‌‍‎‏"
)

SIMPLE_CONSONANTS: dict[str, str] = {
    "ד": "d",
    "ח": "hx",  # ח׳ גרונית
    "ט": "t",   # ט׳/ת׳ מאומנת באנגלית/יפנית של TIGER
    "ק": "k",
    "ל": "l",
    "מ": "m",
    "ם": "m",
    "נ": "n",
    "ן": "n",
    "ס": "s",
    "ך": "hx",
    "ף": "f",
    "ץ": "ts",
}


@dataclass(frozen=True)
class LetterCluster:
    """אות עברית יחידה יחד עם כל סימני הניקוד וגרש אופציונלי."""

    letter: str
    marks: frozenset[str]
    geresh: bool


def parse_hebrew_clusters(text: str) -> list[LetterCluster]:
    """מפרק טקסט עברי לרשימת אשכולות של (אות + סימני ניקוד + גרש)."""
    clusters: list[LetterCluster] = []
    idx = 0
    while idx < len(text):
        ch = text[idx]
        if ch not in HEBREW_LETTERS:
            idx += 1
            continue
        idx += 1
        marks: set[str] = set()
        geresh = False
        while idx < len(text) and ("֑" <= text[idx] <= "ׇ" or text[idx] in ("'", "׳")):
            if text[idx] in ("'", "׳"):
                geresh = True
            else:
                marks.add(text[idx])
            idx += 1
        clusters.append(LetterCluster(ch, frozenset(marks), geresh))
    return clusters


def is_shuruq(cluster: LetterCluster) -> bool:
    """בודק האם האשכול הוא שורוק (ו׳ עם דגש, בלי תנועה ובלי שווא)."""
    return (
        cluster.letter == "ו"
        and DAGESH in cluster.marks
        and SHVA not in cluster.marks
        and not (cluster.marks & set(VOWEL_NIQQUD_MAP))
    )


def vowel_mark(cluster: LetterCluster) -> str | None:
    """מחזיר את סימן התנועה של האשכול; שורוק מיוצג כקובוץ."""
    if is_shuruq(cluster):
        return QUBUTS
    if cluster.letter == "ו" and cluster.marks & HOLAM_MARKS:
        return HOLAM
    for mark in VOWEL_NIQQUD_MAP:
        if mark in cluster.marks:
            return mark
    return None


def extract_vowel_from_marks(cluster: LetterCluster) -> str | None:
    """שולף תנועה (בהגייה ספרדית) מסימני הניקוד של אות בודדת, כולל שורוק/חולם מלא ב-ו׳."""
    mark = vowel_mark(cluster)
    return VOWEL_NIQQUD_MAP[mark] if mark else None


def havara_vowel(mark: str, havara: str, holam_lita: str) -> str:
    """ממיר סימן תנועה לפונמה לפי ההברה. קמץ בחסידית מוכרע אחר כך (הברה פתוחה/סגורה)."""
    if havara == "litai" and mark in HOLAM_MARKS:
        return holam_lita
    return HAVARA_VOWELS.get(havara, {}).get(mark, VOWEL_NIQQUD_MAP[mark])


def is_bare(cluster: LetterCluster) -> bool:
    """אות בלי תנועה, בלי שווא ובלי דגש."""
    return vowel_mark(cluster) is None and SHVA not in cluster.marks and DAGESH not in cluster.marks


def map_consonant(
    clusters: list[LetterCluster],
    idx: int,
    phonemes: list[str],
    r_phoneme: str,
    soft_tav: bool,
) -> str | None:
    """ממיר את האות במקום idx לפונמת עיצור (או None לאם קריאה/אות שותקת)."""
    cluster = clusters[idx]
    prev = clusters[idx - 1] if idx > 0 else None
    is_last = idx == len(clusters) - 1
    ch, marks, geresh = cluster.letter, cluster.marks, cluster.geresh
    has_dagesh = DAGESH in marks
    if ch in ("א", "ע"):
        return None
    if ch == "ה":
        if is_last and not has_dagesh and vowel_mark(cluster) is None:
            return None
        return "hh"
    if ch == "ו":
        if is_shuruq(cluster):
            return None
        if HOLAM_HASER_FOR_VAV in marks:
            return "v"
        if HOLAM in marks:
            # חולם מלא נשען על עיצור קודם חסר תנועה; אחרי תנועה/שווא או בראש ההברה זו ו׳ עיצורית
            if prev is not None and vowel_mark(prev) is None and SHVA not in prev.marks:
                return None
            return "v"
        if prev is not None and is_bare(cluster) and vowel_mark(prev) in HOLAM_MARKS:
            return None
        return "v"
    if ch == "י":
        if prev is not None and is_bare(cluster):
            # יו״ד שנבלעת בתנועה או בדיפתונג שלפניה
            if phonemes and phonemes[-1] in ("iy", "ey", "ay", "oy"):
                return None
            if SEGOL in prev.marks:
                return None
            # סיומת ָיו (אֵלָיו): היו״ד שותקת
            if QAMATS in prev.marks and idx == len(clusters) - 2:
                last = clusters[-1]
                if last.letter == "ו" and is_bare(last):
                    return None
        return "y"
    if ch == "ת":
        return "s" if soft_tav and not has_dagesh else "t"
    if ch == "ב":
        return "b" if has_dagesh else "v"
    if ch == "ג":
        return "jh" if geresh else "g"
    if ch == "ז":
        return "zh" if geresh else "z"
    if ch == "כ":
        return "k" if has_dagesh else "hx"
    if ch == "פ":
        return "p" if has_dagesh else "f"
    if ch == "צ":
        return "ch" if geresh else "ts"
    if ch == "ש":
        return "s" if SIN_DOT in marks else "sh"
    if ch == "ר":
        return r_phoneme
    return SIMPLE_CONSONANTS.get(ch)


def has_any_vowel_niqqud(clusters: list[LetterCluster]) -> bool:
    """בודק האם ההברה מנוקדת בתנועה כלשהי (או שווא)."""
    return any(vowel_mark(c) is not None or SHVA in c.marks for c in clusters)


def is_patah_genuvah(clusters: list[LetterCluster], word_final: bool) -> bool:
    """בודק האם ההברה מסתיימת בפתח גנובה (חַ / עַ / הַּ בסוף מילה)."""
    last = clusters[-1]
    if PATAH not in last.marks:
        return False
    if not (last.letter in ("ח", "ע") or (last.letter == "ה" and DAGESH in last.marks)):
        return False
    if word_final:
        return True
    # בלי מידע חיצוני: רק כשבאותו טקסט קודמת תנועה ארוכה (רוּחַ, נֹחַ, מָשִׁיחַ)
    previous = [c for c in clusters[:-1] if vowel_mark(c)]
    if not previous:
        return False
    return is_shuruq(previous[-1]) or vowel_mark(previous[-1]) in GENUVAH_TRIGGER_MARKS


SHVA_NA_INITIAL = frozenset("ילמנרו")
GUTTURALS = frozenset("אהחע")
DIVINE_NAME = "יהוה"
NAME_PREFIXES = frozenset("ובכלמשה")
PATAH_PREFIXES = frozenset("ובכל")   # תחיליות שבולעות את האל"ף: וַאדֹנָי, בַּאדֹנָי


def is_divine_name(clusters: list[LetterCluster]) -> bool:
    """האם המילה היא שם הוויה, עם או בלי תחיליות."""
    letters = "".join(c.letter for c in clusters)
    prefix = letters[: -len(DIVINE_NAME)]
    return letters.endswith(DIVINE_NAME) and len(prefix) <= 3 and set(prefix) <= NAME_PREFIXES


def read_holy_names(clusters: list[LetterCluster]) -> tuple[list[LetterCluster], str | None]:
    """ממיר שם הוויה לקריאתו (אדני / אלהים) ו-ה' להשם. מחזיר (אשכולות, אזהרה או None)."""
    if is_divine_name(clusters):
        prefixes = list(clusters[: -len(DIVINE_NAME)])
        # שם שנוקד בחיריק תחת הוי"ו נקרא אלהים
        name = "אֱלֹהִים" if HIRIQ in clusters[-2].marks else "אֲדֹנָי"
        tail = parse_hebrew_clusters(name)
        warning = f"שם הוויה נקרא {name}; כדי לפרוס על כמה תווים כתבו את הקריאה עם מקפים"
        if prefixes and prefixes[-1].letter in PATAH_PREFIXES and name == "אֲדֹנָי":
            last = prefixes[-1]
            prefixes[-1] = LetterCluster(last.letter, frozenset({PATAH} | (last.marks & {DAGESH})), False)
            tail = tail[1:]
        return prefixes + tail, warning
    last = clusters[-1]
    prefixes = clusters[:-1]
    if (
        last.letter == "ה" and last.geresh and not last.marks and len(prefixes) <= 2
        and all(c.letter in NAME_PREFIXES for c in prefixes)
    ):
        return list(prefixes) + parse_hebrew_clusters("הַשֵּׁם"), None
    return clusters, None


# הקשר מילה בתוך הטקסט עצמו: "{ההברה הקודמת}ההברה" (לשימוש מי שאינו יכול להעביר פרמטר)
CONTEXT_RE = re.compile(r"^\{([^{}]*)\}")
LONG_VOWEL_MARKS = frozenset({QAMATS, TSERE, HOLAM, HOLAM_HASER_FOR_VAV})


def ends_with_long_vowel(clusters: list[LetterCluster]) -> bool:
    """האם ההברה נגמרת בתנועה גדולה (קמץ, צירה, חולם, שורוק, חיריק מלא)."""
    last = clusters[-1]
    if is_shuruq(last) or (last.letter == "ו" and last.marks & HOLAM_MARKS):
        return True
    if len(clusters) > 1 and is_bare(last) and last.letter in "יאה":
        mark = vowel_mark(clusters[-2])
        return mark in LONG_VOWEL_MARKS or (last.letter == "י" and mark == HIRIQ)
    return vowel_mark(last) in LONG_VOWEL_MARKS


def is_medial_shva_na(clusters: list[LetterCluster], previous: list[LetterCluster]) -> bool:
    """שווא בראש הברה שאינה ראשונה במילה: נע אחרי שווא, בדגש, לפני אות זהה או אחרי תנועה גדולה."""
    first = clusters[0]
    return (
        SHVA in previous[-1].marks
        or DAGESH in first.marks
        or clusters[1].letter == first.letter
        or ends_with_long_vowel(previous)
    )


def is_shva_na(clusters: list[LetterCluster], idx: int) -> bool:
    """שווא נע (נהגה כסגול): בראש ההברה לפני גרונית או באותיות ילמנרו,
    שני מבין שני שוואים רצופים, או תחת דגש חזק."""
    cluster = clusters[idx]
    if SHVA not in cluster.marks:
        return False
    if len(clusters) == 1:
        return True
    is_last = idx == len(clusters) - 1
    if idx == 0:
        return cluster.letter in SHVA_NA_INITIAL or clusters[1].letter in GUTTURALS
    prev = clusters[idx - 1]
    if SHVA in prev.marks:
        return not is_last
    # דגש אחרי תנועה הוא דגש חזק; תי"ו או כ"ף סופית (אַתְּ) נשארות בשווא נח
    return (
        DAGESH in cluster.marks
        and vowel_mark(prev) is not None
        and not (is_last and cluster.letter in "תך")
    )


def find_unknown_chars(text: str) -> list[str]:
    """מחזיר את התווים בטקסט שהממיר לא מכיר (לפי סדר הופעה, ללא כפילויות)."""
    unknown: list[str] = []
    for ch in text:
        known = ch in HEBREW_LETTERS or "֑" <= ch <= "ׇ" or ch in IGNORED_CHARS or ch.isspace()
        if not known and ch not in unknown:
            unknown.append(ch)
    return unknown


def resolve_chasidi_qamats(phonemes: list[str], positions: list[int]) -> None:
    """חסידית: קמץ גדול בהברה פתוחה = u, בהברה סגורה = o."""
    for pos in positions:
        following = phonemes[pos + 1 : pos + 3]
        # עיצור שאחריו תנועה פותח את ההברה הבאה (כשכמה הברות נכתבו יחד)
        is_open = (
            not following
            or following[0] in VOWEL_PHONEMES
            or (len(following) == 2 and following[1] in VOWEL_PHONEMES)
        )
        phonemes[pos] = "uw" if is_open else "oh"


def analyze_syllable(
    syllable: str,
    r_style: str = "rolled",
    havara: str = "sefaradi",
    word_final: bool = False,
    holam_lita: str = "ey",
    prev_syllable: str | None = None,
) -> dict[str, list[str]]:
    """ממיר הברה לפונמות ומחזיר גם אזהרות: {"phonemes": [...], "warnings": [...]}.

    havara: "sefaradi" | "litai" | "chasidi" (ערך לא מוכר נחשב ספרדית).
    holam_lita: "ey" | "oy" - הגיית החולם בהברה ליטאית.
    word_final: ההברה היא האחרונה במילה (משפיע על פתח גנובה).
    prev_syllable: ההברה הקודמת באותה מילה (None או ריק = ראש מילה / לא ידוע). משפיע על שווא
    בראש ההברה. אפשר להעביר אותה גם בתוך הטקסט: "{הקודמת}הנוכחית".
    טקסט בתוך [..] מוחזר כפונמות גולמיות.
    """
    original = syllable.strip()
    context = CONTEXT_RE.match(original)
    if context:
        prev_syllable = prev_syllable or context.group(1)
        original = original[context.end():].strip()
    if original.startswith("[") and original.endswith("]"):
        raw = [tok for tok in original[1:-1].split() if tok]
        if raw:
            return {"phonemes": raw, "warnings": []}
        return {"phonemes": ["a"], "warnings": ["סוגריים ריקים - נוספה תנועת ברירת מחדל (a)"]}

    if havara not in VALID_HAVAROT:
        havara = "sefaradi"
    if holam_lita not in VALID_HOLAM_LITA:
        holam_lita = "ey"

    # פירוק צורות תצוגה (U+FB1D-U+FB4F) לאות + ניקוד
    cleaned = unicodedata.normalize("NFKD", original)
    warnings: list[str] = []
    unknown = find_unknown_chars(cleaned)
    if unknown:
        warnings.append(f"תווים לא מוכרים ב-\"{original}\": {' '.join(unknown)}")

    r_phoneme = "rx" if r_style == "guttural" else "dx"
    clusters = parse_hebrew_clusters(cleaned)
    if not clusters:
        warnings.append(f"אין אותיות עבריות ב-\"{original}\" - נוספה תנועת ברירת מחדל (a)")
        return {"phonemes": ["a"], "warnings": warnings}

    clusters, name_warning = read_holy_names(clusters)
    if name_warning:
        warnings.append(name_warning)
    genuvah = is_patah_genuvah(clusters, word_final or cleaned[-1] in WORD_END_PUNCTUATION)
    is_vocalized = has_any_vowel_niqqud(clusters)
    # ת׳ רפה (s) באשכנזית רק בטקסט מנוקד - בטקסט ללא ניקוד אין דרך לדעת אם יש דגש
    pointed = is_vocalized or any(DAGESH in c.marks for c in clusters)
    soft_tav = havara != "sefaradi" and pointed

    previous = parse_hebrew_clusters(unicodedata.normalize("NFKD", prev_syllable or ""))
    phonemes: list[str] = []
    qamats_positions: list[int] = []

    for idx, cluster in enumerate(clusters):
        is_last = idx == len(clusters) - 1
        mark = vowel_mark(cluster)
        vowel = havara_vowel(mark, havara, holam_lita) if mark else None
        consonant = map_consonant(clusters, idx, phonemes, r_phoneme, soft_tav)

        if not is_vocalized and vowel is None and idx > 0:
            if cluster.letter == "ו":
                consonant, vowel = None, "oh"
            elif cluster.letter == "י":
                consonant, vowel = None, "iy"
            elif cluster.letter in ("א", "ה") and is_last:
                consonant, vowel = None, "a"

        if vowel is None:
            # שווא בראש הברה אמצעית נקבע לפי מה שלפניו, ולא כאילו זה ראש מילה
            if idx == 0 and previous and len(clusters) > 1 and SHVA in cluster.marks:
                na = is_medial_shva_na(clusters, previous)
            else:
                na = is_shva_na(clusters, idx)
            if na:
                vowel = "eh"

        if is_last and genuvah:
            # פתח גנובה: התנועה נהגית לפני העיצור
            phonemes.extend(p for p in (vowel, consonant) if p is not None)
            continue

        if consonant is not None:
            phonemes.append(consonant)
        if vowel is not None:
            if mark == QAMATS:
                qamats_positions.append(len(phonemes))
            phonemes.append(vowel)
            # שתי תנועות על אות אחת (יְרוּשָׁלִַם): פתח/קמץ ואחריו חיריק
            if HIRIQ in cluster.marks and cluster.marks & {PATAH, QAMATS}:
                first = QAMATS if QAMATS in cluster.marks else PATAH
                phonemes[-1] = havara_vowel(first, havara, holam_lita)
                if first == QAMATS:
                    qamats_positions.append(len(phonemes) - 1)
                phonemes.extend(["y", "iy"])

    if havara == "chasidi":
        resolve_chasidi_qamats(phonemes, qamats_positions)

    if not any(ph in VOWEL_PHONEMES for ph in phonemes):
        insert_pos = 0 if clusters[0].letter in ("א", "ע") or not phonemes else 1
        phonemes.insert(insert_pos, "a")
        warnings.append(f"אין תנועה ב-\"{original}\" - נוספה תנועת ברירת מחדל (a)")

    return {"phonemes": phonemes, "warnings": warnings}


def syllable_to_phonemes(
    syllable: str,
    r_style: str = "rolled",
    havara: str = "sefaradi",
    word_final: bool = False,
    holam_lita: str = "ey",
) -> list[str]:
    """ממיר הברה בעברית (או פונמות ישירות בתוך [..]) לרשימת פונמות מאומנות של TIGER v106."""
    return analyze_syllable(syllable, r_style, havara, word_final, holam_lita)["phonemes"]
