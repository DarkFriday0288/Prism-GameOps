"""No live Celery broker, account, or publishing API used here."""
import asyncio
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException

from fastapi_app.services import studio_queue as queue


@pytest.fixture(autouse=True)
def local(monkeypatch):
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "1")
    monkeypatch.setenv("PRISM_STUDIO_QUEUE", "1")


def test_only_project_broker(monkeypatch):
    from fastapi_app.core import config
    url = "redis://:test@127.0.0.1:17736/"
    monkeypatch.setattr(config.settings, "REDIS_URL", url + "0")
    monkeypatch.setattr(config.settings, "CELERY_BROKER_URL", url + "1")
    monkeypatch.setattr(config.settings, "CELERY_RESULT_BACKEND", url + "2")
    assert queue._project_broker()
    monkeypatch.setattr(config.settings, "CELERY_BROKER_URL", "redis://localhost:6379/1")
    assert not queue._project_broker()
    monkeypatch.setenv("PRISM_STUDIO_QUEUE", "0")
    assert not queue.worker_ready()


@pytest.mark.parametrize("available", [False, True, TimeoutError()])
def test_offline_worker_rejected(monkeypatch, available):
    probe = Mock(return_value=available)
    if isinstance(available, Exception):
        probe.side_effect = available
    monkeypatch.setattr(queue, "worker_ready", probe)
    if available is True:
        asyncio.run(queue.require_publish_queue())
    else:
        with pytest.raises(HTTPException) as error:
            asyncio.run(queue.require_publish_queue())
        assert error.value.status_code == 503


@pytest.mark.parametrize("broker, saved", [(False, True), (True, False)])
def test_no_task_before_state_saved(monkeypatch, broker, saved):
    monkeypatch.setattr(queue, "_project_broker", lambda: broker)
    task, manager = Mock(), Mock()
    manager.create_task.return_value = saved
    with pytest.raises(HTTPException) as error:
        queue.enqueue_tracked(task, manager, kwargs={"task_data": {}}, priority=4)
    assert error.value.status_code == 503
    task.apply_async.assert_not_called()


def test_schedule_and_state_id(monkeypatch):
    monkeypatch.setattr(queue, "_project_broker", lambda: True)
    task, manager = Mock(), Mock()
    manager.create_task.return_value = True

    def send(**params):
        record = manager.create_task.call_args.kwargs
        assert record["task_id"] == params["task_id"] == "local-test"
        assert record["task_type"] == "batch_publish"
        assert params["retry"] is False and params["eta"] == "later"
        return SimpleNamespace(id=params["task_id"])

    task.apply_async.side_effect = send
    result = queue.enqueue_tracked(task, manager, kwargs={"batch_data": {}}, priority=5,
                                   task_id="local-test", eta="later")
    assert result.id == "local-test"


def test_no_second_delivery_after_broker_failure(monkeypatch):
    monkeypatch.setattr(queue, "_project_broker", lambda: True)
    task, manager = Mock(), Mock()
    task.apply_async.side_effect = TimeoutError("test-only")
    with pytest.raises(HTTPException) as error:
        queue.enqueue_tracked(task, manager, kwargs={"task_data": {}}, priority=5)
    assert error.value.status_code == 503 and "test-only" not in error.value.detail
    task.apply_async.assert_called_once()
    manager.delete_task.assert_not_called()


def test_no_duplicate_retry():
    from fastapi_app.api.v1.tasks.router import _guard_local_retry
    for state in ("pending", "retry", "running", "success", None):
        with pytest.raises(HTTPException) as error:
            _guard_local_retry(state)
        assert error.value.status_code == 409
    _guard_local_retry("failed")
    _guard_local_retry("cancelled")


def test_bulk_retry_checks_queue_and_deduplicates(monkeypatch):
    from importlib import import_module
    tasks = import_module("fastapi_app.api.v1.tasks.router")
    req = SimpleNamespace(task_ids=["test", "test", "active"])
    tm = Mock()
    tm.get_task_status.return_value = {"status": "running"}
    monkeypatch.setattr(tasks, "_get_task_manager", lambda _: tm)
    lookup = Mock(return_value=None)
    monkeypatch.setattr(tasks, "_retry_task_from_redis", lookup)
    monkeypatch.setattr(tasks, "_retry_task_from_sqlite",
                        lambda key: {"new_task_id": "new"} if key == "test" else None)
    monkeypatch.setattr(queue, "worker_ready", lambda: False)
    with pytest.raises(HTTPException) as error:
        asyncio.run(tasks.batch_retry_tasks(req, None))
    assert error.value.status_code == 503
    lookup.assert_not_called()
    monkeypatch.setattr(queue, "worker_ready", lambda: True)
    result = asyncio.run(tasks.batch_retry_tasks(req, None))
    assert result["new_task_ids"] == ["new"] and result["failed_count"] == 1
    assert lookup.call_count == 2
    tm.add_task.assert_not_called()
