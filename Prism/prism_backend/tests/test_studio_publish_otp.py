"""Isolated local verification tests. No live browser, network, SMS or Redis."""
import asyncio
import importlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI
import httpx

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
from platforms.verification_studio import StudioVerificationManager
from platforms.verification import open_request


class LocalVerificationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.folder = tempfile.TemporaryDirectory(prefix="otp-")
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name).resolve()
        self.env = patch.dict(os.environ, PRISM_LOCAL_STUDIO="1", PRISM_WORKSPACE="ws-01",
                              PRISM_RUNTIME_DATA_DIR=str(self.root),
                              PRISM_DATA_DIR=str(self.root / "workspaces" / "ws-01"))
        self.env.start()
        self.addCleanup(self.env.stop)
        self.worker = StudioVerificationManager()
        self.api = StudioVerificationManager()
        self.router = importlib.import_module("fastapi_app.api.v1.verification.router")
        manager = patch.object(self.router, "verification_manager", self.api)
        manager.start()
        self.addCleanup(manager.stop)
        app = FastAPI()
        app.include_router(self.router.router)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)
        self.event = self.worker.request_verification("private-cookie-path", 3, "private-prompt", 8,
                                                      account="private-account", task_id="test-task")
        self.ref = self.event["id"]
        self.sample = "02" * 4

    async def post(self, action, **payload):
        return await self.client.post("/verification/" + action, json={"account_id": self.ref, **payload})

    async def test_pending_omits_secrets_and_does_not_notify(self):
        with patch.dict(sys.modules, {"fastapi_app.services.feishu_project": None}):
            response = await self.client.get("/verification/otp-events")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["cache-control"], "no-store")
            event, = response.json()["events"]
            self.assertEqual(event["id"], self.ref)
            self.assertEqual(event["task_id"], "test-task")
            self.assertTrue(event["can_cancel"])
            self.assertNotIn("private-", response.text)
            self.assertNotIn("public_key", response.text)
            self.assertNotIn("reply", response.text)
            self.assertNotIn(b"private-", self.api.path.read_bytes())
            self.assertEqual((await self.post("callback", code=self.sample)).status_code, 403)

    async def test_invalid_input_is_not_echoed_or_consumed(self):
        for value in ["private-prompt", "０" * 8, self.sample[:4], 9999, None]:
            response = await self.post("submit-code", code=value)
            self.assertIn(response.status_code, (400, 422))
            self.assertNotIn(str(value), response.text)
        self.assertEqual(len(self.api.get_pending_events()), 1)

    async def test_concurrent_submission_and_claim_only_once(self):
        replies = await asyncio.gather(*(self.post("submit-code", code=self.sample) for _ in range(8)))
        self.assertEqual(sum(res.status_code == 200 for res in replies), 1)
        self.assertTrue(all(self.sample not in res.text for res in replies))
        self.assertNotIn(self.sample.encode(), self.api.path.read_bytes())
        self.assertEqual(self.api.get_pending_events(), [])
        self.assertFalse(self.api.update_event(self.event))
        self.assertEqual((await self.post("cancel")).status_code, 409)
        results = await asyncio.gather(*(self.worker.wait_for_code(self.ref, 1) for _ in range(2)))
        self.assertEqual(results.count(self.sample), 1)
        self.assertEqual(results.count(None), 1)
        self.assertFalse(self.api.submit_code(self.ref, self.sample))

    async def test_another_process_can_submit_without_redis(self):
        code = """
import sys
sys.path.insert(0, sys.argv[1])
from platforms.verification import verification_manager as m
assert m.local_only
event, = m.get_pending_events()
assert m.submit_code(event['id'], '02' * 4)
"""
        child = await asyncio.to_thread(subprocess.run, [sys.executable, "-B", "-I", "-c", code, str(BACKEND)],
                                        capture_output=True, timeout=20, cwd=self.root)
        self.assertEqual(child.returncode, 0)
        self.assertTrue(await self.worker.wait_for_code(self.ref, 1) == self.sample)

    async def test_workspace_isolation(self):
        with patch.dict(os.environ, PRISM_WORKSPACE="ws-02"):
            with self.assertRaises(ValueError):
                StudioVerificationManager()
            with patch.dict(os.environ, PRISM_DATA_DIR=str(self.root / "workspaces" / "ws-02")):
                other = StudioVerificationManager()
                self.assertEqual(other.get_pending_events(), [])
                self.assertFalse(other.submit_code(self.ref, self.sample))
                self.assertFalse(other.cancel(self.ref))
                self.assertFalse(other.request_resend(self.ref))
        self.assertEqual(len(self.worker.get_pending_events()), 1)

    async def test_cancel_releases_waiter_and_never_reopens(self):
        waiting = asyncio.create_task(self.worker.wait_for_code(self.ref, timeout=10))
        await asyncio.sleep(0.05)
        self.assertEqual((await self.post("cancel")).status_code, 200)
        self.assertIsNone(await asyncio.wait_for(waiting, timeout=2))
        self.assertEqual((await self.post("cancel")).status_code, 409)
        self.assertFalse(self.worker.update_event(self.event))
        self.assertFalse(self.api.submit_code(self.ref, self.sample))
        self.assertEqual(self.api.get_pending_events(), [])

    async def test_wait_timeout_and_cancelled_task_cleanup(self):
        self.assertIsNone(await self.worker.wait_for_code(self.ref, timeout=0.01))
        self.assertFalse(self.api.submit_code(self.ref, self.sample))
        ref = self.worker.request_verification("test", 1)["id"]
        waiting = asyncio.create_task(self.worker.wait_for_code(ref))
        await asyncio.sleep(0.05)
        waiting.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await waiting
        self.assertEqual(self.worker.get_pending_events(), [])

    async def test_expiry_removes_pending_and_unclaimed_replies(self):
        second = self.worker.request_verification("test", 1, code_length=8)
        self.assertTrue(self.api.submit_code(second["id"], self.sample))
        with patch("platforms.verification_studio.time.time", return_value=second["expires_at"] + 1):
            self.assertEqual(self.worker.get_pending_events(), [])
            self.assertFalse(self.api.submit_code(self.ref, self.sample))
            self.assertIsNone(await self.worker.wait_for_code(second["id"], 1))
        self.assertEqual(self.api.get_pending_events(), [])

    async def test_resend_requires_support_and_respects_cooldown(self):
        self.assertEqual((await self.post("resend-code")).status_code, 409)
        self.assertTrue(self.worker.update_event(dict(self.event, can_resend=True)))
        self.assertEqual((await self.post("resend-code")).status_code, 200)
        self.assertEqual((await self.post("resend-code")).status_code, 429)
        callback = AsyncMock(side_effect=lambda: self.api.cancel(self.ref))
        self.assertIsNone(await self.worker.wait_for_code(self.ref, 2, on_resend=callback))
        callback.assert_awaited_once()

    async def test_cancel_during_creation_removes_late_request(self):
        self.worker.cleanup_queue(self.ref)
        entered, resume = threading.Event(), threading.Event()
        original = self.worker.request_verification

        def delayed(*args):
            entered.set()
            resume.wait(2)
            return original(*args)

        with patch.object(self.worker, "request_verification", delayed):
            pending = asyncio.create_task(open_request(self.worker, "test", 3))
            self.assertTrue(await asyncio.to_thread(entered.wait, 1))
            pending.cancel()
            resume.set()
            with self.assertRaises(asyncio.CancelledError):
                await pending
        self.assertEqual(self.api.get_pending_events(), [])

    async def _simulate_browser(self, outcome):
        from platforms import publish_verification as pv
        trigger = Mock(count=AsyncMock(return_value=0))
        button = Mock(is_visible=AsyncMock(return_value=True), is_enabled=AsyncMock(return_value=True),
                      click=AsyncMock())
        buttons = Mock(count=AsyncMock(return_value=1), nth=Mock(return_value=button))
        scope = Mock(count=AsyncMock(return_value=1), inner_text=AsyncMock(return_value="已发送"),
                     get_by_text=Mock(return_value=trigger), screenshot=AsyncMock())
        scope.locator.return_value.or_.return_value = buttons
        field = Mock(locator=Mock(return_value=scope), get_attribute=AsyncMock(return_value="8"),
                     fill=AsyncMock(), wait_for=AsyncMock())
        page = Mock(is_closed=Mock(return_value=False), _prism_verification_error=None)
        if outcome == "unconfirmed":
            field.wait_for.side_effect = RuntimeError("private-platform-failure")
        self.worker.cleanup_queue(self.ref)
        with patch("platforms.verification.verification_manager", self.worker), \
                patch.object(pv, "code_input", AsyncMock(return_value=field)):
            waiting = asyncio.create_task(pv.verify_page(page, {"platform": 2}))
            for _ in range(100):
                events = self.api.get_pending_events()
                if events:
                    break
                await asyncio.sleep(0.01)
            self.assertEqual(len(events), 1)
            self.ref = events[0]["id"]
            if outcome == "cancel":
                self.assertEqual((await self.post("cancel")).status_code, 200)
                self.assertFalse(await asyncio.wait_for(waiting, 2))
                self.assertFalse(await pv.verify_page(page, {"platform": 2}))
                field.fill.assert_not_awaited()
                button.click.assert_not_awaited()
            else:
                self.assertEqual((await self.post("submit-code", code=self.sample)).status_code, 200)
                if outcome == "unconfirmed":
                    with self.assertRaises(RuntimeError) as raised:
                        await asyncio.wait_for(waiting, 2)
                    self.assertNotIn("private-platform-failure", str(raised.exception))
                    self.assertIsNot(page._prism_publish_verified, True)
                else:
                    self.assertTrue(await asyncio.wait_for(waiting, 2))
                    self.assertTrue(page._prism_publish_verified)
                self.assertTrue(field.fill.await_args.args[0] == self.sample)
                button.click.assert_awaited_once()
                field.wait_for.assert_awaited_once_with(state="hidden", timeout=15000)
            scope.screenshot.assert_not_awaited()
            self.assertEqual(self.api.get_pending_events(), [])

    async def test_browser_cancellation_does_not_capture_or_request_again(self):
        await self._simulate_browser("cancel")

    async def test_browser_must_confirm_before_continuing(self):
        await self._simulate_browser("confirmed")

    async def test_browser_failure_sanitized_and_not_confirmed(self):
        await self._simulate_browser("unconfirmed")
