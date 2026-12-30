"""Workspace draft API tests. No user data, task queue, platform or browser."""
import asyncio
from contextlib import closing
from pathlib import Path
import sqlite3
import sys

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi_app.api.v1.campaigns.plans_alias import router as plans
from fastapi_app.api.v1.campaigns.task_packages import router as packages
from fastapi_app.core.config import settings
from fastapi_app.db.schema import ensure_main_db_schema
from fastapi_app.services import tool_catalog

PLANS = "/api/v1/plans"
PACKAGES = "/api/v1/task-packages"


def example():
    return {"name": "演示片", "platforms": ["douyin", "channels"], "goal_type": "matrix_publish",
            "packages": [{"name": platform, "platform": platform, "account_ids": [f"demo-{platform}"],
                          "material_ids": ["11", "22"], "time_strategy": {"time_points": ["12:00"]}}
                         for platform in ("douyin", "channels")]}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "1")
    monkeypatch.setattr(settings, "DATABASE_PATH", str(tmp_path / "workspace" / "db" / "database.db"))
    app = FastAPI()
    app.include_router(plans, prefix="/api/v1")
    app.include_router(packages, prefix="/api/v1")
    with TestClient(app) as session:
        yield session


def test_workspace_atomic_save_and_reopen(client, tmp_path, monkeypatch):
    original = settings.DATABASE_PATH
    Path(original).parent.mkdir(parents=True)
    with closing(sqlite3.connect(original)) as db:
        ensure_main_db_schema(db)
    result = client.post(PLANS, json=example()).json()["result"]
    assert result == {"success": True, "plan_id": 1, "package_ids": [1, 2]}
    summary = client.get(PLANS).json()["result"]["items"][0]
    assert summary["package_count"] == 2 and summary["status"] == "draft"
    stored = client.get(PLANS + "/1").json()["result"]["plan"]["packages"]
    assert stored == client.get(PLANS + "/1/packages").json()["result"]["packages"]
    assert stored == client.get(PACKAGES + "?plan_id=1").json()["result"]["items"]
    assert stored[1]["account_ids_scope"] == ["demo-channels"]
    assert stored[0]["material_ids_scope"] == ["11", "22"]
    assert stored[0]["time_strategy"] == {"time_points": ["12:00"]}
    assert client.post(PLANS + "/1/publish").status_code == 409
    assert client.post(PACKAGES + "/1/generate-tasks").status_code == 409
    with closing(sqlite3.connect(original)) as db:
        assert db.execute("SELECT COUNT(*) FROM publish_tasks").fetchone() == (0,)
    monkeypatch.setattr(settings, "DATABASE_PATH", str(tmp_path / "other.db"))
    assert client.get(PLANS).json()["result"]["items"] == []
    monkeypatch.setattr(settings, "DATABASE_PATH", original)
    assert client.get(PLANS).json()["result"]["items"] == [summary]


@pytest.mark.parametrize("failure", ["ABORT, 'simulated-sensitive-value'", "IGNORE"])
def test_partial_write_rollback(client, failure):
    assert client.get(PLANS).is_success
    with closing(sqlite3.connect(settings.DATABASE_PATH)) as db:
        db.execute(f"""CREATE TRIGGER fail_second BEFORE INSERT ON task_packages WHEN NEW.platform='channels'
                       BEGIN SELECT RAISE({failure}); END""")
    response = client.post(PLANS, json=example())
    assert response.status_code == 409 and "simulated-sensitive-value" not in response.text
    assert client.get(PLANS).json()["result"]["items"] == []
    assert client.get(PACKAGES).json()["result"]["items"] == []


def test_draft_crud_and_missing_rows(client):
    assert client.post(PLANS, json={"name": "测试", "platform": "douyin"}).json()["result"]["plan_id"] == 1
    assert client.put(PLANS + "/1", json={"name": "重新命名"}).is_success
    assert client.get(PLANS + "/1").json()["result"]["plan"]["name"] == "重新命名"
    assert client.put(PLANS + "/1", json={"status": "running"}).status_code == 422
    assert client.post(PACKAGES, json=dict(example()["packages"][1], plan_id=1)).status_code == 422
    package = dict(example()["packages"][0], plan_id=1)
    assert client.post(PACKAGES, json=package).json()["result"]["package_id"] == 1
    assert client.put(PACKAGES + "/1", json={"material_ids": ["99"]}).is_success
    assert client.get(PACKAGES + "/1").json()["result"]["package"]["material_ids_scope"] == ["99"]
    assert client.delete(PACKAGES + "/1").is_success
    assert client.post(PACKAGES, json=package).is_success
    assert client.delete(PLANS + "/1").is_success
    assert client.get(PACKAGES).json()["result"]["items"] == []
    assert client.post(PACKAGES, json=package).status_code == 404
    for endpoint in [PLANS, PACKAGES]:
        assert client.get(endpoint + "/0").status_code == 422
        assert client.get(endpoint + "/1").status_code == 404
        assert client.put(endpoint + "/1", json={"name": "不存在"}).status_code == 404
        assert client.delete(endpoint + "/1").status_code == 404


@pytest.mark.parametrize("value", [[], [""], ["  "], ["0"], ["null"], ["7", "7"]])
def test_missing_ids_and_package(client, value):
    body = example()
    body["packages"][1]["account_ids"] = value
    assert client.post(PLANS, json=body).status_code == 422
    body["packages"].pop()
    assert client.post(PLANS, json=body).status_code == 422
    assert client.get(PLANS).json()["result"]["items"] == []


def test_not_readable_is_not_empty(client, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "DATABASE_PATH", str(tmp_path))
    for response in [client.get(PLANS), client.get(PACKAGES), client.post(PLANS, json=example())]:
        assert response.status_code == 503
        assert str(tmp_path) not in response.text


def test_draft_tools(client):
    assert {"save_matrix_draft", "list_matrix_drafts"} <= {tool.name for tool in tool_catalog.all_tools()}
    saved = asyncio.run(tool_catalog.invoke("save_matrix_draft", **example()))
    assert saved["package_ids"] == [1, 2]
    assert "error" in asyncio.run(tool_catalog.invoke("save_matrix_draft", packages=[]))
    assert asyncio.run(tool_catalog.invoke("list_matrix_drafts"))["items"][0]["plan_id"] == 1
    plan = asyncio.run(tool_catalog.invoke("list_matrix_drafts", plan_id=1))["plan"]
    assert plan == client.get(PLANS + "/1").json()["result"]["plan"]
