# -*- coding: utf-8 -*-
"""בדיקות שרת ותמלול. אין כאן שום קריאת רשת אמיתית."""
from __future__ import annotations

import inspect
import io
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import requests
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import server  # noqa: E402
import transcribe  # noqa: E402

REAL_RENDER_CONFIG = server.engine.RenderConfig


@pytest.fixture(autouse=True)
def isolate(monkeypatch, tmp_path):
    """חוסם רשת, מפנה את הפלט לתיקייה זמנית ומאפס מצב גלובלי."""

    def no_network(*args, **kwargs):
        raise AssertionError("ניסיון לגשת לרשת מתוך בדיקה")

    for name in ("request", "get", "post"):
        monkeypatch.setattr(requests, name, no_network)
    monkeypatch.setattr(server, "OUT_DIR", tmp_path)
    monkeypatch.setattr(server.engine, "RenderConfig", lambda **kw: SimpleNamespace(**kw))
    server.jobs.clear()


@pytest.fixture
def client():
    server.app.config["TESTING"] = False
    return server.app.test_client()


def wait_job(client, job_id, timeout=60.0):
    end = time.time() + timeout
    while time.time() < end:
        info = client.get(f"/api/job/{job_id}").get_json()
        if info["status"] != "running":
            return info
        time.sleep(0.02)
    raise AssertionError("המשימה לא הסתיימה")


def project(pitches=(60, 62), lyric="לָ", tempo=100):
    return {
        "tempo": tempo,
        "notes": [{"start": i, "len": 1, "pitch": p, "lyric": lyric} for i, p in enumerate(pitches)],
    }


# ---------- אבטחה ----------
def test_no_cors_headers(client):
    resp = client.get("/api/job/x", headers={"Origin": "http://localhost"})
    assert resp.status_code == 200
    assert "Access-Control-Allow-Origin" not in resp.headers
    preflight = client.open("/api/render", method="OPTIONS")
    assert "Access-Control-Allow-Origin" not in preflight.headers


@pytest.mark.parametrize("origin", ["null", "http://evil.example", "https://localhost", "http://localhost:9999"])
def test_foreign_origin_rejected(client, origin):
    resp = client.post("/api/split", json={"word": "שלום"}, headers={"Origin": origin})
    assert resp.status_code == 403 and resp.get_json()["error"]


def test_same_origin_allowed_and_foreign_host_rejected(client):
    ok = client.get("/api/job/x", base_url="http://127.0.0.1:8765", headers={"Origin": "http://127.0.0.1:8765"})
    assert ok.status_code == 200
    assert client.get("/api/job/x", base_url="http://evil.example:8765").status_code == 403


def test_post_requires_json(client):
    resp = client.post("/api/render", data='{"project":{}}', content_type="text/plain")
    assert resp.status_code == 415 and resp.get_json()["error"]
    assert client.post("/api/nakdan", data={"text": "א"}).status_code == 415
    assert client.post("/api/nakdan", data="{bad", content_type="application/json").status_code == 400
    assert client.post("/api/nakdan", json=[1]).status_code == 400


def test_cross_site_upload_rejected(client):
    data = {"audio": (io.BytesIO(b"x"), "a.wav")}
    resp = client.post("/api/transcribe", data=data, headers={"Origin": "http://evil.example"})
    assert resp.status_code == 403


# ---------- קבצים ----------
def test_static_served_and_no_traversal(client, monkeypatch, tmp_path):
    static = tmp_path / "static"
    static.mkdir()
    (static / "nakdan.js").write_text("// x", encoding="utf-8")
    monkeypatch.setattr(server, "STATIC_DIR", static)
    resp = client.get("/static/nakdan.js")
    assert resp.status_code == 200 and "javascript" in resp.content_type
    resp.close()
    assert client.get("/static/../server.py").status_code == 404
    assert client.get("/static/..%2Fserver.py").status_code == 404
    assert server.HERE / "static" == Path(server.__file__).parent / "static"


# ---------- פונמות, ניקוד, מילון ----------
def test_phonemes(client, monkeypatch):
    calls = []

    def fake(syllable, **kwargs):
        calls.append((syllable, kwargs))
        return {"phonemes": ["l", "a"], "warnings": ["אזהרה"]}

    monkeypatch.setattr(server.hebrew_phonemes, "analyze_syllable", fake, raising=False)
    resp = client.post("/api/phonemes", json={
        "syllables": ["לָ", "-", "", "מַח"], "havara": "chasidi", "holamLita": "oy",
        "rStyle": "guttural", "wordFinal": [False, False, False, True],
    })
    assert resp.status_code == 200
    assert resp.get_json()["items"] == [
        {"lyric": "לָ", "phonemes": "l a", "warnings": ["אזהרה"]},
        {"lyric": "מַח", "phonemes": "l a", "warnings": ["אזהרה"]},
    ]
    assert calls[1][1] == {"r_style": "guttural", "havara": "chasidi", "holam_lita": "oy", "word_final": True}
    for bad in ({"syllables": "x"}, {"syllables": [1]}, {"syllables": [], "havara": "x"},
                {"syllables": [], "wordFinal": ["כן"]}):
        assert client.post("/api/phonemes", json=bad).status_code == 400


def test_nakdan_endpoints(client, monkeypatch):
    seen = {}
    monkeypatch.setattr(server.nakdan, "vocalize_text", lambda text, d, genre, split_syllables: text + "!")
    assert client.post("/api/nakdan", json={"text": "שלום"}).get_json() == {"text": "שלום!"}

    def fake_words(text, d, genre="rabbinic"):
        seen.update(genre=genre)
        return {"words": [], "warnings": []}

    monkeypatch.setattr(server.nakdan, "vocalize_words", fake_words, raising=False)
    resp = client.post("/api/nakdan/words", json={"text": "שלום", "genre": "modern"})
    assert resp.get_json() == {"words": [], "warnings": []}
    assert seen == {"genre": "modern"}
    assert client.post("/api/nakdan/words", json={"text": "  "}).status_code == 400
    assert client.post("/api/nakdan/words", json={"text": "א", "genre": "x"}).status_code == 400

    def boom(*a, **k):
        raise requests.ConnectionError("down")

    monkeypatch.setattr(server.nakdan, "vocalize_words", boom, raising=False)
    resp = client.post("/api/nakdan/words", json={"text": "שלום"})
    assert resp.status_code == 502 and "הניקוד נכשל" in resp.get_json()["error"]


def test_dictionary_and_split(client, monkeypatch):
    store = {}

    def save(d, word, vocalized):
        if vocalized:
            store[word] = vocalized
        else:
            store.pop(word, None)

    monkeypatch.setattr(server.nakdan, "load_user_dictionary", lambda d: dict(store), raising=False)
    monkeypatch.setattr(server.nakdan, "save_user_word", save, raising=False)
    assert client.post("/api/dictionary", json={"word": "שָׁלוֹם", "vocalized": "שָׁלוֹם"}).get_json() == {"ok": True}
    assert client.get("/api/dictionary").get_json() == {"words": {"שלום": "שָׁלוֹם"}}
    client.post("/api/dictionary", json={"word": "שלום", "vocalized": ""})
    assert store == {}
    for bad in ({"word": "abc", "vocalized": ""}, {"word": "שני דברים", "vocalized": ""},
                {"word": "שלום"}, {"word": "שלום", "vocalized": "abc"}):
        assert client.post("/api/dictionary", json=bad).status_code == 400

    monkeypatch.setattr(server.nakdan, "split_vocalized_word_to_syllables", lambda w: "שָׁ-לוֹם")
    assert client.post("/api/split", json={"word": "שָׁלוֹם"}).get_json() == {"syllables": ["שָׁ", "לוֹם"]}
    assert client.post("/api/split", json={"word": "א ב"}).status_code == 400
    assert client.post("/api/split", json={}).status_code == 400


# ---------- רינדור ----------
@pytest.mark.parametrize("pitches,expected", [((72, 74), -12), ((40, 41), 12), ((55, 60), 0), ((65, 65), 0), ((48, 48), 0)])
def test_auto_octave(pitches, expected):
    assert server.auto_octave_shift(project(pitches)["notes"]) == expected


def test_render_passes_config_and_result(client, monkeypatch):
    seen = {}

    def fake_render(proj, pool, out_dir, cfg, report):
        seen["cfg"] = cfg
        report("עובד", 0.5)
        return SimpleNamespace(filename="g.wav", pitch_shift_applied=cfg.octave_shift,
                               phoneme_preview=[], warnings=["w"])

    monkeypatch.setattr(server.engine, "render_song_diffsinger", fake_render)
    resp = client.post("/api/render", json={
        "project": project((74, 76)), "octaveShift": "auto", "havara": "litai", "holamLita": "oy",
        "depth": 9, "pitchSteps": 20, "velocity": 1.2, "speaker": server.engine.VALID_SPEAKERS[0],
    })
    assert resp.status_code == 200
    info = wait_job(client, resp.get_json()["job"])
    assert info["status"] == "done", info
    assert (info["file"], info["pitchShiftApplied"], info["warnings"]) == ("g.wav", -12, ["w"])
    assert "finished_at" not in info
    cfg = seen["cfg"]
    assert (cfg.havara, cfg.holam_lita, cfg.depth, cfg.pitch_steps, cfg.velocity) == ("litai", "oy", 1.0, 20, 1.2)


@pytest.mark.parametrize("patch", [
    {"project": None},
    {"project": {"notes": []}},
    {"project": {"notes": ["x"]}},
    {"project": project(lyric="-")},
    {"project": project(tempo=0)},
    {"project": project((200,))},
    {"project": {"notes": [{"start": 0, "len": -1, "pitch": 60, "lyric": "א"}]}},
    {"project": {"notes": [{"start": "nan", "len": 1, "pitch": 60, "lyric": "א"}]}},
    {"project": {"notes": [{"start": 1e9, "len": 1, "pitch": 60, "lyric": "א"}]}},
    {"expr": "abc"}, {"steps": [1]}, {"speaker": "nobody"}, {"havara": "x"}, {"octaveShift": 7},
])
def test_render_validation(client, patch):
    resp = client.post("/api/render", json={"project": project(), **patch})
    assert resp.status_code == 400, resp.get_json()
    assert resp.get_json()["error"]


def test_job_errors_and_cleanup(client, monkeypatch):
    def fail(*a):
        raise RuntimeError("נכשל בכוונה")

    monkeypatch.setattr(server.engine, "render_song_diffsinger", fail)
    job = client.post("/api/render", json={"project": project()}).get_json()["job"]
    assert wait_job(client, job) == {"status": "error", "msg": "נכשל בכוונה", "p": 0.0}
    server.jobs[job]["finished_at"] -= server.JOB_TTL_SEC + 1
    assert client.get(f"/api/job/{job}").get_json()["msg"] == "משימה לא נמצאה"
    assert job not in server.jobs


def test_real_modules_match_server_calls():
    """בדיקת אינטגרציה: המנוע, הפונמות והנקדן האמיתיים תואמים את הקריאות של השרת."""
    cfg = REAL_RENDER_CONFIG(
        r_style="rolled", speaker="tiger_vinyl", expr=1.0, gender=0.0, steps=25, octave_shift=0,
        havara="litai", holam_lita="oy", depth=0.6, pitch_steps=12, velocity=1.0,
    )
    assert cfg.pitch_steps == 12
    result = server.hebrew_phonemes.analyze_syllable(
        "מָ", r_style="rolled", havara="sefaradi", word_final=False, holam_lita="ey"
    )
    assert result["phonemes"] and isinstance(result["warnings"], list)
    inspect.signature(server.nakdan.vocalize_words).bind("א", server.HERE, genre="rabbinic")
    inspect.signature(server.nakdan.save_user_word).bind(server.HERE, "א", "")
    inspect.signature(server.nakdan.load_user_dictionary).bind(server.HERE)


# ---------- סטטוס ----------
def test_status_local(client):
    data = client.get("/api/status").get_json()
    assert data["speakers"]
    assert set(data) == {"diffsinger", "speakers"}


# ---------- תמלול ----------
SR = 44100


def tone(midi, seconds, vibrato=0.0):
    t = np.arange(int(seconds * SR)) / SR
    freq = 440.0 * 2 ** ((midi - 69 + vibrato * np.sin(2 * np.pi * 5.5 * t)) / 12)
    phase = 2 * np.pi * np.cumsum(freq) / SR
    wave = 0.5 * np.sin(phase) + 0.2 * np.sin(2 * phase) + 0.1 * np.sin(3 * phase)
    fade = int(0.01 * SR)
    wave[:fade] *= np.linspace(0, 1, fade)
    wave[-fade:] *= np.linspace(1, 0, fade)
    return wave


def silence(seconds):
    return np.zeros(int(seconds * SR))


def melody():
    """דו, מי, סול (לגאטו) לה עם ויברטו, ושני דו חוזרים — בטמפו 120."""
    return np.concatenate([
        silence(0.5), tone(60, 0.5), silence(0.25), tone(64, 0.5), tone(67, 0.5), silence(0.25),
        tone(69, 1.0, vibrato=0.6), silence(0.5), tone(60, 0.4), silence(0.1), tone(60, 0.4), silence(0.3),
    ])


EXPECTED = [(1.0, 60), (2.5, 64), (3.5, 67), (5.0, 69), (8.0, 60), (9.0, 60)]


def check_notes(result):
    notes = result["notes"]
    assert result["tempo"] == 120
    assert [n["pitch"] for n in notes] == [p for _, p in EXPECTED], notes
    for note, (start, _) in zip(notes, EXPECTED):
        assert abs(note["start"] - start) <= 0.25, notes
        assert note["len"] > 0 and note["lyric"] == ""
    for a, b in zip(notes, notes[1:]):
        assert a["start"] + a["len"] <= b["start"] + 1e-9


def test_transcribe_tones(tmp_path):
    path = tmp_path / "m.wav"
    sf.write(path, melody(), SR)
    check_notes(transcribe.transcribe_audio(path, 120))


def test_transcribe_endpoint(client):
    buffer = io.BytesIO()
    sf.write(buffer, melody(), SR, format="WAV")
    buffer.seek(0)
    resp = client.post("/api/transcribe", data={"audio": (buffer, "שירה.wav"), "tempo": "120"},
                       headers={"Origin": "http://localhost"})
    assert resp.status_code == 200, resp.get_json()
    info = wait_job(client, resp.get_json()["job"])
    assert info["status"] == "done", info
    check_notes(info)


def test_transcribe_errors(client, tmp_path):
    assert client.post("/api/transcribe", data={}, content_type="multipart/form-data").status_code == 400
    for data in ({"audio": (io.BytesIO(b"x"), "a.exe")}, {"audio": (io.BytesIO(b""), "a.wav")},
                 {"audio": (io.BytesIO(b"x"), "a.wav"), "tempo": "abc"}):
        assert client.post("/api/transcribe", data=data).status_code == 400
    assert client.post("/api/transcribe", json={}).status_code == 415
    path = tmp_path / "s.wav"
    sf.write(path, silence(1.0), SR)
    with pytest.raises(RuntimeError):
        transcribe.transcribe_audio(path, 100)


def test_dictionary_invalid_key_is_400(client, monkeypatch):
    """שגיאת אימות מהנקדן חוזרת כ-400 ולא כ-500."""
    def boom(*args):
        raise ValueError("מפתח לא חוקי")

    monkeypatch.setattr(server.nakdan, "save_user_word", boom)
    response = client.post("/api/dictionary", json={"word": "שלום!", "vocalized": "שָׁלוֹם"})
    assert response.status_code == 400
    assert response.get_json()["error"] == "מפתח לא חוקי"
