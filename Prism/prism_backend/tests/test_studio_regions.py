"""Persona 地区接口回归测试。使用内存中的账号、网关、锁和浏览器。"""
import sys
import unittest
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi import FastAPI

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi_app.services import browser_backend, persona_proxies, runtime_lock_service


class StudioRegionsTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        # CookieManager 在模块加载时就会打开账号库，因此在导入路由前替换。
        cls.enterClassContext(patch.dict(sys.modules, {
            "myUtils.cookie_manager": SimpleNamespace(cookie_manager=Mock()),
        }))
        cls.accounts = import_module("fastapi_app.api.v1.accounts.router")

    async def asyncSetUp(self):
        self.binding = {"persona_proxy": "jp", "persona_profile_id": "test-profile"}
        self.manager = Mock()
        self.manager.get_account_binding.return_value = self.binding

        def update(_account_id, **changes):
            self.binding.update(changes)
            return True

        self.manager.set_account_binding.side_effect = update
        self.enterContext(patch.object(self.accounts, "cookie_manager", self.manager))
        self.gateway = self.enterContext(patch.object(
            persona_proxies, "_load_gateway_state", return_value={"port_map": {"🇯🇵 测试": 8012}},
        ))
        app = FastAPI()
        app.include_router(self.accounts.router, prefix="/accounts")
        self.client = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test/accounts/test-account/",
        ))

    def payload(self, response):
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertTrue(body["success"])
        self.assertEqual(body["status"], "success")
        self.assertEqual(body["data"], body["result"])
        return body["result"]

    async def test_existing_binding_and_normalized_update(self):
        before = self.payload(await self.client.get("persona-proxy"))
        self.assertEqual(before["persona_proxy"], "jp")
        self.assertEqual(before["available"]["jp"]["current_port"], 8012)
        self.assertFalse(before["available"]["direct"]["has_proxy"])
        saved = self.payload(await self.client.put("persona-proxy", json={"region": " SG "}))
        self.assertTrue(saved["updated"])
        self.manager.set_account_binding.assert_called_once_with("test-account", persona_proxy="sg")
        after = self.payload(await self.client.get("persona-proxy"))
        self.assertEqual(after["persona_proxy"], "sg")
        self.assertFalse(after["available"]["sg"]["has_proxy"])
        self.assertEqual(self.binding["persona_profile_id"], "test-profile")

    async def test_legacy_default_and_invalid_region(self):
        self.binding.pop("persona_proxy")
        self.gateway.return_value = None
        before = self.payload(await self.client.get("persona-proxy"))
        self.assertEqual(before["persona_proxy"], "direct")
        self.assertFalse(before["available"]["jp"]["has_proxy"])
        invalid = await self.client.put("persona-proxy", json={"region": "unknown"})
        self.assertEqual(invalid.status_code, 400)
        self.manager.set_account_binding.assert_not_called()
        saved = self.payload(await self.client.put("persona-proxy", json={"region": "direct"}))
        self.assertEqual(saved["persona_proxy"], "direct")

    async def test_browser_start_uses_saved_region_and_current_port(self):
        lock = Mock()
        lock.acquire_or_raise.return_value = {
            "token": "test", "operation": "browser_start", "task_id": "test", "acquired_at": 0,
        }
        backend = SimpleNamespace(start=AsyncMock(return_value=SimpleNamespace()))
        self.enterContext(patch.object(runtime_lock_service, "get_runtime_lock_service", return_value=lock))
        self.enterContext(patch.object(runtime_lock_service, "LockHeartbeat"))
        self.enterContext(patch.object(browser_backend, "get_browser_backend", return_value=backend))
        self.enterContext(patch.object(self.accounts, "get_browser_runtime_snapshot", return_value={"generation": 1}))
        self.enterContext(patch.object(self.accounts, "resolve_browser_backend", return_value="persona"))
        self.enterContext(patch.object(self.accounts, "_ACTIVE_SESSIONS", {}))
        resp = await self.client.post("browser/start", json={"headless": True})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["result"]["proxy"]["region"], "jp")
        options = backend.start.await_args.kwargs
        self.assertEqual(options["proxy"], {"server": "http://127.0.0.1:8012", "country": "JP"})
        self.assertEqual(options["profile"], {
            "persona_profile_id": "test-profile", "locale": "ja-JP", "timezone_id": "Asia/Tokyo",
        })


if __name__ == "__main__":
    unittest.main()
