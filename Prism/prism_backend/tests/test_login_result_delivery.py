import asyncio
from contextlib import closing, contextmanager, ExitStack
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from automation_worker import worker
from app_new.platforms.base import LoginResult, LoginStatus, UserInfo
from app_new.platforms.douyin import DouyinAdapter
from fastapi_app.api.v1.auth import router as auth
from fastapi_app.api.v1.auth.schemas import LoginStatusResponse


@contextmanager
def isolated_qr():
    # CookieManager's sqlite context managers commit without closing on Windows.
    real_connect = sqlite3.connect
    def connect(path, *args, **kwargs):
        if Path(path).resolve() != Path(tmp, "db/cookie_store.db").resolve():
            raise AssertionError("Unexpected database")
        return handles.enter_context(closing(real_connect(path, *args, **kwargs)))

    with tempfile.TemporaryDirectory() as tmp, ExitStack() as handles, patch.multiple(
        auth.settings, DATA_DIR=tmp, DATABASE_PATH=str(Path(tmp) / "db/database.db"),
        COOKIE_DB_PATH=str(Path(tmp) / "db/cookie_store.db"), COOKIE_FILES_DIR=str(Path(tmp) / "cookiesFile"),
    ), patch.dict(auth.login_sessions, clear=True), patch.dict(auth._douyin_qr_receipts, clear=True), \
            patch.object(sqlite3, "connect", connect):
        from myUtils import cookie_manager as store
        with patch.object(store.CookieManager, "_migrate_legacy_json"):
            manager = store.CookieManager()
        client = Mock()
        client.poll_status = AsyncMock(return_value={
            "status": "confirmed", "message": "private-worker-message",
            "cookies": {"sessionid": "fixture"}, "full_state": {"cookies": [], "origins": []},
            "user_info": {"user_id": "fixture-user", "name": "Fixture", "avatar": "fixture-avatar"},
        })
        auth.login_sessions["qr-test"] = {
            "platform": auth.PlatformType.DOUYIN, "account_id": "first",
            "workspace_db": str(Path(auth.settings.DATABASE_PATH).resolve()),
        }
        with patch.object(store, "cookie_manager", manager), \
                patch("automation_worker.client.get_worker_client", return_value=client):
            yield manager, client


class DeliveryTests(unittest.TestCase):
    def test_studio_browser_receipts_follow_verified_storage_for_each_platform(self):
        async def scenario():
            platforms = {
                auth.PlatformType.BILIBILI: "bilibili",
                auth.PlatformType.XIAOHONGSHU: "xiaohongshu",
                auth.PlatformType.KUAISHOU: "kuaishou",
                auth.PlatformType.TENCENT: "channels",
                auth.PlatformType.TIKTOK: "tiktok",
                auth.PlatformType.YOUTUBE: "youtube",
            }
            for platform, stored_name in platforms.items():
                with self.subTest(platform=stored_name), isolated_qr() as (manager, client), \
                        patch.dict(auth.os.environ, PRISM_LOCAL_STUDIO="1"), \
                        patch.object(manager, "_enrich_with_fast_validator"):
                    auth.login_sessions["qr-test"]["platform"] = platform
                    uid = "fixture@finder" if stored_name == "channels" else "fixture-user"
                    private = [{"name": "session", "value": "test-state"}]
                    client.poll_status.return_value = {
                        "status": "confirmed", "message": "private-message",
                        "data": {"user_info": {"user_id": uid, "name": "Fixture", "avatar": "test-avatar"},
                                 "cookies": private, "full_state": {"cookies": private, "origins": []}}}
                    result = await auth.poll_login_status("qr-test")
                    self.assertEqual(result.data, {"binding_saved": True})
                    self.assertEqual(result.message, "登录成功")
                    self.assertNotIn("qr-test", auth.login_sessions)
                    record = manager.get_account_by_user_id(uid, stored_name)
                    state = record["cookie"]
                    self.assertEqual(state.get("cookie_info", state)["cookies"], private)
                    self.assertEqual(await auth.poll_login_status("qr-test"), result)
                    client.poll_status.assert_awaited_once()
                    with patch.object(auth.settings, "WORKSPACE_ID", "other"):
                        with self.assertRaises(auth.HTTPException) as err:
                            await auth.poll_login_status("qr-test")
                        self.assertEqual(err.exception.status_code, 409)
        asyncio.run(scenario())

    def test_studio_fails_closed_if_browser_state_or_binding_not_confirmed(self):
        async def scenario():
            with isolated_qr() as (manager, client), patch.dict(auth.os.environ, PRISM_LOCAL_STUDIO="1"):
                auth.login_sessions["qr-test"]["platform"] = auth.PlatformType.KUAISHOU
                client.poll_status.return_value["cookies"] = {}
                with self.assertRaises(auth.HTTPException):
                    await auth.poll_login_status("qr-test")
                self.assertFalse(auth._douyin_qr_receipts)
                self.assertIsNone(manager.get_account_by_id("first"))
                client.poll_status.return_value["cookies"] = {"session": "test-state"}
                with patch.object(manager, "add_account", side_effect=RuntimeError("private-save-error")), \
                        patch.object(auth, "_ensure_account_persisted"):
                    with self.assertRaises(auth.HTTPException) as err:
                        await auth.poll_login_status("qr-test")
                    self.assertNotIn("private", err.exception.detail)
                    self.assertFalse(auth._douyin_qr_receipts)
                    self.assertIn("qr-test", auth.login_sessions)
                self.assertEqual((await auth.poll_login_status("qr-test")).data, {"binding_saved": True})
        asyncio.run(scenario())

    def test_studio_uses_existing_browser_for_bilibili_without_tv_request(self):
        async def scenario():
            with isolated_qr() as (_, client), patch.dict(auth.os.environ, PRISM_LOCAL_STUDIO="1"), \
                    patch("uploader.bilibili_uploader.tv_qr_login.request_auth_code", new_callable=AsyncMock) as tv:
                client.health_info = AsyncMock(return_value={"service": "automation-worker", "status": "ok"})
                client.generate_qrcode = AsyncMock(return_value={
                    "session_id": "bili-fixture", "qr_image": "mock-image", "expires_in": 180,
                })
                result = await auth.generate_qrcode(platform=auth.PlatformType.BILIBILI, account_id="test",
                                                     session_id=None, login_role="creator", headless=True)
                self.assertEqual(result.qr_id, "bili-fixture")
                self.assertEqual(client.generate_qrcode.await_args.kwargs["mode"], "browser")
                tv.assert_not_awaited()
        asyncio.run(scenario())

    def test_studio_refresh_requires_matching_workspace_and_session(self):
        async def scenario():
            with isolated_qr() as (_, client), patch.dict(auth.os.environ, PRISM_LOCAL_STUDIO="1"):
                auth.login_sessions["qr-test"]["platform"] = auth.PlatformType.XIAOHONGSHU
                client.health_info = AsyncMock(return_value={"service": "automation-worker", "status": "ok"})
                client.generate_qrcode = AsyncMock(return_value={"session_id": "qr-test", "qr_image": "mock-image"})
                params = dict(platform=auth.PlatformType.XIAOHONGSHU, account_id="first",
                              login_role="creator", session_id="qr-test", headless=True)
                with patch.object(auth.settings, "DATABASE_PATH", "other-workspace"):
                    with self.assertRaises(auth.HTTPException) as error:
                        await auth.generate_qrcode(**params)
                    self.assertEqual(error.exception.status_code, 404)
                    client.generate_qrcode.assert_not_awaited()
                refreshed = await auth.generate_qrcode(**params)
                self.assertEqual(refreshed.qr_id, "qr-test")
                self.assertEqual(client.generate_qrcode.await_args.kwargs["session_id"], "qr-test")
                client.generate_qrcode.side_effect = RuntimeError("private-worker-failure")
                with self.assertRaises(auth.HTTPException) as error:
                    await auth.generate_qrcode(**params)
                self.assertEqual(error.exception.status_code, 502)
                self.assertNotIn("private", str(error.exception.detail))
        asyncio.run(scenario())

    def test_weibo_local_browser_rejects_visitor_session(self):
        from fastapi_app.api.v1.auth import browser_login as browser

        async def scenario():
            with isolated_qr() as (manager, _), patch.dict(auth.os.environ, PRISM_LOCAL_STUDIO="1"), \
                    patch.dict(browser._tasks, clear=True), \
                    patch("fastapi_app.services.browser_runtime.resolve_browser_backend", return_value="patchright"), \
                    patch("fastapi_app.services.browser_backend.get_browser_backend") as backend, \
                    patch.object(browser, "_BROWSER_LOGIN_TIMEOUT_SECONDS", 1), \
                    patch.object(browser.asyncio, "sleep", new_callable=AsyncMock):
                session = Mock()
                session.page.url = "https://weibo.com/"
                session.page.goto = AsyncMock()
                session.page.is_closed.return_value = False
                session.context.cookies = AsyncMock(return_value=[{"name": "SUB", "value": "_2Ak-test-only"}])
                session.context.storage_state = AsyncMock()
                backend.return_value.start = AsyncMock(return_value=session)
                backend.return_value.stop = AsyncMock()
                sid = (await browser.browser_login_start("weibo", "test-weibo"))["login_id"]
                await browser._tasks[sid]["task"]
                result = await browser.browser_login_status(sid)
                self.assertEqual(result["status"], "failed")
                self.assertNotIn("account_file", result)
                session.context.storage_state.assert_not_awaited()
                self.assertIsNone(manager.get_account_by_id("test-weibo"))
        asyncio.run(scenario())

    def test_weibo_local_browser_saves_before_replaying_sanitized_receipt(self):
        from fastapi_app.api.v1.auth import browser_login as browser

        async def scenario():
            with isolated_qr() as (manager, _), patch.dict(auth.os.environ, PRISM_LOCAL_STUDIO="1"), \
                    patch.dict(browser._tasks, clear=True), \
                    patch("fastapi_app.services.browser_runtime.resolve_browser_backend", return_value="patchright"), \
                    patch("fastapi_app.services.browser_backend.get_browser_backend") as backend, \
                    patch.object(browser, "_read_weibo_user_profile", new_callable=AsyncMock) as profile:
                session = Mock()
                session.page.url = "https://weibo.com/"
                session.page.goto = AsyncMock()
                session.page.wait_for_timeout = AsyncMock()
                session.page.is_closed.return_value = False
                cookies = [{"name": "SUB", "value": "test-only", "domain": ".weibo.com"}]
                session.context.cookies = AsyncMock(return_value=cookies)
                session.context.storage_state = AsyncMock(return_value={"cookies": cookies, "origins": []})
                backend.return_value.start = AsyncMock(return_value=session)
                backend.return_value.stop = AsyncMock()
                profile.return_value = {"uid": "fixture-user", "name": "Fixture", "avatar": "test-avatar"}
                start = await browser.browser_login_start("weibo", "test-weibo")
                self.assertNotIn("account_file", start)
                sid = start["login_id"]
                await browser._tasks[sid]["task"]
                self.assertFalse(backend.return_value.start.await_args.kwargs["headless"])
                backend.return_value.stop.assert_awaited_once()
                result = await browser.browser_login_status(sid)
                self.assertTrue(result["binding_saved"])
                self.assertNotIn("result", result)
                self.assertNotIn("account_file", result)
                self.assertEqual(result, await browser.browser_login_status(sid))
                self.assertEqual(manager.get_account_by_id("test-weibo")["cookie"]["cookies"], cookies)
                with patch.object(auth.settings, "WORKSPACE_ID", "other"):
                    with self.assertRaises(auth.HTTPException):
                        await browser.browser_login_status(sid)
                    with self.assertRaises(auth.HTTPException):
                        await browser.browser_login_cancel(sid)
                await browser.browser_login_cancel(sid)
                self.assertNotIn(sid, browser._tasks)
        asyncio.run(scenario())

    def test_qr_receipt_is_redacted_scoped_and_expires(self):
        async def scenario():
            with isolated_qr() as (manager, client), patch.object(auth, "time") as clock:
                clock.monotonic.return_value = 100
                first = await auth.poll_login_status("qr-test")
                self.assertEqual(first.data, {"binding_saved": True})
                self.assertNotIn("private-worker-message", first.message)
                self.assertNotIn("qr-test", auth.login_sessions)
                self.assertEqual(manager.get_account_by_id("first")["user_id"], "fixture-user")
                self.assertEqual(await auth.poll_login_status("qr-test"), first)
                client.poll_status.assert_awaited_once()
                with patch.object(auth.settings, "WORKSPACE_ID", "other"):
                    with self.assertRaises(auth.HTTPException) as error:
                        await auth.poll_login_status("qr-test")
                    self.assertEqual(error.exception.status_code, 409)
                clock.monotonic.return_value += 121
                with self.assertRaises(auth.HTTPException) as error:
                    await auth.poll_login_status("qr-test")
                self.assertEqual(error.exception.status_code, 409)
                self.assertFalse(auth._douyin_qr_receipts)
        asyncio.run(scenario())

    def test_qr_failed_db_save_can_retry_and_reuse_existing_identity(self):
        async def scenario():
            with isolated_qr() as (manager, client):
                client.poll_status.return_value["user_info"].pop("user_id")
                client.enrich_account = AsyncMock(return_value={"user_id": "fixture-user"})
                with patch.object(manager, "add_account", side_effect=RuntimeError("private")), \
                        patch.object(auth, "_ensure_account_persisted"):
                    with self.assertRaises(auth.HTTPException) as error:
                        await auth.poll_login_status("qr-test")
                    self.assertEqual(error.exception.status_code, 500)
                    self.assertNotIn("private", error.exception.detail)
                    self.assertFalse(auth._douyin_qr_receipts)
                    self.assertIn("qr-test", auth.login_sessions)
                client.enrich_account.assert_awaited_once()
                with patch.object(manager, "add_account", side_effect=RuntimeError("private")):
                    self.assertEqual((await auth.poll_login_status("qr-test")).status, "confirmed")
                auth.login_sessions["qr-again"] = {"platform": auth.PlatformType.DOUYIN, "account_id": "second"}
                self.assertEqual((await auth.poll_login_status("qr-again")).status, "confirmed")
                self.assertEqual(manager.get_account_by_user_id("fixture-user", "douyin")["account_id"], "first")
                self.assertIsNone(manager.get_account_by_id("second"))
                auth.login_sessions["qr-other"] = {"platform": auth.PlatformType.DOUYIN, "account_id": "first"}
                client.poll_status.return_value["user_info"]["user_id"] = "other"
                with self.assertRaises(auth.HTTPException):
                    await auth.poll_login_status("qr-other")
                self.assertEqual(manager.get_account_by_id("first")["user_id"], "fixture-user")
        asyncio.run(scenario())

    def test_qr_rejects_workspace_change_before_polling_or_saving(self):
        async def scenario():
            with isolated_qr() as (manager, client):
                with patch.object(auth.settings, "DATABASE_PATH", "other.db"):
                    with self.assertRaises(auth.HTTPException) as error:
                        await auth.poll_login_status("qr-test")
                    self.assertEqual(error.exception.status_code, 409)
                    client.poll_status.assert_not_awaited()
                with patch.object(auth.settings, "COOKIE_DB_PATH", "other.db"):
                    with self.assertRaises(auth.HTTPException):
                        await auth.poll_login_status("qr-test")
                self.assertFalse(auth._douyin_qr_receipts)
                self.assertFalse(list(manager.cookies_dir.iterdir()))
        asyncio.run(scenario())

    def test_success_is_delivered_while_browser_cleanup_is_blocked(self):
        async def scenario():
            cleanup_finished = asyncio.Event()
            cleanup_started = asyncio.Event()
            class Adapter:
                polls = 0
                async def poll_status(self, sid):
                    self.polls += 1
                    return LoginResult(status=LoginStatus.CONFIRMED, cookies={"sessionid": "fixture"}, full_state={"cookies": []}, user_info=UserInfo(user_id="fixture-user"))
                async def cleanup_session(self, sid):
                    cleanup_started.set()
                    await cleanup_finished.wait()
            adapter = Adapter()
            session = {"adapter": adapter}
            worker.sessions["delivery-fixture"] = session
            try:
                first = await asyncio.wait_for(worker.poll_qrcode_status("delivery-fixture"), .5)
                await cleanup_started.wait()
                second = await worker.poll_qrcode_status("delivery-fixture")
                self.assertEqual(first["data"]["status"], "confirmed")
                self.assertEqual(second["data"]["full_state"], first["data"]["full_state"])
                self.assertEqual(adapter.polls, 1)
                self.assertFalse(session["terminal_cleanup_task"].done())
            finally:
                cleanup_finished.set()
                await session["terminal_cleanup_task"]
                worker.sessions.pop("delivery-fixture", None)
        asyncio.run(scenario())

    def test_adapter_does_not_remove_authenticated_browser_before_delivery(self):
        async def scenario():
            adapter = DouyinAdapter()
            page = AsyncMock()
            page.url = 'https://creator.douyin.com/creator-micro/home'
            page.get_by_text = Mock(return_value=Mock(count=AsyncMock(return_value=0)))
            context = AsyncMock()
            context.cookies.return_value = [{"name": "sessionid", "value": "fixture"}]
            context.storage_state.return_value = {"cookies": []}
            adapter._extract_user_info = AsyncMock(return_value=UserInfo(user_id="fixture-user"))
            adapter.cleanup_session = AsyncMock()
            session = {"page": page, "context": context}
            sync_identity = AsyncMock(side_effect=[False, True])
            with patch('app_new.platforms.douyin.douyin_session_manager.get_session', return_value=session), \
                    patch('app_new.platforms.douyin_sms.inspect_sms', AsyncMock(return_value=(None, None))), \
                    patch('utils.douyin_login_identity.poll_douyin_web_identity_sync', sync_identity):
                progress = await adapter.poll_status("fixture")
                self.assertEqual(progress.status, LoginStatus.SCANNED)
                adapter._extract_user_info.assert_not_awaited()
                sync_identity.assert_not_awaited()
                pending = await adapter.poll_status("fixture")
                self.assertEqual(pending.status, LoginStatus.SCANNED)
                adapter._extract_user_info.assert_not_awaited()
                adapter.cleanup_session.assert_not_awaited()
                result = await adapter.poll_status("fixture")
                self.assertEqual(sync_identity.await_count, 2)
            self.assertEqual(result.status, LoginStatus.CONFIRMED)
            adapter.cleanup_session.assert_not_awaited()
        asyncio.run(scenario())

    def test_overlapping_api_polls_persist_once(self):
        async def scenario():
            session = {}
            auth.login_sessions['delivery-public'] = session
            calls = []
            async def impl(sid, *, worker_result=None):
                self.assertIsNone(worker_result)
                calls.append(sid)
                await asyncio.sleep(.02)
                auth.login_sessions.pop(sid, None)
                return LoginStatusResponse(success=True, status='confirmed')
            try:
                with patch.object(auth, '_poll_login_status_impl', impl):
                    responses = await asyncio.gather(auth.poll_login_status('delivery-public'), auth.poll_login_status('delivery-public'))
                self.assertEqual(calls, ['delivery-public'])
                self.assertTrue(all(r.status == 'confirmed' for r in responses))
            finally:
                auth.login_sessions.pop('delivery-public', None)
        asyncio.run(scenario())

    def test_confirmed_result_reaches_account_persistence(self):
        async def scenario():
            auth.login_sessions['save-fixture'] = {"platform": auth.PlatformType.DOUYIN, "account_id": "save-fixture"}
            client = Mock()
            client.poll_status = AsyncMock(return_value={
                "status": "confirmed", "cookies": {"sessionid": "fixture"},
                "full_state": {"cookies": []},
                "user_info": {"user_id": "fixture-user", "name": "Fixture", "avatar": "fixture-avatar"},
            })
            save = AsyncMock()
            try:
                with patch('automation_worker.client.get_worker_client', return_value=client), patch.object(auth, '_save_douyin_login', save):
                    result = await auth.poll_login_status('save-fixture')
                self.assertEqual(result.status, 'confirmed')
                save.assert_awaited_once()
                self.assertEqual(save.call_args.args[1]['cookies'], {"sessionid": "fixture"})
                self.assertNotIn('save-fixture', auth.login_sessions)
            finally:
                auth.login_sessions.pop('save-fixture', None)
        asyncio.run(scenario())


if __name__ == '__main__':
    unittest.main()
