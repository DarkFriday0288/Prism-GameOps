"""Read-only check of the local scheduler and Celery before maintenance.
Only counts are printed. A missed response is not evidence that a queue is empty.
"""
from contextlib import closing, redirect_stdout, redirect_stderr
import io
import json
import os
from pathlib import Path
import sqlite3
import sys

ROOT = Path(__file__).resolve().parents[1]


def counts():
    sys.path.insert(0, str(ROOT / "Prism/prism_backend"))
    runtime = ROOT / "data/prism/runtime"
    workspace = json.loads((runtime / "workspaces.json").read_text(encoding="utf-8-sig"))["active"]
    os.environ.update(PRISM_LOCAL_STUDIO="1", PRISM_WORKSPACE=workspace,
                      PRISM_RUNTIME_DATA_DIR=str(runtime))
    from fastapi_app.services import studio_queue
    studio_queue.configure()
    from fastapi_app.tasks.celery_app import celery_app
    import httpx

    with httpx.Client(timeout=6, trust_env=False) as local:
        service = local.get("http://127.0.0.1:17731/health").raise_for_status().json()
    if service["app"] != "gameops-local" or Path(service["root"]).resolve() != ROOT or service["mode"] != "local":
        raise RuntimeError("Unexpected service")
    # The UI lists only the latest 100 jobs. Include older scheduled items too
    # and read only an aggregate, without fetching account or material data.
    jobs = ROOT / "data/runs/jobs.sqlite"
    if jobs.resolve() != jobs:
        raise RuntimeError("Unexpected job database")
    with closing(sqlite3.connect(jobs.as_uri()+"?mode=ro", uri=True, timeout=2)) as db:
        incomplete, = db.execute("SELECT count(*) FROM jobs WHERE state IN ('queued','waiting','running')").fetchone()
    result = {"busy": int(service["busy"]), "incomplete": incomplete}
    worker = studio_queue._worker_name()
    inspector = celery_app.control.inspect(destination=[worker], timeout=3)
    for name in ("active", "reserved", "scheduled"):
        replies = getattr(inspector, name)()
        result[name] = len(replies[worker])
    with celery_app.connection_for_read() as connection:
        channel = connection.channel()
        try:
            result["pending"] = sum(channel._size(name) for name in celery_app.amqp.queues)
        finally:
            channel.close()
    return result


if __name__ == "__main__":
    try:
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            result = counts()
        print(json.dumps(result))
        sys.exit(1 if any(result.values()) else 0)
    except Exception as exc:
        print("Could not confirm that the worker is idle:", type(exc).__name__)
        sys.exit(2)
