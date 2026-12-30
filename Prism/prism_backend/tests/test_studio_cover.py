"""Run the local cover pipeline with generated video, fresh SQLite and temporary files."""
import asyncio
from contextlib import closing, nullcontext
import hashlib
import json
import sqlite3
import subprocess
from unittest.mock import AsyncMock

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from fastapi_app.api.v1.files import router as files, services
from fastapi_app.services import studio_cover, gameops, tool_catalog
from utils.subprocesses import hidden_process_kwargs


def test_generated_video_import_select_refresh_and_preserve_custom_cover(tmp_path, monkeypatch):
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "1")
    monkeypatch.setenv("PRISM_GAMEOPS_ENABLED", "1")
    monkeypatch.setattr(gameops, "ROOT", tmp_path)
    monkeypatch.setattr(services, "mysql_enabled", lambda: False)
    job = "7654c5e3-f071-4f99-86ac-9493542a7f57"
    run = tmp_path / "data/runs" / job
    run.mkdir(parents=True)
    video = run / "video.mp4"
    ffmpeg = studio_cover.ROOT / "node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe"
    for params in (
        ["-f", "lavfi", "-i", "testsrc2=size=360x640:rate=12", "-t", "3", "-c:v", "libx264", str(video)],
        ["-ss", "1.4", "-i", str(video), "-frames:v", "1", str(run / "poster.jpg")],
    ):
        subprocess.run([str(ffmpeg), "-nostdin", "-v", "error", *params], check=True,
                       timeout=15, capture_output=True, **hidden_process_kwargs())
    (run / "result.json").write_text(json.dumps({
        "id": job, "state": "done", "mode": "local", "config": {"title": "海岛挑战"},
        "media": {"sha256": hashlib.sha256(video.read_bytes()).hexdigest(), "bytes": video.stat().st_size},
    }), encoding="utf-8")

    service = services.FileService.__new__(services.FileService)
    service.video_dir = tmp_path / "video"
    service.covers_dir = service.video_dir / "covers"
    service.covers_dir.mkdir(parents=True)
    service._probe_video_metadata = lambda _: {"duration": 3}
    service.ensure_first_frame = AsyncMock()
    monkeypatch.setattr(services, "FileService", lambda: service)
    app = FastAPI()
    app.include_router(files.router)
    app.dependency_overrides[files.get_file_service] = lambda: service
    database = tmp_path / "library.sqlite"
    path = "/files/1/covers/local"
    with closing(sqlite3.connect(database, check_same_thread=False)) as db, TestClient(app) as client:
        db.row_factory = sqlite3.Row
        app.dependency_overrides[files.get_db] = lambda: db
        monkeypatch.setattr(files.main_db_pool, "get_connection", lambda: nullcontext(db))
        inserted = asyncio.run(gameops._save_media(job, service, db))
        assert not inserted["duplicate"] and inserted["fileId"] == 1
        poster = client.get("/files/1").json()["cover_image"]
        assert (service.video_dir / poster).is_file()
        settings = {"title": "海岛挑战", "layout": "top", "aspect": "3:4"}
        candidates = client.post(path, json=settings).json()["frames"]
        assert len({frame["url"] for frame in candidates}) == 4
        assert client.get("/files/1").json()["cover_image"] == poster
        assert client.post(path, json={"frame": 4}).status_code == 422
        assert client.post(path, json={"platform": "../", "frame": 0}).status_code == 400
        selected = client.post(path, json={**settings, "frame": 2}).json()
        primary = selected["cover_image"]
        assert primary != poster
        with Image.open(service.video_dir / primary) as result:
            assert result.size == (900, 1200)
        assert client.post(path, json={**settings, "frame": 2}).json() == selected
        assert tool_catalog.get("studio_video_cover")
        tool = asyncio.run(tool_catalog.invoke("studio_video_cover", file_id=1, frame=0, aspect="4:3"))
        with Image.open(service.video_dir / tool["cover_image"]) as result:
            assert result.size == (1200, 900)
        assert asyncio.run(gameops._save_media(job, service, db))["duplicate"]

    with closing(sqlite3.connect(database, check_same_thread=False)) as reopened, TestClient(app) as client:
        reopened.row_factory = sqlite3.Row
        app.dependency_overrides[files.get_db] = lambda: reopened
        assert client.get("/files/1").json()["cover_image"] == primary
        items = client.get("/files/1/covers").json()["data"]["items"]
        assert len(items) == 3 and {item["source"] for item in items} == {"gameops", "frame"}
