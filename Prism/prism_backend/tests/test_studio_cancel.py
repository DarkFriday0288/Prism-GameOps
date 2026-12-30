"""Exercise the mounted queue cancellation endpoints with an isolated state manager."""
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi_app.api.v1.tasks import router as tasks

CANCEL = "/api/v1/tasks/cancel/"
BATCH = "/api/v1/tasks/batch/cancel"


@pytest.fixture
def queue(monkeypatch):
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "1")
    states = {s: s for s in (
        "pending", "retry", "scheduled", "running", "success", "failed", "cancelled", "unknown"
    )}

    def read(task_id):
        if task_id in states:
            return {"task_id": task_id, "status": states[task_id]}

    def cancel(task_id):
        states[task_id] = "cancelled"
        return True

    manager = SimpleNamespace(get_task_state=Mock(side_effect=read), cancel_task=Mock(side_effect=cancel))
    monkeypatch.setitem(sys.modules, "fastapi_app.tasks.task_state_manager",
                        SimpleNamespace(task_state_manager=manager))
    history = Mock(return_value=True)
    monkeypatch.setattr(tasks, "_publish_tasks_cancel", history)
    app = FastAPI()
    app.include_router(tasks.router, prefix="/api/v1")
    app.state.task_manager = Mock()
    with TestClient(app) as client:
        yield SimpleNamespace(client=client, manager=manager, states=states, history=history,
                              legacy=app.state.task_manager)


@pytest.mark.parametrize("task_id", ["pending", "retry", "scheduled"])
def test_confirmed_waiting_task_cancelled_once(queue, task_id):
    response = queue.client.post(CANCEL + task_id)
    assert response.is_success
    assert response.json()["status"] == "cancelled"
    assert response.json()["task_id"] == task_id
    assert queue.states[task_id] == "cancelled"
    assert queue.client.post(CANCEL + task_id).status_code == 409
    queue.manager.cancel_task.assert_called_once_with(task_id)
    queue.history.assert_not_called()


@pytest.mark.parametrize("task_id", ["running", "success", "failed", "cancelled", "unknown"])
def test_force_cannot_cancel_started_or_terminal_tasks(queue, task_id):
    for suffix in ["", "?force=true"]:
        response = queue.client.post(CANCEL + task_id + suffix)
        assert response.status_code == 409
        assert response.json().get("success") is not True
    queue.manager.cancel_task.assert_not_called()
    assert queue.states[task_id] == task_id


def test_no_history_only_cancellation_or_get_side_effect(queue):
    assert queue.client.get("/api/v1/tasks/pending/cancel").status_code == 405
    assert queue.client.post(CANCEL + "missing").status_code == 404
    assert queue.client.post(BATCH, json={"task_ids": []}).status_code == 422
    queue.manager.cancel_task.assert_not_called()
    queue.history.assert_not_called()
    queue.legacy.cancel_task.assert_not_called()


@pytest.mark.parametrize("next_state", ["pending", "running", "success", None])
def test_worker_race_or_missing_readback_cannot_report_success(queue, next_state):
    def race(task_id):
        if next_state:
            queue.states[task_id] = next_state
        else:
            queue.states.pop(task_id)
        return True

    queue.manager.cancel_task.side_effect = race
    response = queue.client.post(CANCEL + "pending")
    assert response.status_code in (409, 503)
    assert not response.json().get("success")


def test_failed_queue_operation_is_sanitized(queue):
    queue.manager.cancel_task.side_effect = RuntimeError("synthetic-private-marker")
    response = queue.client.post(CANCEL + "pending")
    assert response.status_code == 503 and "synthetic-private-marker" not in response.text
    queue.history.assert_not_called()


def test_batch_reports_only_confirmed_unique_cancellations(queue):
    ids = ["retry", "pending", "pending", "success", "running", "missing"]
    response = queue.client.post(BATCH + "?force=true", json={"task_ids": ids})
    assert response.is_success
    result = response.json()
    assert result["success"] is False
    assert result["success_count"] == 2 and result["failed_count"] == 3
    assert result["cancelled_ids"] == ["retry", "pending"]
    assert queue.manager.cancel_task.call_count == 2
    assert queue.states["success"] == "success" and queue.states["running"] == "running"
    queue.history.assert_not_called()
    result = queue.client.post(BATCH, json={"task_ids": ["scheduled"]}).json()
    assert result["success"] is True and result["cancelled_ids"] == ["scheduled"]


def test_non_studio_legacy_queue_still_supported(queue, monkeypatch):
    monkeypatch.delenv("PRISM_LOCAL_STUDIO")
    queue.legacy.get_task_status.return_value = {"status": "pending"}
    queue.legacy.cancel_task.return_value = True
    assert queue.client.post(CANCEL + "legacy").json()["status"] == "cancelled"
    queue.legacy.cancel_task.assert_called_once_with("legacy", force=False)
    assert queue.client.post(CANCEL + "pending").json()["success"] is True
    queue.history.assert_called_once_with("pending")
