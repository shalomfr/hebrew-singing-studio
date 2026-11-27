# -*- coding: utf-8 -*-
"""בדיקות לרישום קובצי routes_*.py ולכך שבדיקות האבטחה חלות גם עליהם."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest
from flask import Flask

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import server  # noqa: E402

ROUTES = '''
from flask import Blueprint, jsonify
import server

bp = Blueprint("{name}", __name__)
UPLOAD_PATHS = {{"/api/{name}/upload"}}


@bp.route("/api/{name}", methods=["GET", "POST", "DELETE"])
def handler():
    return jsonify(ok=True)


@bp.post("/api/{name}/upload")
def upload():
    return jsonify(ok=True)


@bp.get("/api/{name}/fail")
def fail():
    raise server.ApiError("נכשל", 409)
'''


@pytest.fixture
def client(tmp_path, monkeypatch):
    (tmp_path / "routes_demo_x.py").write_text(ROUTES.format(name="demo_x"), encoding="utf-8")
    (tmp_path / "routes_broken_x.py").write_text("raise RuntimeError('boom')", encoding="utf-8")
    monkeypatch.setattr(server, "UPLOAD_PATHS", set(server.UPLOAD_PATHS))
    app = Flask("ext-test", static_folder=None)
    app.before_request(server.guard_request)
    app.register_error_handler(server.ApiError, server.handle_api_error)
    assert server.register_extensions(tmp_path, app) == ["routes_demo_x"]
    yield app.test_client()
    sys.modules.pop("routes_demo_x", None)


def test_extension_routes_are_guarded(client):
    assert client.get("/api/demo_x").get_json() == {"ok": True}
    assert client.post("/api/demo_x", json={}).status_code == 200
    assert client.post("/api/demo_x", data="x", content_type="text/plain").status_code == 415
    assert client.delete("/api/demo_x").status_code == 415
    assert client.post("/api/demo_x", json={}, headers={"Origin": "http://evil.example"}).status_code == 403
    assert client.delete("/api/demo_x", json={}, headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert client.get("/api/demo_x", headers={"Host": "evil.example"}).status_code == 403
    assert client.get("/api/demo_x/fail").get_json() == {"error": "נכשל"}


def test_extension_upload_paths(client):
    assert client.post("/api/demo_x/upload", json={}).status_code == 415
    resp = client.post("/api/demo_x/upload", data={"a": "b"}, content_type="multipart/form-data")
    assert resp.status_code == 200
