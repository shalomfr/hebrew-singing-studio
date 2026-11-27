# -*- coding: utf-8 -*-
"""בדיקות לצד השרת של הקלט: קובץ הממשק מוגש, ותמלול שירה מחזיר תווים ביחידות שהממשק מצפה להן."""
from __future__ import annotations

import io
import math
import struct
import sys
import time
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import server  # noqa: E402

BASE = "http://127.0.0.1:8765"


def tones(spec, rate=22050) -> bytes:
    """WAV מונו מרשימת (תדר או 0 לשקט, שניות)."""
    samples = []
    for hz, seconds in spec:
        count = int(rate * seconds)
        fade = int(rate * 0.01)
        for i in range(count):
            env = min(1.0, i / fade, (count - i) / fade)
            samples.append(int(12000 * env * math.sin(2 * math.pi * hz * i / rate)) if hz else 0)
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(struct.pack(f"<{len(samples)}h", *samples))
    return out.getvalue()


def test_input_script_is_served():
    response = server.app.test_client().get("/static/js/input.js", base_url=BASE)
    assert response.status_code == 200
    assert "S.input" in response.get_data(as_text=True)


def test_transcribe_returns_notes_in_beats():
    client = server.app.test_client()
    audio = tones([(0, 0.3), (220.0, 0.6), (0, 0.2), (293.66, 0.6), (0, 0.3)])
    started = client.post(
        "/api/transcribe",
        base_url=BASE,
        data={"audio": (io.BytesIO(audio), "melody.wav"), "tempo": "120"},
        content_type="multipart/form-data",
    ).get_json()
    deadline = time.time() + 90
    while True:
        job = client.get(f"/api/job/{started['job']}", base_url=BASE).get_json()
        if job["status"] != "running" or time.time() > deadline:
            break
        time.sleep(0.2)
    assert job["status"] == "done", job
    notes = job["notes"]
    assert [n["pitch"] for n in notes] == [57, 62]
    assert all(n["len"] > 0 and n["start"] >= 0 for n in notes)
    # 0.6 שניות בקצב 120 הן בערך 1.2 רבעים
    assert all(0.8 <= n["len"] <= 1.6 for n in notes), notes
