"""Project-local Redis and Celery. Never connect to a desktop Redis instance."""
from __future__ import annotations

import asyncio
import json
import sqlite3
from datetime import timedelta
import os
import uuid
from pathlib import Path
import re
import secrets
import sys
import time

from fastapi import HTTPException

ROOT = Path(__file__).resolve().parents[4]
STORE = ROOT / "data/prism/queue"
PORT = 17736


def configure(*, prepare=False):
    if not STORE.resolve().is_relative_to(ROOT):
        raise RuntimeError("Queue store must be inside GameOps")
    key_path = STORE / "auth"
    if prepare:
        STORE.mkdir(exist_ok=True, parents=True)
        if not key_path.exists():
            with key_path.open("x", encoding="ascii") as handle:
                handle.write(secrets.token_hex(32))
    token = key_path.read_text(encoding="ascii").strip()
    if not re.fullmatch("[0-9a-f]{64}", token):
        raise RuntimeError("Invalid local queue configuration")
    if prepare:
        # Redis is started with this directory as its working directory.
        config = [
            "bind 127.0.0.1", "protected-mode yes", f"port {PORT}", "dir .",
            "daemonize no", 'save ""', "appendonly yes", "appendfsync everysec",
            "loglevel warning", f"requirepass {token}",
        ]
        (STORE / "redis.conf").write_text("\n".join(config) + "\n", encoding="ascii")
    address = f"redis://:{token}@127.0.0.1:{PORT}/"
    os.environ.update(REDIS_URL=address + "0", CELERY_BROKER_URL=address + "1",
                      CELERY_RESULT_BACKEND=address + "2", PRISM_STUDIO_QUEUE="1",
                      PRISM_CELERY_CONCURRENCY="2")


def _worker_name():
    return "gameops-" + os.environ["PRISM_WORKSPACE"] + "@localhost"


def start_worker():
    from fastapi_app.tasks.celery_app import celery_app
    from loguru import logger
    logger.remove()
    logger.add(sys.stderr, level="WARNING", format="{time:HH:mm:ss} {level} {name}:{line}",
               backtrace=False, diagnose=False)
    celery_app.worker_main([
        "worker", "--hostname", _worker_name(), "--pool=threads", "--concurrency=2",
        "--loglevel=WARNING", "--without-gossip", "--without-mingle",
    ])


def _project_broker():
    from fastapi_app.core.config import settings, resolved_celery_broker_url, resolved_celery_result_backend
    from urllib.parse import urlsplit
    if os.environ.get("PRISM_STUDIO_QUEUE") != "1":
        return False
    urls = [settings.REDIS_URL, resolved_celery_broker_url(), resolved_celery_result_backend()]
    first = urlsplit(urls[0])
    if first.hostname != "127.0.0.1" or first.port != PORT or not first.password:
        return False
    base = f"redis://:{first.password}@127.0.0.1:{PORT}/"
    return urls == [base + str(i) for i in range(3)]


def worker_ready():
    if not _project_broker():
        return False
    from fastapi_app.cache.redis_client import get_redis
    from fastapi_app.tasks.celery_app import celery_app
    client = get_redis()
    if not client or not client.ping():
        return False
    name = _worker_name()
    answers = celery_app.control.ping(destination=[name], timeout=1.5)
    return any(row.get(name, {}).get("ok") == "pong" for row in answers)


async def require_publish_queue():
    """Check once per submission, including retries, before creating any tasks."""
    if os.getenv("PRISM_LOCAL_STUDIO") != "1":
        return
    try:
        if await asyncio.wait_for(asyncio.to_thread(worker_ready), timeout=5):
            return
    except Exception:
        pass
    raise HTTPException(503, "本机发布队列未就绪，任务未提交。请启动 prism.cmd 并检查任务队列。")


class DeliveryUnknown(HTTPException):
    def __init__(self, task_id):
        self.task_id = task_id
        super().__init__(503, f"投递未确认。请先核对任务 {task_id} 的状态，避免重复提交。")


class ExistingSubmission(Exception):
    def __init__(self, task_id, status):
        self.task_id = task_id
        self.status = status


def reserve_and_dispatch(db, task, manager, *, material_id, repeat=False, days=0, **options):
    """Commit the check and insert under one SQLite write lock before the broker can run.

    A lost reply must not free the reservation. The worker can already have updated
    its state by the time apply_async returns, so only remove our own marker.
    """
    from fastapi_app.core.timezone_utils import now_beijing_naive
    data = options["kwargs"]["task_data"]
    task_id = options["task_id"]
    now = now_beijing_naive()
    stamp = now.isoformat()
    marker = "队列投递待确认，请先核对任务状态，不要重复提交。"
    key = (str(data["platform"]), str(data["account_id"]), str(material_id))
    cutoff = (now - timedelta(days=max(0, int(days)))).isoformat()
    try:
        cursor = db.cursor()
        cursor.execute("BEGIN IMMEDIATE")
        old = cursor.execute(
            """SELECT celery_task_id, status FROM publish_tasks
               WHERE platform=? AND account_id=? AND material_id=? AND (
                 (status IN ('pending','running','retry') AND (error_message=? OR ?=0))
                 OR (status='success' AND ? > 0 AND julianday(created_at) > julianday(?)
                      AND (published_at IS NOT NULL OR task_data IS NULL)))
               ORDER BY created_at DESC LIMIT 1""",
            (*key, marker, int(repeat), days, cutoff),
        ).fetchone()
        if old:
            raise ExistingSubmission(*old)
        cursor.execute(
            """INSERT INTO publish_tasks
                (celery_task_id, platform, account_id, material_id, title, tags, status,
                 error_message, task_data, priority, created_at, updated_at, schedule_time)
               VALUES (?,?,?,?,?,?,'pending',?,?,?,?,?,?)""",
            (task_id, *key, data.get("title"), json.dumps(data.get("tags") or [], ensure_ascii=False),
             marker, json.dumps(data, ensure_ascii=False), options["priority"], stamp, stamp,
             data.get("not_before") or data.get("publish_date") or None),
        )
        db.commit()
    except Exception:
        db.rollback()
        raise

    def finish(status, message):
        try:
            db.execute("""UPDATE publish_tasks SET status=?, error_message=?
                       WHERE celery_task_id=? AND status='pending' AND error_message=?""",
                       (status, message, task_id, marker))
            db.commit()
        except sqlite3.Error:
            db.rollback()
            raise DeliveryUnknown(task_id) from None

    try:
        result = enqueue_tracked(task, manager, **options)
    except DeliveryUnknown:
        raise
    except Exception:
        finish("failed", "提交前校验或状态保存失败，任务未投递。")
        raise
    finish("pending", None)
    return result


def enqueue_tracked(task, manager, *, kwargs, priority, parent_task_id=None, **options):
    """In the local studio the pending record must exist before the worker sees the task."""
    batch = "batch_data" in kwargs
    record = dict(task_type="batch_publish" if batch else "publish",
                  data=kwargs["batch_data" if batch else "task_data"], priority=priority)
    if parent_task_id is not None:
        record["parent_task_id"] = parent_task_id
    if os.getenv("PRISM_LOCAL_STUDIO") != "1":
        result = task.apply_async(kwargs=kwargs, priority=priority, **options)
        manager.create_task(task_id=result.id, **record)
        return result
    if not _project_broker():
        raise HTTPException(503, "本机队列配置异常，未提交任务。")
    task_id = options.setdefault("task_id", str(uuid.uuid4()))
    if not manager.create_task(task_id=task_id, **record):
        raise HTTPException(503, "任务状态保存失败，未提交任务。")
    try:
        return task.apply_async(kwargs=kwargs, priority=priority, retry=False, **options)
    except Exception:
        # The broker might already have accepted the message. Never submit again
        # through another recovery path or overwrite a worker's completed state.
        raise DeliveryUnknown(task_id) from None


def check_worker():
    for _ in range(7):
        if worker_ready():
            print("Local queue and worker ready")
            return
        time.sleep(0.4)
    raise RuntimeError("The local task worker did not answer")
