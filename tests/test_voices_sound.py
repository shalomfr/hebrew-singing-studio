# -*- coding: utf-8 -*-
"""בדיקות לקולות, הרמוניה, אקורדים, ליווי מדגימות, מיקס ונתיבי /api/voices."""
from __future__ import annotations

import io
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import audio_mix  # noqa: E402
import diffsinger_engine as engine  # noqa: E402
import server  # noqa: E402

SR = audio_mix.SR
FONT = audio_mix.find_soundfont()
needs_font = pytest.mark.skipif(FONT is None, reason="אין קובץ sf2 במחשב")


def melody(pitches, length=1.0):
    return [{"start": i * length, "len": length, "pitch": p} for i, p in enumerate(pitches)]


def tone(freq, seconds=2.0, amp=0.3):
    return amp * np.sin(2 * np.pi * freq * np.arange(int(seconds * SR)) / SR)


def strongest(wave):
    spectrum = np.abs(np.fft.rfft(wave * np.hanning(len(wave))))
    return np.fft.rfftfreq(len(wave), 1 / SR)[spectrum.argmax()]


# ---------- תאוריה ----------
def test_detect_key_major_minor_freygish():
    assert audio_mix.detect_key(melody([60, 62, 64, 65, 67, 69, 71, 72])) == {"tonic": 0, "mode": "major"}
    assert audio_mix.detect_key(melody([57, 59, 60, 62, 64, 65, 64, 57])) == {"tonic": 9, "mode": "minor"}
    assert audio_mix.detect_key(melody([62, 63, 66, 67, 69, 70, 72, 66, 63, 62])) == {"tonic": 2, "mode": "freygish"}


def test_harmony_follows_scale():
    key = {"tonic": 0, "mode": "major"}
    assert [audio_mix.harmony_pitch(p, "third_up", key) for p in (60, 62, 64, 71)] == [64, 65, 67, 74]
    assert audio_mix.harmony_pitch(60, "third_down", key) == 57
    assert audio_mix.harmony_pitch(64, "sixth_down", key) == 55
    assert audio_mix.harmony_pitch(64, "octave_down", key) == 52
    assert audio_mix.harmony_pitch(61, "third_up", key) == 65      # תו זר שומר מרחק כרומטי
    assert audio_mix.harmony_pitch(127, "octave_up", key) == 127


def test_chords_for_simple_progression():
    notes = melody([60, 64, 67, 64, 65, 69, 72, 69, 67, 71, 74, 71, 72, 67, 64, 60])
    segments = [{"beat": b * 4, "len": 4} for b in range(4)]
    got = audio_mix.detect_chords(notes, segments, {"tonic": 0, "mode": "major"})
    assert [(c["root"], c["quality"]) for c in got] == [(0, "maj"), (5, "maj"), (7, "maj"), (0, "maj")]


def test_chords_empty_segment_still_gets_chord():
    got = audio_mix.detect_chords(melody([60]), [{"beat": 0, "len": 4}, {"beat": 4, "len": 4}])
    assert len(got) == 2


# ---------- עיבוד ----------
def test_loudness_target_and_ceiling():
    stems = [{"audio": tone(440, 3.0, 0.05), "vocal": True}]
    out = audio_mix.mix(stems, 3.0, target_lufs=-14.0)
    assert abs(audio_mix.loudness(out) - -14.0) < 0.5
    assert np.abs(out).max() <= 10 ** (-1 / 20) + 1e-9
    loud = audio_mix.mix(stems, 3.0, target_lufs=-6.0, compression=0.8)
    assert np.abs(loud).max() <= 10 ** (-1 / 20) + 1e-9


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="אין ffmpeg")
def test_loudness_agrees_with_ffmpeg(tmp_path):
    rng = np.random.default_rng(1)
    stereo = np.stack([tone(220, 5) + 0.05 * rng.standard_normal(5 * SR), tone(330, 5)], axis=1)
    audio_mix.write_wav(tmp_path / "a.wav", stereo)
    run = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(tmp_path / "a.wav"), "-af", "ebur128", "-f", "null", "-"],
                         capture_output=True, text=True, encoding="utf-8", errors="replace")
    reference = float(re.findall(r"I:\s+(-?[\d.]+) LUFS", run.stderr)[-1])
    assert abs(audio_mix.loudness(stereo) - reference) < 0.3


def test_pan_volume_delay():
    out = audio_mix.mix([{"audio": tone(440, 1.0), "pan": -1.0, "delay": 0.5}], 1.5, target_lufs=None)
    assert np.abs(out[:, 1]).max() < 1e-6
    assert np.abs(out[: int(0.49 * SR)]).max() == 0
    assert np.abs(out[int(0.6 * SR):int(1.0 * SR), 0]).max() > 0.2
    quiet = audio_mix.mix([{"audio": tone(440, 1.0), "volume": 0.25}], 1.0, target_lufs=None)
    assert abs(np.abs(quiet).max() - 0.075) < 0.005


def test_reverb_adds_tail_and_eq_changes_band():
    stems = [{"audio": tone(440, 0.5), "vocal": True}]
    dry = audio_mix.mix(stems, 0.5, target_lufs=None)
    wet = audio_mix.mix(stems, 0.5, reverb_amount=0.6, target_lufs=None)
    window = slice(int(0.7 * SR), int(1.2 * SR))
    assert np.abs(wet[window]).max() > 0.005
    assert len(wet) > len(dry)
    high = tone(9000, 1.0)
    assert np.std(audio_mix.equalize(high, high=-9.0)) < 0.5 * np.std(high)
    assert abs(np.std(audio_mix.equalize(tone(100, 1.0), high=-9.0)) - np.std(tone(100, 1.0))) < 0.005


def test_compressor_narrows_dynamics():
    wave = np.concatenate([tone(440, 1.0, 0.8), tone(440, 1.0, 0.08)])
    out = audio_mix.compress(wave, 1.0)
    ratio = lambda x: np.std(x[int(0.3 * SR):int(0.9 * SR)]) / np.std(x[int(1.5 * SR):])
    assert ratio(out) < 0.6 * ratio(wave)


# ---------- ליווי ----------
def test_accompaniment_events_patterns():
    chords = [{"start": 0.0, "len": 2.0, "beats": 4, "root": 0, "quality": "maj"}]
    for kind, patterns in audio_mix.PATTERNS.items():
        for pattern in patterns:
            events = audio_mix.accompaniment_events(chords, kind, pattern)
            assert events and all(0 <= t < 2.0 and 0 <= n <= 127 and length > 0 for t, n, length, _ in events)
            if pattern != "drone":
                assert {n % 12 for _, n, _, _ in events} <= {0, 4, 7}


@needs_font
@pytest.mark.parametrize("instrument", sorted(audio_mix.INSTRUMENTS))
def test_real_samples_play_correct_pitch(instrument):
    zones = audio_mix.load_zones(FONT, audio_mix.INSTRUMENTS[instrument][1])
    for midi in (48, 57, 69):
        wave = audio_mix.sample_note(zones, midi, 1.0, 90)[: SR]
        expected = 440 * 2 ** ((midi - 69) / 12)
        spectrum = np.abs(np.fft.rfft(wave * np.hanning(len(wave)), 8 * SR))
        freqs = np.fft.rfftfreq(8 * SR, 1 / SR)
        # אחת מהרמוניות הנמוכות של הצליל הדרוש היא החזקה ביותר
        peak = freqs[spectrum.argmax()]
        harmonic = max(1, round(peak / expected))
        assert abs(1200 * np.log2(peak / (harmonic * expected))) < 35, (instrument, midi, peak)


@needs_font
def test_render_accompaniment_length_and_level():
    chords = [{"start": 0.0, "len": 1.0, "beats": 2, "root": 2, "quality": "min"}]
    wave = audio_mix.render_accompaniment(chords, "harmonium", "sustain", 1.5)
    assert abs(len(wave) / SR - 1.5) < 0.01
    assert 0.75 < np.abs(wave).max() <= 0.8 + 1e-9


def test_status_without_soundfont(monkeypatch):
    monkeypatch.setattr(audio_mix, "soundfont_candidates", lambda: [])
    state = audio_mix.soundfont_status()
    assert state["soundfont"] is None and state["instruments"] == [] and state["reason"]


# ---------- נתיבים ----------
@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "OUT_DIR", tmp_path / "out")
    calls = []

    def fake_render(project, pool, out_dir, cfg, report):
        calls.append((project, cfg))
        out_dir.mkdir(parents=True, exist_ok=True)
        name = f"guide-{len(calls)}.wav"
        seconds = max(n["start"] + n["len"] for n in project["notes"]) * 60 / project["tempo"]
        sf.write(out_dir / name, tone(200 * len(calls), seconds + 1.0).astype(np.float32), SR)
        return engine.RenderResult(name, 0, [], ["אזהרה"])

    monkeypatch.setattr(server.engine, "render_song_diffsinger", fake_render)
    server.app.config["TESTING"] = True
    client = server.app.test_client()
    client.calls = calls
    return client


def finish(client, response):
    assert response.status_code == 200, response.get_json()
    job = response.get_json()["job"]
    for _ in range(600):
        info = client.get(f"/api/job/{job}").get_json()
        if info["status"] != "running":
            return info
        time.sleep(0.05)
    raise AssertionError("המשימה לא הסתיימה")


def track(pitch, **extra):
    notes = [{"start": 0, "len": 2, "pitch": pitch, "lyric": "לָ"}]
    return {"project": {"tempo": 120, "notes": notes}, **extra}


def test_harmony_and_chords_routes(client):
    notes = melody([60, 62, 64, 65, 67, 64, 62, 60])
    res = client.post("/api/voices/harmony", json={"notes": notes, "interval": "third_up"}).get_json()
    assert res["key"] == {"tonic": 0, "mode": "major"} and res["pitches"][:3] == [64, 65, 67]
    manual = client.post("/api/voices/harmony", json={"notes": notes, "key": {"tonic": 0, "mode": "minor"}}).get_json()
    assert manual["pitches"][0] == 63
    chords = client.post("/api/voices/chords", json={"notes": notes, "segments": [{"beat": 0, "len": 4}]}).get_json()
    assert chords["chords"][0]["root"] == 0
    assert client.post("/api/voices/harmony", json={"notes": []}).status_code == 400
    assert client.post("/api/voices/harmony", json={"notes": notes, "key": {"tonic": 20, "mode": "major"}}).status_code == 400
    assert client.post("/api/voices/chords", json={"notes": notes, "segments": [{"beat": 0, "len": 0}]}).status_code == 400


def test_mix_two_voices_shares_octave_and_uses_speakers(client):
    lead = track(72)
    second = track(55, speaker="tiger_fresh", pan=0.5, volume=0.6, delayMs=20)
    body = {"tracks": [lead, second], "leadNotes": lead["project"]["notes"], "duration": 1.0,
            "render": {"speaker": "tiger_vinyl", "octaveShift": "auto"}, "master": {"reverb": 0.25}}
    info = finish(client, client.post("/api/voices/mix", json=body))
    assert info["status"] == "done", info
    assert info["warnings"] == ["אזהרה"] and info["file"].endswith(".wav")
    assert [c.speaker for _, c in client.calls] == ["tiger_vinyl", "tiger_fresh"]
    assert [c.octave_shift for _, c in client.calls] == [-12, -12]
    data, rate = sf.read(server.OUT_DIR / info["file"])
    assert rate == SR and data.shape[1] == 2 and len(data) / SR > 1.5
    assert sorted(p.name for p in server.OUT_DIR.iterdir()) == [info["file"]]      # קובצי הביניים לא נשמרים


@pytest.mark.skipif(not audio_mix.mp3_available(), reason="אין מקודד MP3")
def test_mix_mp3_and_backing(client):
    buffer = io.BytesIO()
    sf.write(buffer, tone(500, 3.0).astype(np.float32), SR, format="WAV")
    buffer.seek(0)
    up = client.post("/api/voices/upload", data={"audio": (buffer, "ליווי שלי.wav")}, content_type="multipart/form-data")
    assert up.status_code == 200, up.get_json()
    name = up.get_json()["file"]
    body = {"tracks": [track(60)], "duration": 1.0, "format": "mp3", "backing": {"file": name, "offset": -0.5, "volume": 1}}
    info = finish(client, client.post("/api/voices/mix", json=body))
    assert info["status"] == "done", info
    assert info["file"].endswith(".mp3") and (server.OUT_DIR / info["file"]).stat().st_size > 1000
    assert (server.OUT_DIR / info["wav"]).is_file()


@needs_font
def test_mix_accompaniment_only(client):
    chords = [{"start": 0, "len": 1, "beats": 2, "root": 0, "quality": "maj"}]
    body = {"tracks": [], "duration": 1.0, "accompaniment": {"instrument": "guitar", "pattern": "arpeggio", "chords": chords}}
    info = finish(client, client.post("/api/voices/mix", json=body))
    assert info["status"] == "done", info
    data, _ = sf.read(server.OUT_DIR / info["file"])
    assert np.abs(data).max() > 0.1 and not client.calls


@pytest.mark.parametrize("body", [
    {},
    {"tracks": "x"},
    {"tracks": [{"project": {"notes": []}}]},
    {"tracks": [track(60, speaker="nobody")]},
    {"tracks": [track(60)], "backing": {"file": "../server.py"}},
    {"tracks": [track(60)], "backing": {"file": "backing-missing.wav"}},
    {"tracks": [track(60)], "format": "exe"},
    {"tracks": [track(60)], "master": {"loudness": "loud"}},
    {"tracks": [track(60)], "accompaniment": {"instrument": "kazoo"}},
    {"tracks": [track(60)] * 13},
])
def test_mix_rejects_bad_input(client, body):
    assert client.post("/api/voices/mix", json=body).status_code == 400


def test_upload_and_security(client):
    bad = client.post("/api/voices/upload", data={"audio": (io.BytesIO(b"x"), "a.txt")}, content_type="multipart/form-data")
    assert bad.status_code == 400
    assert client.post("/api/voices/upload", json={}).status_code == 415
    assert client.post("/api/voices/mix", data="x", content_type="text/plain").status_code == 415
    assert client.post("/api/voices/mix", json={}, headers={"Origin": "http://evil.example"}).status_code == 403
    assert "mp3" in client.get("/api/voices/status").get_json()


# ---------- נשימות: מה שהדפדפן שולח אכן יוצר או מבטל AP במנוע ----------
def test_gap_length_controls_breath_phoneme():
    def phones(gap_sec):
        runs = [[{"start": 0.0, "len": 1.0, "pitch": 60, "lyric": "לָ"}],
                [{"start": 1.0 + gap_sec, "len": 1.0, "pitch": 60, "lyric": "לָ"}]]
        valid = {"l", "a", "aa", "ah", "SP", "AP"}
        return engine.build_phrase_tensors(runs, 1.0, 0, engine.RenderConfig(), valid)[0]["ph_list"]

    assert "AP" in phones(0.3) and "AP" in phones(0.45)
    assert "AP" not in phones(0.2) and "AP" not in phones(0.0)
