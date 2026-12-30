"""Check our live, private queue with one expiring, side-effect-free task."""
from pathlib import Path
import json
import os
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "Prism/prism_backend"))
os.environ.update(PRISM_LOCAL_STUDIO="1", PRISM_STUDIO_QUEUE="1",
                  PRISM_RUNTIME_DATA_DIR=str(ROOT / "data/prism/runtime"))
from fastapi_app.services.studio_queue import configure

configure()
from fastapi_app.cache.redis_client import get_redis
from fastapi_app.tasks.celery_app import celery_app
from fastapi_app.services.runtime_lock_service import AccountRuntimeLockService


def main():
    from loguru import logger
    logger.remove()
    result = {"phase": "connection"}
    try:
        client = get_redis()
        assert client and client.ping()
        result["phase"] = "lock"
        lock = AccountRuntimeLockService(redis=client, ttl=20)
        key = "probe_" + uuid.uuid4().hex
        first = lock.acquire(key, "data_collect", task_id="probe")
        try:
            assert first is not None and lock.acquire(key, "publish", task_id="other") is None
            assert not lock.release(key, "not-the-owner")
            assert lock.status(key)["locked"]
        finally:
            if first:
                assert lock.release(key, first["token"])
        assert not lock.status(key)["locked"]
        result["mutualExclusion"] = True
        result["phase"] = "queue"
        start = time.monotonic()
        # This built-in Celery task simply returns the supplied test arguments.
        probe = celery_app.send_task("celery.accumulate", args=[key, 42], countdown=2, expires=35)
        try:
            value = probe.get(timeout=30)
            assert list(value) == [key, 42]
            result["elapsedMs"] = round((time.monotonic() - start) * 1000)
            assert result["elapsedMs"] >= 1750
        finally:
            probe.forget()
        result["phase"] = "done"
    except Exception as exc:
        result["failure"] = type(exc).__name__
        sys.exit(1)
    finally:
        (ROOT / "data/prism-queue-check.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
        print(json.dumps(result))


if __name__ == "__main__":
    main()
