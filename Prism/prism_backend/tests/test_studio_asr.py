"""Local ASR isolation, API and tool dispatch. No actual library, model or network."""
import asyncio
from contextlib import nullcontext
import sqlite3
from types import SimpleNamespace
from unittest.mock import Mock
import wave

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from fastapi_app.api.v1.files import router as files, services
from fastapi_app.services import studio_asr as asr, tool_catalog


@pytest.fixture
def studio(tmp_path, monkeypatch):
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "1")
    monkeypatch.setattr(asr, "ROOT", tmp_path)
    monkeypatch.setattr(asr, "CACHE", tmp_path)
    monkeypatch.setattr(asr, "FFMPEG", tmp_path / "ffmpeg.exe")
    monkeypatch.setattr(asr, "MODEL", tmp_path)
    for name in ("ffmpeg.exe", "python.exe", "model.safetensors.index.json"):
        (tmp_path / name).touch()
    (tmp_path / "lib/qwen_asr/core/transformers_backend").mkdir(parents=True)
    (tmp_path / "python.txt").write_text(str(tmp_path / "python.exe"), encoding="utf-8")
    directory = tmp_path / "video"
    directory.mkdir()
    (directory / "movie.mp4").touch()
    monkeypatch.setattr(services, "FileService", lambda: SimpleNamespace(video_dir=directory))
    db = sqlite3.connect(":memory:", check_same_thread=False)
    db.execute("CREATE TABLE file_records(id INTEGER PRIMARY KEY, file_path, description)")
    db.execute("INSERT INTO file_records VALUES (1, 'movie.mp4', 'original')")
    db.execute("INSERT INTO file_records VALUES (2, '../python.exe', 'untrusted')")
    monkeypatch.setattr(files.main_db_pool, "get_connection", lambda: nullcontext(db))
    app = FastAPI()
    app.include_router(files.router)
    app.dependency_overrides[files.get_db] = lambda: db
    with TestClient(app) as client:
        yield client, db
    db.close()


def test_offline_language_api_tool_and_library_boundary(studio, monkeypatch):
    client, db = studio
    infer = Mock(return_value={"transcript": "本地测试", "duration": 1.5, "language": "zh"})
    monkeypatch.setattr(asr, "_recognize", infer)
    route = "/files/transcribe-audio"
    assert client.post(route, json={"file_id": 2}).status_code == 404
    assert client.post(route, json={"file_id": 1, "language": "invalid"}).status_code == 400
    infer.assert_not_called()
    response = client.post(route, json={"file_id": 1, "language": "auto"})
    assert response.status_code == 200 and response.json()["transcript"] == "本地测试"
    tool = "studio_transcribe_video"
    assert set(tool_catalog.get(tool).parameters["properties"]["language"]["enum"]) == set(asr.LANGUAGES)
    assert asyncio.run(tool_catalog.invoke(tool, file_id=1))["data"] == response.json()
    assert db.execute("SELECT description FROM file_records WHERE id=1").fetchone()[0] == "original"
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "0")
    assert "error" in asyncio.run(tool_catalog.invoke(tool, file_id=1))
    assert infer.call_count == 2


def test_timeout_releases_worker_and_deletes_audio(studio, monkeypatch):
    client, _ = studio
    monkeypatch.setenv("FAKE_SECRET", "private")

    def run(command, **options):
        assert "FAKE_SECRET" not in options["env"]
        assert options["env"]["HF_HUB_OFFLINE"] == "1"
        assert 0 < options["timeout"] < 120
        if command[0] == str(asr.FFMPEG):
            with wave.open(command[-1], "wb") as pcm:
                pcm.setparams((1, 2, 16000, 16, "NONE", ""))
                pcm.writeframes(bytes(32))
            return SimpleNamespace(returncode=0)
        raise asr.subprocess.TimeoutExpired("private", 1)

    monkeypatch.setattr(asr.subprocess, "run", run)
    response = client.post("/files/transcribe-audio", json={"file_id": 1})
    assert response.status_code == 504 and "private" not in response.text
    assert not (asr.CACHE / "running.lock").exists() and not list((asr.CACHE / "tmp").iterdir())
