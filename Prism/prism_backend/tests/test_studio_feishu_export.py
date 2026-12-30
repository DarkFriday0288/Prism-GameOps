"""Synthetic SQLite data only. Exercise FastAPI in-process without credentials or sockets."""
import asyncio
import csv
import json
import io
import os
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi_app.api.v1.official_data_center import router as official
from fastapi_app.api.v1.sentiment import router as sentiment
from fastapi_app.services import feishu_table_sync as fs, tool_auto_scanner
from fastapi_app.services import studio_feishu_sync as manual
from fastapi_app.services.sentiment_hub import SentimentHub


class LocalFeishuTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="studio-csv-")))
        self.db = self.folder / "synthetic.sqlite"
        self.enterContext(patch.dict(os.environ, PRISM_LOCAL_STUDIO="1"))
        self.enterContext(patch.dict(os.environ, PRISM_FRONTEND_PORT="17733"))
        self.enterContext(patch.object(manual, "_tickets", {}))
        self.connect = self.enterContext(patch.object(manual.https, "_connect", side_effect=AssertionError("No TLS")))
        self.enterContext(patch.multiple(fs.settings, WORKSPACE_ID="ws-01", DATABASE_PATH=str(self.db)))
        app = FastAPI()
        app.include_router(official.router)
        app.include_router(sentiment.router)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.blocked = [self.enterContext(patch.object(owner, name, side_effect=AssertionError(name)))
                        for owner, name in ((fs, "_discover_bot_entries"), (fs, "_load_sync_state"),
                                            (fs, "_parse_env_file"), (httpx, "AsyncClient"),
                                            (SentimentHub, "login_readiness"), (official, "get_hub"))]
        fs.OfficialMediaStore().ensure_schema()
        SentimentHub().list_items()

    async def asyncTearDown(self):
        for operation in self.blocked:
            operation.assert_not_called()

    def seed(self):
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("""INSERT INTO official_media_accounts(platform, public_account_id, account_name,
                followers_total, created_at, updated_at, last_synced_at)
                VALUES ('douyin', 'fixture-account', '剪辑组', 58, '2026-01-04', '2026-01-05', '2026-01-05')""")
            db.execute("""INSERT INTO official_media_works(platform, public_account_id, account_name,
                work_id, title, work_url, views, likes, comments, updated_at, extra_metrics)
                VALUES ('douyin', 'fixture-account', '剪辑组', 'demo', ?, ?, 123, 9, 2, '2026-01-05', ?)""",
                       ('\t=测试("逗号,换行")\n第二行', 'https://example.invalid/work?xsec_token=private-test#private-test',
                        '{"api_key":"private-test"}'))
            db.execute("""INSERT INTO official_media_daily(platform, public_account_id, account_name,
                stat_date, views, net_followers, updated_at)
                VALUES ('douyin', 'fixture-account', '剪辑组', '2026-01-05', 24, -3, '2026-01-05')""")
            db.execute("""INSERT INTO sentiment_items(platform, keyword, item_id, author_name, title,
                url, matched_risk_words, collected_at, raw_json)
                VALUES ('douyin', '@测试', 'abc', '+作者', '舆情示例', ?, ?, '2026-01-05', ?)""",
                       ('https://example.invalid/item?token=private-test', '["词一", "词二"]',
                        '{"cookie":"private-test"}'))

    async def get_table(self, dataset):
        response = await self.client.get("/official-data/feishu-export/local-csv", params={"dataset": dataset})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.headers["content-type"].startswith("text/csv"))
        self.assertIn(f"prism-feishu-{dataset}.csv", response.headers["content-disposition"])
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.headers["x-prism-data-rows"], "1")
        self.assertTrue(response.content.startswith(b"\xef\xbb\xbf"))
        contents = response.content.decode("utf-8-sig")
        self.assertNotIn("private-test", contents)
        rows = list(csv.DictReader(io.StringIO(contents)))
        self.assertEqual(len(rows), 1)
        return rows[0]

    async def test_status_is_local_and_tool_discovery_returns_only_counts(self):
        self.seed()
        response = await self.client.get("/official-data/feishu-export/status")
        self.assertEqual(response.status_code, 200)
        state = response.json()["data"]
        self.assertEqual(state["mode"], "local")
        self.assertFalse(state["ready"])
        self.assertTrue(state["manual_sync"]["requires_user_confirmation"])
        self.assertEqual(state["bots"], [])
        self.assertEqual({item["dataset"]: item["rows"] for item in state["exports"]},
                         {"works": 1, "daily": 1, "accounts": 1, "sentiment": 1})
        self.assertNotIn("fixture-account", response.text)
        self.assertNotIn("private-test", response.text)
        specs = tool_auto_scanner._detect_funcs_in_file(Path(fs.__file__).resolve())
        tool = next(spec for spec in specs if spec.name == "official_data_local_feishu_exports")
        self.assertEqual(await tool.handler(), state)

    async def test_real_store_field_mapping_and_safe_csv(self):
        self.seed()
        work = await self.get_table("works")
        self.assertEqual(list(work), [label for label, _, _ in fs.WORK_FIELDS])
        self.assertEqual(work["标题"], "'=测试(\"逗号,换行\") 第二行")
        self.assertEqual(work["总互动"], "11")
        self.assertEqual(work["作品链接"], "https://example.invalid/work")
        account = await self.get_table("accounts")
        self.assertEqual(account["账号名称"], "剪辑组")
        self.assertEqual(account["官方账号ID"], "fixture-account")
        self.assertEqual(account["粉丝数"], "58")
        self.assertEqual(account["作品数"], "1")
        self.assertEqual(account["累计播放/阅读"], "123")
        self.assertEqual(account["累计互动"], "11")
        self.assertEqual(account["最近同步时间"], "2026-01-05")
        self.assertEqual(fs._load_export_dataset(account_id="fixture-account")[2][0]["accountName"], "剪辑组")
        self.assertEqual(fs._load_export_dataset(account_id="different")[2], [])
        daily = await self.get_table("daily")
        self.assertEqual(daily["净增粉丝"], "-3")
        self.assertEqual(daily["上报账号数"], "1")
        item = await self.get_table("sentiment")
        self.assertEqual(item["关键词"], "'@测试")
        self.assertEqual(item["作者"], "'+作者")
        self.assertEqual(item["命中风险词"], "词一,词二")
        self.assertEqual(item["原帖链接"], "https://example.invalid/item")
        self.assertFalse(list(self.folder.glob("*.csv")))

    async def test_empty_tables_have_no_fake_download_and_workspace_switch_is_scoped(self):
        self.seed()
        with patch.object(fs.settings, "WORKSPACE_ID", "ws-02"), \
                patch.object(fs.settings, "DATABASE_PATH", str(self.folder / "empty.sqlite")):
            state = await fs.get_feishu_export_status()
            self.assertTrue(all(table["rows"] == 0 for table in state["exports"]))
            for table in state["exports"]:
                reply = await self.client.get(table["path"].removeprefix("/api/v1"))
                self.assertEqual(reply.status_code, 409)
                self.assertNotIn("content-disposition", reply.headers)
                self.assertFalse(reply.json()["success"])
        invalid = await self.client.get("/official-data/feishu-export/local-csv?dataset=other")
        self.assertEqual(invalid.status_code, 422)

    async def test_online_actions_rejected_before_probing_or_reading_credentials(self):
        with patch.object(sentiment, "_hub", side_effect=AssertionError("No sentiment fetch expected")):
            for path in ("/official-data/feishu-export", "/sentiment/feishu-export"):
                for target in ("sheet", "bitable"):
                    reply = await self.client.post(path, json={"target": target})
                    self.assertEqual(reply.status_code, 409)
                    self.assertFalse(reply.json()["success"])
        for action in (fs.official_data_export_feishu_bitable(), fs.official_data_export_feishu_sheet(),
                       fs.sync_sentiment_to_feishu(target="sheet", items=[])):
            with self.assertRaisesRegex(RuntimeError, "本地模式"):
                await action

    async def test_export_failure_never_returns_raw_error(self):
        with patch.object(fs, "_local_rows", side_effect=RuntimeError("private-test")):
            for path in ("/official-data/feishu-export/status", "/official-data/feishu-export/local-csv?dataset=works"):
                reply = await self.client.get(path)
                self.assertEqual(reply.status_code, 500)
                self.assertNotIn("private-test", reply.text)
        with patch.dict(os.environ, PRISM_LOCAL_STUDIO="0"):
            reply = await self.client.get("/official-data/feishu-export/local-csv?dataset=works")
            self.assertEqual(reply.status_code, 404)

    def test_guard_invisible_prefixes_without_altering_numeric_negatives(self):
        for sample in (" =1+1", "\t+2", "\r\n-3", "\ufeff@text", "\u200b＝1", "\x00 +1"):
            self.assertTrue(fs._csv_cell(sample, "title").startswith("'"))
        self.assertEqual(fs._csv_cell(-1, "netFollowers"), -1)
        self.assertEqual(fs._csv_cell("https://example:private-test@example.invalid", "url"), "")
        self.assertNotIn("private-test", fs._csv_cell("authorization: Bearer private-test", "title"))

    def sync_request(self, stage, payload, origin="http://127.0.0.1:17733"):
        return self.client.post("/official-data/feishu-export/local-sync/" + stage, json=payload,
                                headers={"Origin": origin, "Sec-Fetch-Site": "same-origin"})

    @staticmethod
    def choice(kind="sheet", dataset="works"):
        segment = "base" if kind == "bitable" else "sheets"
        return {"dataset": dataset, "rows": 1, "target": kind, "workspace_id": "ws-01",
                "destination": f"https://example.feishu.cn/{segment}/DocFixtureA"}

    async def prepare_sync(self, kind="sheet", dataset="works", count=1):
        selection = self.choice(kind, dataset)
        selection["rows"] = count
        response = await self.sync_request("preview", selection)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertNotIn("DocFixture", response.text)
        self.assertNotIn("fixture-account", response.text)
        preview = response.json()["data"]
        self.assertEqual(preview["rows"], count)
        self.assertEqual(preview["columns"], [c[0] for c in fs._LOCAL_EXPORTS[dataset][1]])
        return {**selection, "confirmed": True, "ticket": preview["ticket"],
                "app_id": "cli_DemoOnly", "app_secret": "synthetic-private-test"}

    def fake_feishu(self, responses):
        connections = []
        from unittest.mock import MagicMock
        from contextlib import nullcontext

        def connection(host, port):
            self.assertEqual((host, port), ("open.feishu.cn", 443))
            status, data = responses[len(connections)]
            reply = MagicMock(status=status)
            raw = json.dumps(data).encode()
            reply.getheader.side_effect = lambda key, default=None: str(len(raw)) if key == "Content-Length" else default
            reply.read1.side_effect = [raw, b""]
            conn = MagicMock()
            conn.getresponse.return_value = nullcontext(reply)
            connections.append(conn)
            return conn

        self.connect.side_effect = lambda host, port, deadline: MagicMock()
        self.enterContext(patch.object(manual.http.client, "HTTPConnection", side_effect=connection))
        return connections

    @staticmethod
    def auth_ok():
        return 200, {"code": 0, "tenant_access_token": "synthetic-token-fixture"}

    @staticmethod
    def sheet_ok():
        return 200, {"code": 0, "data": {"replies": [{"addSheet": {"properties": {"sheetId": "tab1"}}}]}}

    def check_redaction(self, response):
        for sensitive in ("synthetic-token-fixture", "cli_DemoOnly", "private-test", "DocFixture", "fixture-account"):
            self.assertNotIn(sensitive, response.text)

    async def test_sheet_confirmed_once_with_scoped_transport_and_receipt(self):
        self.seed()
        data = await self.prepare_sync()
        self.connect.assert_not_called()
        calls = self.fake_feishu([self.auth_ok(), self.sheet_ok(), (200, {"code": 0, "data": {
            "responses": [{"updatedRows": 2, "updatedColumns": 27, "updatedRange": "tab1!A1:AA2"}]}})])
        response, replay = await asyncio.gather(self.sync_request("send", data), self.sync_request("send", data))
        self.assertEqual(sorted([response.status_code, replay.status_code]), [200, 409])
        ok = response if response.status_code == 200 else replay
        self.check_redaction(ok)
        self.assertTrue(ok.json()["data"]["verified"])
        self.assertEqual(ok.json()["data"]["rows"], 1)
        self.assertEqual(len(calls), 3)
        self.assertEqual([call.args[:2] for call in self.connect.call_args_list], [("open.feishu.cn", 443)] * 3)
        expected = ["/auth/v3/tenant_access_token/internal", "/sheets/v2/spreadsheets/DocFixtureA/sheets_batch_update",
                    "/sheets/v2/spreadsheets/DocFixtureA/values_batch_update"]
        for i, conn in enumerate(calls):
            args, kwargs = conn.request.call_args
            self.assertEqual(args, ("POST", "/open-apis" + expected[i]))
            self.assertFalse(conn.auto_open)
            self.assertEqual(kwargs["headers"]["Host"], "open.feishu.cn")
            if not i:
                self.assertNotIn("Authorization", kwargs["headers"])
                self.assertEqual(json.loads(kwargs["body"]), {k: data[k] for k in ("app_id", "app_secret")})
            else:
                self.assertNotIn(b"private-test", kwargs["body"])
                self.assertEqual(kwargs["headers"]["Authorization"], "Bearer synthetic-token-fixture")
        values = json.loads(calls[-1].request.call_args.kwargs["body"])["valueRanges"][0]
        self.assertEqual(values["range"], "tab1!A1:AA2")
        self.assertTrue(values["values"][1][4].startswith("'="))
        self.assertEqual(values["values"][1][-2], "https://example.invalid/work")

    async def test_new_bitable_only_no_overwrite_or_grants(self):
        self.seed()
        data = await self.prepare_sync("bitable", "sentiment")
        calls = self.fake_feishu([self.auth_ok(), (200, {"code": 0, "data": {"table_id": "demoTable"}}),
                                  (200, {"code": 0, "data": {"records": [{"record_id": "row1"}]}})])
        response = await self.sync_request("send", data)
        self.assertEqual(response.status_code, 200)
        self.check_redaction(response)
        self.assertEqual(len(calls), 3)
        self.assertTrue(calls[1].request.call_args.args[1].endswith("/tables"))
        self.assertTrue(calls[2].request.call_args.args[1].endswith("/demoTable/records/batch_create"))
        fields = json.loads(calls[2].request.call_args.kwargs["body"])["records"][0]["fields"]
        self.assertEqual(fields["作者"], "'+作者")
        self.assertEqual(fields["原帖链接"], "https://example.invalid/item")

    async def test_consent_payload_origin_and_local_mode_are_mandatory(self):
        self.seed()
        data = await self.prepare_sync()
        for field in ("confirmed", "ticket", "app_id", "app_secret"):
            response = await self.sync_request("send", {k: v for k, v in data.items() if k != field})
            self.assertEqual(response.status_code, 400)
            self.check_redaction(response)
        for update in ({"confirmed": False}, {"confirmed": 1}, {"confirmed": "true"}, {"app_id": []},
                       {"app_secret": {}}, {"app_secret": "private-test" * 1000}, {"extra": "private-test"}):
            response = await self.sync_request("send", {**data, **update})
            self.assertIn(response.status_code, (400, 403, 413))
            self.check_redaction(response)
        self.assertEqual((await self.sync_request("preview", data)).status_code, 400)
        self.assertEqual((await self.sync_request("send", data, "https://example.invalid")).status_code, 403)
        with patch.dict(os.environ, PRISM_LOCAL_STUDIO="0"):
            self.assertEqual((await self.sync_request("send", data)).status_code, 404)
        self.connect.assert_not_called()

    async def test_refuse_untrusted_or_mismatched_document_and_stale_content(self):
        self.seed()
        for dest in ("http://example.feishu.cn/sheets/DocFixture", "https://feishu.cn.example.invalid/sheets/DocFixture",
                     "https://example.feishu.cn/base/DocFixture", "https://example.feishu.cn/sheets/DocFixture?token=foo",
                     "https://example.feishu.cn/sheets/DocFixture/../another", "https://127.0.0.1/sheets/DocFixture"):
            res = await self.sync_request("preview", {**self.choice(), "destination": dest})
            self.assertEqual(res.status_code, 400)
        for change in ({"destination": "https://example.feishu.cn/sheets/DocFixtureB"}, {"rows": 2},
                       {"dataset": "accounts"}, {"workspace_id": "ws-02"}, self.choice("bitable")):
            data = await self.prepare_sync()
            response = await self.sync_request("send", {**data, **change})
            self.assertEqual(response.status_code, 409)
            self.check_redaction(response)
        data = await self.prepare_sync()
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("UPDATE official_media_works SET views = 999")
        self.assertEqual((await self.sync_request("send", data)).status_code, 409)
        with patch.object(manual, "_TTL", -1):
            data = await self.prepare_sync()
        self.assertEqual((await self.sync_request("send", data)).status_code, 409)
        self.connect.assert_not_called()

    async def test_reject_redirects_partial_receipts_and_timeouts_without_retry(self):
        self.seed()
        cases = [
            ("sheet", [(307, self.auth_ok()[1])], "authentication"),
            ("sheet", [(200, {"code": 100, "msg": "private-test"})], "authentication"),
            ("sheet", [self.auth_ok(), self.sheet_ok(), (200, {"code": 0, "data": {}})], "unverified"),
            ("sheet", [self.auth_ok(), self.sheet_ok(), (200, {"code": 0, "data": {
                "totalUpdatedRows": 1, "totalUpdatedColumns": 27}})], "unverified"),
            ("bitable", [self.auth_ok(), (200, {"code": 0, "data": {"table_id": "../auth"}})], "unverified"),
            ("bitable", [self.auth_ok(), (200, {"code": 0, "data": {"table_id": "demo"}}),
                         (200, {"code": 0, "data": {"records": []}})], "unverified"),
        ]
        for kind, replies, reason in cases:
            data = await self.prepare_sync(kind)
            requests = self.fake_feishu(replies)
            res = await self.sync_request("send", data)
            self.assertEqual(res.status_code, 502)
            self.assertEqual(res.json()["error"], reason)
            self.check_redaction(res)
            self.assertEqual((await self.sync_request("send", data)).status_code, 409)
            self.assertEqual(len(requests), len(replies))
        data = await self.prepare_sync()
        self.fake_feishu([self.auth_ok(), self.sheet_ok()])
        self.connect.side_effect = [unittest.mock.MagicMock(), TimeoutError("private-test")]
        result = await self.sync_request("send", data)
        self.assertEqual(result.json()["error"], "unverified")
        self.check_redaction(result)

    async def test_transport_rejects_unapproved_methods_hosts_and_paths(self):
        for method, url in (("POST", "https://evil.invalid/auth/v3/tenant_access_token/internal"),
                            ("GET", manual._API + "/auth/v3/tenant_access_token/internal"),
                            ("POST", manual._API + "/bitable/v1/apps/aa/tables/bb/records/batch_delete"),
                            ("POST", manual._API + "/drive/v1/permissions/abc/members")):
            with self.assertRaises(ValueError):
                await manual._FeishuOnly().request(method, url, headers={}, json={})
        self.connect.assert_not_called()

    async def test_multiple_batches_include_one_header_and_require_distinct_receipts(self):
        self.seed()
        with closing(sqlite3.connect(self.db)) as db, db:
            db.executemany("""INSERT INTO official_media_works(platform, public_account_id, account_name,
                work_id, title, views, updated_at) VALUES ('douyin','fixture-account','剪辑组',?,'测试',7,'2026-01-05')""",
                           [(f"fixture-{i}",) for i in range(500)])
        data = await self.prepare_sync(count=501)
        replies = [self.auth_ok(), self.sheet_ok()]
        for count in (500, 2):
            replies.append((200, {"code": 0, "data": {"totalUpdatedRows": count, "totalUpdatedColumns": 27}}))
        requests = self.fake_feishu(replies)
        res = await self.sync_request("send", data)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["data"]["rows"], 501)
        batches = [json.loads(c.request.call_args.kwargs["body"])["valueRanges"][0] for c in requests[2:]]
        self.assertEqual([b["range"] for b in batches], ["tab1!A1:AA500", "tab1!A501:AA502"])
        self.assertEqual(batches[0]["values"][0][0], "作品ID")
        self.assertEqual(len({r[0] for b in batches for r in b["values"]}), 502)
        data = await self.prepare_sync("bitable", count=501)
        receipts = [{"record_id": f"record{i}"} for i in range(500)]
        self.fake_feishu([self.auth_ok(), (200, {"code": 0, "data": {"table_id": "demoTable"}}),
                          (200, {"code": 0, "data": {"records": receipts}}),
                          (200, {"code": 0, "data": {"records": receipts[:1]}})])
        res = await self.sync_request("send", data)
        self.assertEqual(res.status_code, 502)
        self.assertEqual(res.json()["error"], "unverified")
