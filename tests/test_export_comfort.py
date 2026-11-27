# -*- coding: utf-8 -*-
"""בדיקות לייצוא (תווים, MusicXML, קריוקי) ולספרייה. הספרייה והפלט בתיקיות זמניות."""
from __future__ import annotations

import shutil
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import server  # noqa: E402

mod = sys.modules["routes_export"]


def note(start, length, pitch, lyric, **extra):
    return {"start": start, "len": length, "pitch": pitch, "lyric": lyric, **extra}


PROJECT = {
    "version": 2, "tempo": 90, "bars": 4, "tray": [],
    "notes": [
        note(0, 1, 62, "שָׁ", wordEnd=False), note(1, 2, 67, "לוֹם", wordEnd=True), note(3, 2, 66, "עֲ", wordEnd=False),
        note(5, 0.5, 64, "-"), note(5.5, 0.5, 65, "לֵי", wordEnd=False), note(6, 2, 62, "כֶם", wordEnd=True),
        note(12, 1.5, 62, "<&>", wordEnd=True, lineStart=True), note(13.5, 0.25, 63, "{\\x}", wordEnd=True),
    ],
}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "LIBRARY_DIR", tmp_path / "library", raising=False)
    monkeypatch.setattr(server, "OUT_DIR", tmp_path / "out")
    (tmp_path / "out").mkdir()
    return server.app.test_client()


# ---------- MusicXML ----------
def test_musicxml_measures_are_full_and_lyrics_are_marked(client):
    data = client.post("/api/export/musicxml", json={"project": PROJECT, "title": "א & ב"}).get_json()
    root = ET.fromstring(data["xml"].encode("utf-8"))
    assert root.findtext("work/work-title") == "א & ב"
    measures = root.findall("part/measure")
    assert len(measures) == 4
    for measure in measures:
        assert sum(int(n.findtext("duration")) for n in measure.findall("note")) == 4 * mod.DIV
    lyrics = [(l.findtext("text"), l.findtext("syllabic"), l.find("extend") is not None) for l in root.iter("lyric")]
    assert lyrics[:5] == [("שָׁ", "begin", False), ("לוֹם", "end", False), ("עֲ", "begin", True),
                          ("לֵי", "middle", False), ("כֶם", "end", False)]
    assert lyrics[5][0] == "<&>"
    # תו שחוצה תיבה נקשר
    ties = [t.get("type") for t in root.iter("tie")]
    assert ties.count("start") == ties.count("stop") >= 1


def test_musicxml_without_niqqud_time_signatures_and_tracks(client):
    project = dict(PROJECT, timeSigs=[{"bar": 0, "num": 3, "den": 4}, {"bar": 2, "num": 6, "den": 8}],
                   tempoMap=[{"beat": 6, "bpm": 120}],
                   tracks=[{"id": 1, "name": "ראשי"}, {"id": 2, "name": "שני", "notes": [note(0, 4, 50, "לָ")]}])
    data = client.post("/api/export/musicxml", json={"project": project, "niqqud": False}).get_json()
    root = ET.fromstring(data["xml"].encode("utf-8"))
    assert len(root.findall("part")) == 2
    assert [e.text for e in root.find("part").iter("beats")] == ["3", "6"]
    assert next(root.iter("text")).text == "ש"
    assert [s.get("tempo") for s in root.iter("sound")] == ["90", "120"]
    first, second = root.findall("part")
    assert len(first.findall("measure")) == len(second.findall("measure"))


def test_spelling_and_key_guess():
    assert mod.guess_fifths([note(0, 1, p, "") for p in (62, 64, 66, 67, 69, 71, 73)]) == 2
    assert mod.spell(66, 2) == ("F", 1, 4)
    assert mod.spell(65, 2) == ("F", 0, 4)
    assert mod.spell(70, -1) == ("B", -1, 4)
    assert mod.spell(65, 6) == ("E", 1, 4)


def test_odd_lengths_and_overlaps_still_fill_measures():
    notes = [note(0.03, 1.31, 60, "א"), note(0.03, 1, 64, ""), note(0.9, 7.77, 61, "ב"), note(9.1, 0.01, 62, "ג")]
    song = mod.read_project({"notes": notes})
    xml, warnings = mod.musicxml(song, mod.read_options({}))
    for measure in ET.fromstring(xml.encode("utf-8")).findall("part/measure"):
        assert sum(int(n.findtext("duration")) for n in measure.findall("note")) == 4 * mod.DIV
    assert len(warnings) == 2


# ---------- דף תווים ----------
def test_sheet_page_is_escaped_and_complete(client):
    data = client.post("/api/export/sheet", json={"project": PROJECT, "title": "<script>x</script>", "credit": "ר' & בנו"}).get_json()
    page = data["html"]
    assert '<meta charset="utf-8">' in page and 'dir="rtl"' in page
    assert "<script>" not in page and "&lt;script&gt;" in page
    assert page.count('class="head"') >= len(PROJECT["notes"])
    assert page.count('class="lyric"') == 7
    assert "שָׁלוֹם" in page            # המילים המלאות מתחת לתווים
    ET.fromstring(page[page.index("<svg"):page.index("</svg>") + 6])


def test_sheet_errors(client):
    assert client.post("/api/export/sheet", json={"project": {"notes": []}}).status_code == 400
    assert client.post("/api/export/sheet", json={"project": {"notes": [note(0, 1, 200, "א")]}}).status_code == 400
    assert client.post("/api/export/sheet", json={"project": {"notes": [note(1e9, 1, 60, "א")]}}).status_code == 400
    assert client.post("/api/export/sheet", data="x", content_type="text/plain").status_code == 415


# ---------- קריוקי ----------
def test_karaoke_subtitles():
    ass = mod.karaoke_ass(mod.read_project(PROJECT), "שם")
    events = [row for row in ass.splitlines() if row.startswith("Dialogue")]
    assert any("{\\c&H33D7FF&}שָׁ{\\c&HFFFFFF&}לוֹם" in row for row in events)
    assert "{\\x}" not in ass.split("[Events]")[1]
    now = [row.split(",") for row in events if ",Now," in row]
    assert all(row[1] < row[2] for row in now)
    assert all(a[2] <= b[1] for a, b in zip(now, now[1:]))       # שורה אחת בכל רגע


def test_karaoke_rejects_bad_audio_name(client):
    if not shutil.which("ffmpeg"):
        pytest.skip("אין ffmpeg")
    for name in ("../server.py", "x.txt", "missing.wav"):
        assert client.post("/api/export/karaoke", json={"project": PROJECT, "audio": name}).status_code == 400


def test_karaoke_video_is_created(client):
    if not shutil.which("ffmpeg"):
        pytest.skip("אין ffmpeg")
    short = {"notes": [note(0, 1, 60, "שָׁ", wordEnd=False), note(1, 1, 62, "לוֹם")], "tempo": 120}
    job = client.post("/api/export/karaoke", json={"project": short, "title": "בדיקה"}).get_json()["job"]
    for _ in range(600):
        state = client.get(f"/api/job/{job}").get_json()
        if state["status"] != "running":
            break
        time.sleep(0.1)
    assert state["status"] == "done", state
    assert (server.OUT_DIR / state["file"]).stat().st_size > 1000


# ---------- ספרייה ----------
def test_library_save_overwrite_and_remove(client, tmp_path):
    assert client.get("/api/library/songs").get_json() == {"items": []}
    saved = client.post("/api/library/songs", json={"name": "שיר/..\\א", "project": PROJECT}).get_json()["id"]
    item = client.get(f"/api/library/songs/{saved}").get_json()
    assert item["project"] == PROJECT and item["name"] == "שיר/..\\א"
    listed = client.get("/api/library/songs").get_json()["items"][0]
    assert listed["notes"] == len(PROJECT["notes"]) and listed["preview"].startswith("שָׁלוֹם")
    changed = dict(PROJECT, tempo=100)
    assert client.post("/api/library/songs", json={"name": "ב", "project": changed, "id": saved}).get_json()["id"] == saved
    history = client.get("/api/library/history").get_json()["items"]
    assert [h["reason"] for h in history] == ["overwrite"]
    assert client.delete(f"/api/library/songs/{saved}", json={}).status_code == 200
    assert client.get("/api/library/songs").get_json() == {"items": []}
    assert len(list((tmp_path / "library" / "trash").iterdir())) == 1


def test_library_input_checks(client):
    assert client.post("/api/library/songs", json={"name": "", "project": PROJECT}).status_code == 400
    assert client.post("/api/library/songs", json={"name": "א", "project": {}}).status_code == 400
    assert client.post("/api/library/songs", json={"name": "א", "project": PROJECT, "id": "../../x"}).status_code == 400
    assert client.get("/api/library/other").status_code == 404
    assert client.get("/api/library/songs/..%5C..%5Cx").status_code in (400, 404)
    assert client.get("/api/library/history/abcdefgh").status_code == 400
    assert client.delete("/api/library/history/abcdefgh", json={}).status_code == 405
    assert client.delete("/api/library/songs/abcdefgh").status_code == 415
    foreign = client.post("/api/library/songs", json={"name": "א", "project": PROJECT},
                          headers={"Origin": "http://evil.example"})
    assert foreign.status_code == 403


def test_history_dedup_restore_and_pruning(client, monkeypatch):
    monkeypatch.setattr(mod, "HISTORY_KEEP", {"auto": 3, "safety": 2})
    post = lambda tempo, reason="auto": client.post(
        "/api/library/history", json={"project": dict(PROJECT, tempo=tempo), "reason": reason}).get_json()
    assert post(60)["created"] is True
    assert post(60)["created"] is False
    safety = post(60, "clear")
    assert safety["created"] is True
    for tempo in range(61, 70):
        post(tempo)
    items = client.get("/api/library/history").get_json()["items"]
    assert sorted(i["reason"] for i in items) == ["auto", "auto", "auto", "clear"]
    assert client.get(f"/api/library/history/{safety['id']}").get_json()["project"]["tempo"] == 60


def test_muted_notes_are_not_exported():
    import routes_export
    song = routes_export.read_project({"tempo": 100, "notes": [
        {"start": 0, "len": 1, "pitch": 60, "lyric": "a"},
        {"start": 1, "len": 1, "pitch": 62, "lyric": "b", "muted": True},
    ]})
    assert [n["lyric"] for n in song["tracks"][0]["notes"]] == ["a"]
