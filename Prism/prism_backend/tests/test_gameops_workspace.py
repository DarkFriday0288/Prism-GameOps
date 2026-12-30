"""Offline tests for workspace storage, with no platform or Redis connection."""
from contextlib import closing
from pathlib import Path
import sqlite3

from fastapi_app.core.config import settings
from fastapi_app.db.schema import ensure_main_db_schema
from fastapi_app.services.matrix_scheduler import MatrixScheduler, matrix_data_dir
from myUtils import preset_manager as presets


def test_presets_round_trip_across_workspaces(tmp_path, monkeypatch):
    monkeypatch.setattr(presets, "get_redis", lambda: None)
    monkeypatch.setattr(presets, "mysql_enabled", lambda: False)

    def manager(name):
        db = tmp_path / f"{name}.db"
        monkeypatch.setattr(settings, "DATABASE_PATH", str(db))
        monkeypatch.setattr(settings, "WORKSPACE_ID", name)
        with closing(sqlite3.connect(db)) as conn:
            ensure_main_db_schema(conn)
        obj = presets.PresetManager()
        assert Path(obj.db_path) == db
        return obj

    a = manager("ws-11")
    created = a.create_preset({
        "name": "航海分发", "default_tags": ["策略", "航海"],
        "platforms": ["douyin"], "accounts": ["local-a"], "materialIds": ["demo"],
    })
    assert created["success"]
    key = created["id"]
    assert a.update_preset(key, {"name": "周末", "timePoint": "10:30"})["success"]
    assert a.increment_usage(key)["success"]
    b = manager("ws-12")
    assert b.cache_key != a.cache_key
    assert b.get_all_presets() == []
    (row,) = a.get_all_presets()
    assert (row["name"], row["time_point"], row["usage_count"]) == ("周末", "10:30", 1)
    assert row["accounts"] == ["local-a"] and row["default_tags"] == "策略,航海"
    assert a.delete_preset(key)["success"]
    assert a.get_all_presets() == []


def test_native_matrix_rotation_and_restart(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "WORKSPACE_ID", "ws-11")
    monkeypatch.setattr(settings, "DATA_DIR", str(tmp_path / "one"))
    first = MatrixScheduler()
    tasks = first.generate_tasks(
        ["douyin", "kuaishou"], {"douyin": ["a", "b"], "kuaishou": ["c"]},
        ["one", "two", "three"], material_configs={"two": {"title": "第二条"}},
    )
    assert [t.account_id for t in tasks] == ["a", "b", "a", "c", "c", "c"]
    assert tasks[1].title == tasks[4].title == "第二条"
    assert first.tasks_file == tmp_path / "one" / "matrix_tasks.json"
    restored = MatrixScheduler()
    assert list(restored.task_index) == [t.task_id for t in tasks]
    assert len(restored.pending_queue) == len(tasks)
    monkeypatch.setattr(settings, "WORKSPACE_ID", "ws-12")
    monkeypatch.setattr(settings, "DATA_DIR", str(tmp_path / "two"))
    other = MatrixScheduler()
    assert not other.task_index and other.tasks_file != first.tasks_file
    monkeypatch.setattr(settings, "WORKSPACE_ID", "default")
    assert matrix_data_dir() == Path("data")
