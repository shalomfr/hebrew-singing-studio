# -*- coding: utf-8 -*-
"""נתיב עדכון קטע בשירה: POST /api/transport/splice (ראו audio_splice.py)."""
from __future__ import annotations

from pathlib import Path

from flask import Blueprint, jsonify

import audio_splice
import server

bp = Blueprint("transport", __name__)


def _regions(value) -> list[tuple[float, float]]:
    if not isinstance(value, list) or not value or len(value) > server.MAX_NOTES * 2:
        raise server.ApiError("חסרים קטעים לעדכון")
    regions = []
    for item in value:
        if not isinstance(item, list) or len(item) != 2:
            raise server.ApiError("קטע לעדכון אינו תקין")
        a, b = server.number(item[0], "regions"), server.number(item[1], "regions")
        a = max(0.0, a)
        if b < a or b > server.MAX_SONG_SEC + 10:
            raise server.ApiError("קטע לעדכון מחוץ לטווח")
        regions.append((a, b))
    return regions


def _project(value) -> dict:
    """כמו validate_project, אבל מותר גם שיר שלא נשארה בו אף הברה (הקטע הופך לשקט)."""
    if not isinstance(value, dict) or not isinstance(value.get("notes"), list):
        raise server.ApiError("חסרים תווים בפרויקט")
    sung = any(
        isinstance(n, dict) and isinstance(n.get("lyric"), str) and n["lyric"].strip() not in ("", "-")
        for n in value["notes"]
    )
    if sung:
        return server.validate_project(value)
    return {"tempo": 100.0, "notes": []}


@bp.post("/api/transport/splice")
def api_splice():
    """מרנדר מחדש רק את הקטעים שהשתנו בקובץ שירה קיים ומחזיר משימה."""
    payload = server.json_body()
    name = payload.get("base")
    if not isinstance(name, str) or not name:
        raise server.ApiError("חסר קובץ הבסיס")
    if Path(name).name != name or not name.lower().endswith(".wav"):
        raise server.ApiError("שם קובץ לא חוקי")
    out_dir = server.OUT_DIR
    if not (out_dir / name).is_file():
        raise server.ApiError("קובץ הבסיס לא נמצא")
    project = _project(payload.get("project"))
    regions = _regions(payload.get("regions"))
    cfg = server.parse_render_config(payload, project["notes"])
    hint = payload.get("gain")
    hint = None if hint is None else server.number(hint, "gain")
    pool = server.session_pool

    def task(report):
        if server.render_lock.locked():
            report("ממתין לסיום רינדור קודם…", 0.0)
        with server.render_lock:
            return audio_splice.splice_render(out_dir / name, project, regions, pool, out_dir, cfg, report, hint)

    return jsonify(job=server.launch_job(task))
