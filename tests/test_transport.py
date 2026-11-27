# -*- coding: utf-8 -*-
"""בדיקות להחלפת קטע בשירה (audio_splice) ולנתיב /api/transport/splice. בלי מודלים אמיתיים."""
from __future__ import annotations

import sys
import threading
import time
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import audio_splice  # noqa: E402
import diffsinger_engine as engine  # noqa: E402
import server  # noqa: E402

SR = engine.SAMPLE_RATE
PHONES = ["<PAD>", "AP", "SP", "a", "l"]


class FakePool:
    def __init__(self):
        self.ph_ac_map = self.ph_dur_map = self.ph_pitch_map = {p: i for i, p in enumerate(PHONES)}
        self.speakers = ("tiger_vinyl",)
        self.run_lock = threading.Lock()

    def ensure_loaded(self):
        """אין מה לטעון."""


def note(start, pitch=60, length=1.0, lyric="לָ"):
    return {"start": start, "len": length, "pitch": pitch, "lyric": lyric, "wordEnd": True}


@pytest.fixture
def env(monkeypatch, tmp_path):
    """הסקה מזויפת: טון לפי הגובה של כל פריים, כך ששינוי תו משנה את הצליל."""
    inferred = []

    def inference(pool, seq, cfg):
        inferred.append(seq)
        midi = np.repeat(seq["note_midi"][0], seq["note_dur"][0])[engine.HEAD_SP_FRAMES:]
        rest = np.repeat(seq["note_rest"][0], seq["note_dur"][0])[engine.HEAD_SP_FRAMES:]
        hz = np.repeat(engine.midi_to_hz(midi), engine.HOP_SIZE)
        gate = np.repeat(~rest, engine.HOP_SIZE)
        return 0.3 * gate * np.sin(2 * np.pi * np.cumsum(hz) / SR)

    monkeypatch.setattr(engine, "run_phrase_inference", inference)
    monkeypatch.setattr(engine, "analyze_syllable", lambda s, **k: {"phonemes": ["l", "a"], "warnings": []})
    monkeypatch.setattr(engine, "PHRASE_CACHE_DIR", tmp_path / "phrases")
    out = tmp_path / "out"
    cfg = engine.RenderConfig(octave_shift=0)
    pool = FakePool()

    def render(notes):
        res = engine.render_song_diffsinger({"tempo": 120, "notes": notes}, pool, out, cfg, lambda *_: None)
        return out / res.filename

    def splice(base, notes, regions, **kw):
        res = audio_splice.splice_render(
            base, {"tempo": 120, "notes": notes}, regions, pool, out, cfg, lambda *_: None, **kw
        )
        return res, out / res["file"]

    return render, splice, inferred, out


def read(path):
    data, rate = sf.read(path, dtype="int16")
    assert rate == SR
    return data


def outside(length, ranges):
    mask = np.ones(length, dtype=bool)
    for a, b in ranges:
        mask[int(round(a * SR)) : int(round(b * SR))] = False
    return mask


# שלושה משפטים (120 פעימות לדקה: רבע = חצי שנייה)
SONG = [note(0), note(1, 62), note(2, 64), note(3, 65), note(8, 60), note(9, 62), note(16, 67)]


def test_only_changed_region_differs_and_level_matches(env):
    render, splice, inferred, _ = env
    base = render(SONG)
    old = read(base)
    del inferred[:]
    edited = [dict(n) for n in SONG]
    edited[1]["pitch"] = 69                       # התו השני: 0.5 עד 1.0 שניות
    result, path = splice(base, edited, [(0.5, 1.0)])
    new = read(path)
    assert len(new) == len(old)
    assert len(inferred) == 1 and result["phrases"] == 1     # רק המשפט של התו
    (a, b), = result["ranges"]
    assert 0.25 < a <= 0.5 and 1.0 <= b < 1.3
    keep = outside(len(old), result["ranges"])
    assert np.array_equal(new[keep], old[keep])
    assert not np.array_equal(new[~keep], old[~keep])
    # הקטע החדש בעוצמה של השיר, וזהה לרינדור מלא (מלבד המעברים)
    full = read(render(edited))
    middle = slice(int(0.55 * SR), int(0.95 * SR))
    assert np.abs(new[middle].astype(int) - full[middle].astype(int)).max() <= 3
    for seam in (a, b):                                        # אין קפיצות בתפרים
        around = new[int((seam - 0.06) * SR) : int((seam + 0.06) * SR)].astype(int)
        assert np.abs(np.diff(around)).max() < 2500


def test_deleted_note_becomes_silence_and_longer_song_grows(env):
    render, splice, _, _ = env
    base = render(SONG)
    old = read(base)
    without = SONG[:-1]                           # מוחקים את המשפט האחרון (8 עד 8.5 שניות)
    result, path = splice(base, without, [(8.0, 8.5)])
    new = read(path)
    assert not new[int(8.05 * SR) : int(8.45 * SR)].any()
    keep = outside(len(old), result["ranges"])
    assert np.array_equal(new[keep], old[keep])

    longer = SONG + [note(24, 60)]                # 12 עד 12.5 שניות, אחרי סוף הקובץ
    result, path = splice(base, longer, [(12.0, 12.5)])
    new = read(path)
    assert len(new) >= int(13.4 * SR)
    assert new[int(12.1 * SR) : int(12.4 * SR)].any()
    assert np.array_equal(new[: len(old)], old)


def test_gain_hint_when_cache_is_empty(env, monkeypatch, tmp_path):
    render, splice, _, _ = env
    base = render(SONG)
    monkeypatch.setattr(engine, "PHRASE_CACHE_DIR", tmp_path / "empty")
    result, _ = splice(base, SONG, [(0.5, 1.0)], gain_hint=2.5)
    assert result["gain"] == 2.5
    monkeypatch.setattr(engine, "PHRASE_CACHE_DIR", tmp_path / "empty2")
    result, _ = splice(base, SONG, [(0.5, 1.0)])
    assert result["gain"] == pytest.approx(3.0, rel=0.05)      # 0.9 / 0.3


def test_splice_samples_validates_and_handles_edges():
    old = np.full(SR, 1000, dtype=np.int16)
    new = np.zeros(SR)
    out, applied = audio_splice.splice_samples(old, new, [(0.0, 0.2), (0.9, 1.0)])
    assert applied[0][0] == 0 and applied[-1][1] == SR
    assert out[0] == 0 and out[-1] == 0 and out[SR // 2] == 1000
    with pytest.raises(ValueError):
        audio_splice.splice_samples(old, new[:-1], [(0, 1)])


def wait(client, job):
    for _ in range(200):
        state = client.get(f"/api/job/{job}").get_json()
        if state["status"] != "running":
            return state
        time.sleep(0.02)
    raise AssertionError("המשימה לא הסתיימה")


def test_route(env, monkeypatch):
    render, _, _, out = env
    base = render(SONG)
    monkeypatch.setattr(server, "OUT_DIR", out)
    monkeypatch.setattr(server, "session_pool", FakePool())
    client = server.app.test_client()
    body = {"base": base.name, "project": {"tempo": 120, "notes": SONG}, "regions": [[0.5, 1.0]], "octaveShift": 0}
    state = wait(client, client.post("/api/transport/splice", json=body).get_json()["job"])
    assert state["status"] == "done", state
    assert (out / state["file"]).is_file() and base.is_file() and state["file"].endswith(".wav")
    # בלי אף הברה: הקטע הופך לשקט
    empty = {**body, "project": {"tempo": 120, "notes": []}, "regions": [[0, 20]]}
    state = wait(client, client.post("/api/transport/splice", json=empty).get_json()["job"])
    assert state["status"] == "done" and not read(out / state["file"]).any()
    for patch in ({"base": "../x.wav"}, {"base": "no.wav"}, {"regions": []}, {"regions": [[2, 1]]}, {"project": None}):
        assert client.post("/api/transport/splice", json={**body, **patch}).status_code == 400
    assert client.post("/api/transport/splice", data="x", content_type="text/plain").status_code == 415


def test_note_expression_and_mute_are_spliced(env):
    render, splice, inferred, _ = env
    base = render(SONG)
    old = read(base)
    edited = [dict(n) for n in SONG]
    edited[4]["muted"] = True                     # 4.0 עד 4.5 שניות
    edited[5]["gain"] = -12.0                     # 4.5 עד 5.0 שניות
    del inferred[:]
    result, path = splice(base, edited, [(4.0, 5.0)])
    assert len(inferred) == 1 and "gain_db" in inferred[0]
    new = read(path)
    assert not new[int(4.1 * SR) : int(4.35 * SR)].any()
    keep = outside(len(old), result["ranges"])
    assert np.array_equal(new[keep], old[keep])
