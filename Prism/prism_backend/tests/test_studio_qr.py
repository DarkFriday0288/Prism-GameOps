"""Browser login regressions using only synthetic images, never platform data."""
import asyncio
import base64
import io
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import qrcode
from PIL import Image
from fastapi import HTTPException
import pytest

from app_new.platforms import douyin_qr
from automation_worker import remote_login


def png(image):
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()


def test_reject_landing_graphic_and_square_placeholders():
    assert not douyin_qr.has_qr_geometry(png(Image.new("RGB", (800, 629))))
    assert not douyin_qr.has_qr_geometry(png(Image.new("RGB", (512, 512))))
    assert not douyin_qr.has_qr_geometry("data:image/png;base64,broken")
    assert douyin_qr.has_qr_geometry(png(qrcode.make("offline prism test")))


def test_wait_for_actual_qr_and_validate_refresh():
    async def run():
        code = png(qrcode.make("offline prism test"))
        guide = png(Image.new("RGB", (800, 629)))
        frame = SimpleNamespace(evaluate=AsyncMock(side_effect=[[guide], [code], [guide, code]]))
        page = SimpleNamespace(frames=[frame], is_closed=lambda: False, reload=AsyncMock(), url="about:blank")
        assert await douyin_qr.wait_for_qr(page, timeout=3) == code
        session = {"platform": "douyin", "adapter": SimpleNamespace(page=page)}
        refreshed = await remote_login.refresh_qrcode(session, "fixture")
        assert refreshed["session_id"] == "fixture"
        assert refreshed["qr_image"] == code
        page.reload.assert_awaited_once()
    asyncio.run(run())


def test_unavailable_worker_returns_actionable_local_error(monkeypatch):
    from fastapi_app.api.v1.auth import router as auth
    from automation_worker import client
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "1")
    worker = SimpleNamespace(health_info=AsyncMock(side_effect=OSError("unavailable")), generate_qrcode=AsyncMock())
    with patch.object(client, "get_worker_client", return_value=worker):
        with pytest.raises(HTTPException) as caught:
            asyncio.run(auth.generate_qrcode(auth.PlatformType.DOUYIN, "fixture", "creator", None, True))
    assert caught.value.status_code == 503 and "prism.cmd" in caught.value.detail
    worker.generate_qrcode.assert_not_awaited()
