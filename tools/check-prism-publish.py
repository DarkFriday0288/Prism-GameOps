"""Exercise the actual local batch route, broker, worker, locks, media and history.
Test identities and the last platform upload method are substituted. No user database,
real cookies, production worker, registry, external connections or browsers.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
BACK = ROOT / "Prism" / "prism_backend"
sys.path.insert(0, str(BACK))
if not (ROOT / ".cache").resolve().is_relative_to(ROOT):
    raise RuntimeError("Unsafe temp directory")
TEST = Path(tempfile.mkdtemp(dir=ROOT / ".cache", prefix="publish-proof-"))
os.chdir(TEST)
RUNTIME = TEST / "runtime"
DATA = RUNTIME / "workspaces/ws-01"
for path in ("db", "cookiesFile", "videoFile", "logs"):
    (DATA / path).mkdir(parents=True)
os.environ.update(PRISM_LOCAL_STUDIO="1", PRISM_RUNTIME_DATA_DIR=str(RUNTIME),
                  PRISM_WORKSPACE="ws-01", PRISM_DATA_DIR=str(DATA), PRISM_PERSONA_SOURCE=str(TEST / "persona"),
                  PRISM_PROJECT_TEMP="1", PLAYWRIGHT_AUTO_INSTALL="0", DATABASE_URL="",
                  DOUYIN_TIKTOK_API_ENABLED="false", NO_PROXY="127.0.0.1,localhost")
for key in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TMP", "TEMP", "TMPDIR"):
    os.environ[key] = str(TEST)
from fastapi_app.services import studio_queue as queue

with socket.socket() as sock:
    sock.bind(("127.0.0.1",0))
    queue.PORT = sock.getsockname()[1]
assert queue.PORT != 17736
queue.STORE = TEST / "redis"
queue.configure(prepare=True)
report = {"phase": "init", "testOnly": True, "checks": [], "external": 0}


def boundary(event, args):
    if event not in ("socket.connect", "socket.getaddrinfo"):
        return
    target = args[0] if event == "socket.getaddrinfo" else args[1][0]
    if target not in ("127.0.0.1", "localhost", "::1", None):
        report["external"] += 1
        raise PermissionError("Only the disposable broker is permitted")


def expect(value, name):
    if not value:
        raise AssertionError(name)
    report["checks"].append(name)


def until(condition, seconds=15):
    stop = time.monotonic() + seconds
    while time.monotonic() < stop:
        if condition():
            return True
        time.sleep(0.12)
    return False


def run():
    import redis
    from loguru import logger
    logger.remove()
    broker = redis.Redis.from_url(os.environ['REDIS_URL'],socket_connect_timeout=1)
    for attempt in range(10):
        try:
            if broker.ping():
                break
        except redis.ConnectionError:
            time.sleep(.25)
    expect(broker.ping(), "disposable-broker")
    from fastapi_app.services import workspaces
    workspaces.save_registry({"active":"ws-01","workspaces":[{"id":"ws-01","name":"fixture"}]})
    from fastapi_app.core.config import settings
    expect(Path(settings.DATA_DIR).resolve() == DATA and queue._project_broker(), "isolated-workspace")
    from fastapi_app.db.schema import ensure_default_schema
    ensure_default_schema()
    from fastapi_app.api.v1.publish import services
    from fastapi_app.api.v1.publish.router import router
    from fastapi_app.tasks.task_state_manager import task_state_manager as states
    from fastapi_app.tasks import publish_tasks as tasks
    from fastapi_app.tasks.celery_app import celery_app
    from celery.contrib.testing.worker import start_worker
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from myUtils import batch_publish_service as dispatch
    logger.remove()
    sample = ROOT / "data/prism-qa/fixture.mp4"
    digest = hashlib.sha256(sample.read_bytes()).digest()
    video = DATA / "videoFile/sample.mp4"
    shutil.copyfile(sample, video)
    db = sqlite3.connect(settings.DATABASE_PATH)
    db.execute("ALTER TABLE file_records ADD COLUMN gameops_sha256 TEXT")
    for number in range(1, 7):
        db.execute("INSERT INTO file_records(id,filename,file_path,status) VALUES(?,?,?,'pending')",
                   (number, video.name, str(video)))
    db.execute("UPDATE file_records SET gameops_sha256=?", (digest.hex(),))
    db.commit()
    def history(task):
        return db.execute("SELECT status FROM publish_tasks WHERE celery_task_id=?", (task,)).fetchone()
    ids = ["fixture_one", "fixture_two"]
    accounts = {}
    for name in ids:
        key = DATA / "cookiesFile" / (name + ".json")
        key.write_text("{}",encoding="utf8")
        accounts[name] = dict(account_id=name, id=name, name=name, status="valid", cookie_file=str(key),
                             platform_code=4, platform="kuaishou")
    calls = []
    class Platform:
        async def upload(self, **kw):
            assert Path(kw["file_path"]).resolve() == video
            assert hashlib.sha256(video.read_bytes()).digest() == digest
            handle = Path(kw["account_file"]).stem
            assert handle in ids or handle=="app@local_demo"
            calls.append((handle, time.monotonic(), kw["description"], kw["publish_date"]))
            return dict(success=True, video_url="https://fixture.invalid/sample")
    app = FastAPI()
    app.include_router(router,prefix="/api/v1")
    from fastapi_app.api.v1.tasks.router import router as task_router
    app.include_router(task_router, prefix="/api/v1")
    report["phase"]="worker"
    with (patch.object(services.cookie_manager, "get_account_by_id", side_effect=lambda key: dict(accounts[key])),
          patch.object(services.cookie_manager, "ensure_cookie_file", side_effect=lambda a: a["cookie_file"]),
          patch.object(dispatch.cookie_manager,"update_account"),
          patch.object(dispatch,"get_uploader_by_platform_code",return_value=Platform()),
          patch("celery.contrib.testing.worker.anon_nodename", return_value=queue._worker_name()),
          start_worker(celery_app, pool="threads", concurrency=2,
                       perform_ping_check=False, loglevel="CRITICAL", shutdown_timeout=12),
          TestClient(app) as client):
        expect(until(queue.worker_ready, 8), "named-worker-online")
        def post(file, targets, platform=4, **other):
            response = client.post("/api/v1/publish/batch", json=dict(file_ids=[file], accounts=targets,
                platform=platform,title="合成测试",description="原文 #海岛", topics=["海岛"],**other))
            assert response.status_code==200, response.status_code
            return response.json()["data"]["tasks"]
        report["phase"]="dispatch"
        t0 = time.monotonic()
        jobs = post(1,ids,interval_control_enabled=True,interval_mode="account_first",interval_seconds=4)
        expect(len(jobs)==2 and all(item["status"]=="pending" for item in jobs),"two-pending")
        refs = [j["task_id"] for j in jobs]
        def state(key):
            return (states.get_task_state(key) or {}).get("status")
        expect(until(lambda: all(state(k)=="success" and history(k)==("success",) for k in refs)),
               "worker-and-history")
        expect(len(calls)==2 and {r[0] for r in calls}==set(ids) and
               all(r[2]=="原文 #海岛" for r in calls), "account-and-content")
        report["lastUploadMs"]=round((calls[-1][1]-t0)*1000)
        expect(report["lastUploadMs"]>=3700,"interval-respected")
        report["phase"]="redelivery"
        same = states.get_task_state(refs[0])["data"]
        from celery.signals import task_postrun
        observed = []
        def saw_duplicate(task_id, retval, **kw):
            if task_id==refs[0] and isinstance(retval,dict) and retval.get("duplicate_delivery"):
                observed.append(True)
        # A duplicate shares its original ID. The Celery result backend can return
        # the cached first result; inspect the actual second invocation instead.
        task_postrun.connect(saw_duplicate, weak=False)
        try:
            tasks.publish_single_task.apply_async(kwargs=dict(task_data=same),task_id=refs[0],ignore_result=True)
            expect(until(lambda: observed),"worker-duplicate-ack")
        finally:
            task_postrun.disconnect(saw_duplicate)
        expect(len(calls)==2 and history(refs[0])==("success",),"duplicate-delivery")
        receipt = post(1,ids)
        expect(len(receipt)==2 and all(item["status"]=="skipped" for item in receipt),"duplicate-request")
        report["phase"]="cancel"
        more = post(2,ids,interval_control_enabled=True,interval_mode="account_first",interval_seconds=5)
        first, second = [r["task_id"] for r in more]
        expect(client.post("/api/v1/tasks/cancel/"+second).is_success, "cancel-accepted")
        expect(state(second)=="cancelled" and history(second)==("cancelled",), "cancel-history")
        expect(until(lambda: state(first)=="success"), "uncancelled-executed")
        expect(client.post("/api/v1/tasks/cancel/"+first).status_code==409, "completed-refuses-cancel")
        time.sleep(6)
        expect(len(calls)==3 and state(second)=="cancelled","cancel-not-executed")
        report["phase"]="uncertain"
        sent = []
        original = tasks.publish_single_task.apply_async
        def lost(**params):
            sent.append(params)
            original(**params)
            raise TimeoutError("synthetic lost receipt")
        with patch.object(tasks.publish_single_task, "apply_async", side_effect=lost):
            item, = post(3,[ids[0]])
            expect(item["status"]=="unconfirmed" and item["task_id"]==sent[0]["task_id"],"unconfirmed-id")
            again, = post(3,[ids[0]])
            expect(again["status"]=="skipped" and again["task_id"]==item["task_id"] and len(sent)==1,
                   "no-resubmit-on-timeout")
        expect(until(lambda: history(item["task_id"])==("success",)) and len(calls)==4, "late-success")
        report["phase"]="x-local-eta"
        from datetime import timedelta
        from fastapi_app.core.timezone_utils import now_beijing_naive
        accounts["fixture_x"] = {**accounts[ids[0]], "platform_code":9,"platform":"twitter",
                                 "account_id":"fixture_x", "id":"fixture_x","cookie_file":"app@local_demo"}
        start = time.monotonic()
        future=(now_beijing_naive()+timedelta(seconds=5)).isoformat()
        scheduled,=post(4,["fixture_x"],platform=9,scheduled_time=future)
        key=scheduled["task_id"]
        saved=states.get_task_state(key)["data"]
        expect(saved["schedule_delivery"]=="local" and saved["not_before"]==future and
               not saved["publish_date"],"x-local-schedule")
        expect(until(lambda: state(key)=="success") and calls[-1][0]=="app@local_demo" and
               calls[-1][1]-start>=4.8 and not calls[-1][3], "x-no-early-upload")
        report["phase"]="race"
        def held(**params):
            return type("Ticket", (), {"id":params["task_id"]})()
        with patch.object(tasks.publish_single_task,"apply_async",side_effect=held):
            waiting,=post(5,[ids[0]])
        key=waiting["task_id"]
        expect(tasks._claim_execution(key), "worker-has-lease")
        expect(not states.cancel_task(key) and history(key)==("pending",),"cannot-cancel-claimed")
        tasks._release_execution(key)
        expect(states.cancel_task(key) and not tasks._claim_execution(key), "cancel-prevents-claim")
        report["phase"]="file-changed-after-enqueue"
        with patch.object(tasks.publish_single_task, "apply_async", side_effect=held):
            held_job,=post(6,[ids[0]])
        key=held_job["task_id"]
        pending=states.get_task_state(key)["data"]
        expect(pending.get("gameops_sha256")==digest.hex(),"server-pinned-media")
        changed=bytearray(video.read_bytes())
        changed[-1]^=1
        video.write_bytes(changed)
        total=len(calls)
        with patch.object(tasks, "_save_to_manual_tasks") as manual:
            result=tasks.publish_single_task.apply_async(kwargs=dict(task_data=pending),task_id=key)
            expect(until(lambda: state(key)=="failed" and history(key)==("failed",)), "changed-bytes-blocked")
            expect(manual.call_count==1 and len(calls)==total and "未上传" in manual.call_args.args[2],
                   "changed-bytes-no-upload")
            result.forget()
        expect(not report["external"],"local-only")
    import gc
    gc.collect()
    celery_app.close()
    db.close()
    report["phase"]="done"


if __name__ == "__main__":
    executable = ROOT / "tools" / "redis" / "redis-server.exe"
    proc = subprocess.Popen([str(executable),"redis.conf"],cwd=queue.STORE,
            creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0),
            stdout=subprocess.DEVNULL,stderr=subprocess.STDOUT)
    sys.addaudithook(boundary)
    try:
        run()
    except Exception as exc:
        report["exception"]=type(exc).__name__
        raise
    finally:
        import gc
        gc.collect()
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=8)
        (ROOT/"data/prism-publish-check.json").write_text(json.dumps(report, indent=2),encoding="utf8")
        print(json.dumps(report))
