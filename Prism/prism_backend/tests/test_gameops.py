"""GameOps bridge contract. No network, account session or advertising credentials."""
import hashlib
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi_app.api.v1.gameops import router
from fastapi_app.api.v1.tool_catalog.router import router as catalog_router, mcp_http_router
from fastapi_app.services import gameops, tool_catalog

ID = "0eaea829-8b4d-4c20-a594-23aef1e77c10"
JOB = {"title": "小岛试片", "budgetFen": 100, "targets": [{"platform": "dy", "account": "测试收件箱"}]}
VIDEO = b"\x00\x00\x00\x18ftypisom000000000000"
API = "/api/v1/gameops"


class Library:
    """Record the expected FileService contract in an isolated SQLite database."""
    def __init__(self, root):
        self.video_dir = root / "library"
        self.video_dir.mkdir()

    def _ensure_file_record_columns(self, cursor, db):
        cursor.execute("CREATE TABLE IF NOT EXISTS file_records (id INTEGER PRIMARY KEY, filename, file_path, note)")

    async def save_file_record(self, db, **values):
        cursor = db.execute(
            "INSERT INTO file_records(filename,file_path,note) VALUES(:filename,:file_path,:note)", values
        )
        db.commit()
        return cursor.lastrowid


class GameOpsTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = gameops.ROOT / ".cache" / "tmp"
        tmp.mkdir(parents=True, exist_ok=True)
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=tmp))).resolve()
        self.enterContext(patch.object(gameops, "ROOT", self.root))
        self.enterContext(patch.dict(os.environ, PRISM_GAMEOPS_ENABLED="1", PRISM_LOCAL_STUDIO="1"))
        from fastapi_app.core.config import settings
        self.workspace = self.root / "workspace"
        self.enterContext(patch.object(settings, "DATA_DIR", self.workspace))
        self.folder = self.root / "data" / "runs" / ID
        self.folder.mkdir(parents=True)
        (self.folder / "video.mp4").write_bytes(VIDEO)
        self.job = {
            "id": ID, "config": JOB, "state": "done", "mode": "local",
            "media": {"sha256": hashlib.sha256(VIDEO).hexdigest(), "bytes": len(VIDEO)},
        }
        (self.folder / "result.json").write_text(json.dumps(self.job), encoding="utf-8")
        self.outgoing = []

        async def fake_worker(_transport, request):
            self.outgoing.append(request)
            if request.method == "GET":
                return httpx.Response(200, json={"local": True, "jobs": [self.job]})
            return httpx.Response(202, json={**self.job, "state": "queued"})

        self.enterContext(patch.object(httpx.AsyncHTTPTransport, "handle_async_request", fake_worker))
        app = FastAPI()
        for item in (router, catalog_router, mcp_http_router):
            app.include_router(item, prefix="/api/v1")
        self.app = app
        self.client = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app, client=("127.0.0.1", 12345)), base_url="http://127.0.0.1:17732"
        ))

    async def test_fixed_worker_protocol(self):
        self.assertEqual((await self.client.get(API + "/state")).json()["jobs"][0]["id"], ID)
        self.assertEqual((await self.client.post(API + "/jobs", json=JOB)).status_code, 202)
        self.assertEqual((await self.client.post(API + "/retry", json={"id": ID})).status_code, 202)
        self.assertEqual([str(r.url) for r in self.outgoing],
                         ["http://127.0.0.1:17731/api/" + p for p in ("state", "jobs", "retry")])
        self.assertEqual(json.loads(self.outgoing[1].content)["mode"], "local")
        for r in self.outgoing[1:]:
            self.assertEqual(r.headers["x-gameops"], "local")
            self.assertEqual(r.headers["content-type"], "application/json")

    async def test_disabled_untrusted_and_invalid_inputs(self):
        with patch.dict(os.environ, PRISM_GAMEOPS_ENABLED="0"):
            self.assertEqual((await self.client.get(API + "/state")).status_code, 404)
            self.assertIn("error", await tool_catalog.invoke("gameops_state"))
        for headers in ({"origin": "https://example.invalid"}, {"host": "not.localhost.invalid"}):
            self.assertEqual((await self.client.get(API + "/state", headers=headers)).status_code, 403)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app, client=("192.0.2.1", 1)),
                                     base_url="http://127.0.0.1") as remote:
            self.assertEqual((await remote.get(API + "/state")).status_code, 403)
            self.assertEqual((await remote.post("/api/v1/tool-catalog/gameops_state", json={})).status_code, 403)
        for bad in ({"mode": "live"}, {"url": "http://example.invalid"}, {"source": "../x.mp4"}, {"budgetFen": True}):
            self.assertEqual((await self.client.post(API + "/jobs", json={**JOB, **bad})).status_code, 422)
        self.assertEqual((await self.client.post(API + "/import", json={"id": "../bad"})).status_code, 422)
        self.assertFalse(self.outgoing)

    async def test_media_whitelist_and_ranges(self):
        video = API + "/runs/" + ID + "/video.mp4"
        result = await self.client.get(video, headers={"Range": "bytes=4-7"})
        self.assertEqual((result.status_code, result.content), (206, b"ftyp"))
        self.assertEqual(result.headers["content-range"], f"bytes 4-7/{len(VIDEO)}")
        self.assertEqual((await self.client.head(video)).content, b"")
        self.assertEqual((await self.client.get(video, headers={"Range": "bytes=200-300"})).status_code, 416)
        for url in (video.replace("video.mp4", "media.json"), video.replace(ID, "not-a-job")):
            self.assertEqual((await self.client.get(url)).status_code, 404)

    async def test_import_dedup_and_corruption(self):
        service = Library(self.root)
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)

        async def save(ref):
            return await gameops._save_media(ref.id, service, db)

        with patch.object(gameops, "import_media", save):
            first = await self.client.post(API + "/import", json={"id": ID})
            self.assertEqual(first.status_code, 200)
            self.assertEqual(first.json()["fileId"], 1)
            self.assertFalse(first.json()["duplicate"])
            self.assertEqual(first.json()["storageKey"], "gameops_" + self.job["media"]["sha256"] + ".mp4")
            self.assertEqual(first.json()["sha256"], self.job["media"]["sha256"])
            self.assertEqual(first.json()["bytes"], len(VIDEO))
            self.assertTrue((await tool_catalog.invoke("gameops_import", id=ID))["duplicate"])
            self.assertEqual(db.execute("SELECT COUNT(*) FROM file_records").fetchone()[0], 1)
            self.assertEqual(next(service.video_dir.glob("*.mp4")).read_bytes(), VIDEO)
            (self.folder / "video.mp4").write_bytes(VIDEO[:-1] + b"1")
            self.assertEqual((await self.client.post(API + "/import", json={"id": ID})).status_code, 409)
            (self.folder / "result.json").unlink()
            self.assertEqual((await self.client.post(API + "/import", json={"id": ID})).status_code, 409)

    async def test_retry_refuses_live_binding_without_contacting_worker(self):
        receipts = self.workspace / "db" / "ocean-receipts.sqlite"
        receipts.parent.mkdir(parents=True)
        with closing(sqlite3.connect(receipts)) as db, db:
            db.execute("CREATE TABLE receipts(binding TEXT PRIMARY KEY, digest TEXT NOT NULL)")
            db.execute("INSERT INTO receipts VALUES (?, ?)", (ID + "/fixture/project", self.job["media"]["sha256"]))
        rejected = await self.client.post(API + "/retry", json={"id": ID})
        self.assertEqual(rejected.status_code, 409)
        self.assertIn("在线广告", rejected.json()["detail"])
        self.assertNotIn("fixture", rejected.text)
        self.assertFalse(self.outgoing)
        other = await self.client.post(API + "/retry", json={"id": ID[:-1] + "1"})
        self.assertEqual(other.status_code, 202)
        self.assertEqual(len(self.outgoing), 1)

    async def test_retry_propagates_only_safe_worker_errors(self):
        for error in ("找不到原录屏，请将原文件放回收件箱后再重试",
                      "已有收件、广告或完成记录，不能重建成片，请恢复原成片或新建任务",
                      "private-diagnostic"):
            reply = httpx.Response(400, json={"error": error})
            with patch.object(httpx.AsyncHTTPTransport, "handle_async_request", AsyncMock(return_value=reply)):
                response = await self.client.post(API + "/retry", json={"id": ID})
            if error == "private-diagnostic":
                self.assertEqual(response.status_code, 400)
                self.assertNotIn(error, response.text)
            else:
                self.assertEqual(response.status_code, 409)
                self.assertEqual(response.json()["detail"], error)

    async def test_real_file_service_edit_survives_reopen_and_reimport(self):
        from fastapi_app.api.v1.files import services
        service = services.FileService.__new__(services.FileService)
        service.video_dir = self.root / "library"
        service.video_dir.mkdir()
        service._probe_video_metadata = lambda _: {}
        service.ensure_first_frame = AsyncMock()
        service._resolve_video_path = lambda path: str(service.video_dir / path)
        self.enterContext(patch.object(services, "mysql_enabled", return_value=False))
        path = self.root / "first.sqlite"
        with closing(sqlite3.connect(path)) as db:
            db.row_factory = sqlite3.Row
            record = await gameops._save_media(ID, service, db)
            fid = record["fileId"]
            self.assertFalse(record["duplicate"])
            self.assertTrue(await service.rename_file(db, fid, "手动命名.mp4", update_disk=True))
            self.assertTrue(await service.update_file(db, fid, services.FileUpdate(note="新备注", title="手动标题")))
        renamed = service.video_dir / "手动命名.mp4"
        self.assertEqual(renamed.read_bytes(), VIDEO)
        with closing(sqlite3.connect(path)) as db:
            again = await gameops._save_media(ID, service, db)
            self.assertTrue(again["duplicate"])
            self.assertEqual(again["fileId"], fid)
            self.assertEqual(again["fileName"], renamed.name)
            self.assertEqual(again["storageKey"], renamed.name)
            self.assertEqual(again["sha256"], self.job["media"]["sha256"])
            self.assertEqual(again["bytes"], len(VIDEO))
            self.assertEqual(db.execute("SELECT title,note,gameops_sha256 FROM file_records").fetchall(),
                             [("手动标题", "新备注", self.job["media"]["sha256"])])
            self.assertEqual(list(service.video_dir.glob("*.mp4")), [renamed])
            # Also exercise the upgrade path where both edits predate indexing.
            db.execute("UPDATE file_records SET gameops_sha256=NULL")
            db.commit()
            migrated = await gameops._save_media(ID, service, db)
            self.assertTrue(migrated["duplicate"])
            self.assertEqual(migrated["fileId"], fid)
            self.assertEqual(db.execute("SELECT gameops_sha256 FROM file_records").fetchall(),
                             [(self.job["media"]["sha256"],)])
            for corrupt in (True, False):
                if corrupt:
                    renamed.write_bytes(VIDEO[:-1] + b"1")
                else:
                    renamed.unlink()
                with self.assertRaises(gameops.HTTPException) as caught:
                    await gameops._save_media(ID, service, db)
                self.assertEqual(caught.exception.status_code, 409)
            self.assertFalse(list(service.video_dir.glob("*.mp4")))
        # A second workspace owns its own index even for the same GameOps source.
        self.workspace.mkdir()
        with closing(sqlite3.connect(":memory:")) as other:
            second = await gameops._save_media(ID, Library(self.workspace), other)
            self.assertFalse(second["duplicate"])

    async def test_migrate_legacy_import_only_after_verifying_bytes(self):
        service = Library(self.root)
        db = self.enterContext(closing(sqlite3.connect(":memory:")))
        service._ensure_file_record_columns(db.cursor(), db)
        digest = self.job["media"]["sha256"]
        old = service.video_dir / "改名.mp4"
        old.write_bytes(VIDEO[:-1] + b"1")
        fid = await service.save_file_record(db, filename=old.name, file_path=old.name,
                                             note="GameOps SHA256 " + digest)
        with self.assertRaises(gameops.HTTPException):
            await gameops._save_media(ID, service, db)
        self.assertIsNone(db.execute("SELECT gameops_sha256 FROM file_records").fetchone()[0])
        old.write_bytes(VIDEO)
        self.assertTrue((await gameops._save_media(ID, service, db))["duplicate"])
        db.execute("UPDATE file_records SET note='私人备注'")
        db.commit()
        self.assertEqual((await gameops._save_media(ID, service, db))["fileId"], fid)
        self.assertEqual(db.execute("SELECT note, gameops_sha256 FROM file_records").fetchall(), [("私人备注", digest)])

    async def test_tools_registered_and_callable(self):
        names = {"gameops_state", "gameops_create_job", "gameops_import"}
        self.assertTrue(names <= {tool.name for tool in tool_catalog.all_tools()})
        for name in names:
            self.assertFalse(tool_catalog.get(name).parameters["additionalProperties"])
        result = await tool_catalog.invoke("gameops_create_job", **JOB)
        self.assertEqual(result["id"], ID)
        self.assertNotIn("targets", result)
        self.assertIn("error", await tool_catalog.invoke("gameops_create_job", **JOB, mode="live"))
        with patch.object(gameops, "import_media", AsyncMock(return_value={"success": True, "fileId": 19})):
            result = await self.client.post("/api/v1/tool-catalog/gameops_import", json={"id": ID})
            self.assertEqual(result.json()["result"]["fileId"], 19)
        rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
        tools = (await self.client.post("/api/v1/mcp", json=rpc)).json()["result"]["tools"]
        self.assertTrue(names <= {s["name"] for s in tools})
        rpc.update(method="tools/call", params={"name": "gameops_state", "arguments": {}})
        answer = (await self.client.post("/api/v1/mcp", json=rpc)).json()["result"]
        self.assertFalse(answer["isError"])
        payload = json.loads(answer["content"][0]["text"])
        self.assertEqual(payload["jobs"][0]["id"], ID)
        self.assertNotIn("config", payload["jobs"][0])


if __name__ == "__main__":
    unittest.main()
