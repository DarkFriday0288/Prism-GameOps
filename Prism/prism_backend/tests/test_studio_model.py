"""Exercise the loopback-only model path without reading any user's credentials."""
import asyncio
from importlib import import_module
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fastapi_app.services import studio_model as model


@pytest.fixture
def local(tmp_path, monkeypatch):
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "1")
    fake = tmp_path / "Prism/prism_backend/fastapi_app/services/studio_model.py"
    monkeypatch.setattr(model, "__file__", str(fake))
    key = tmp_path / ".cache/llm/inference.key"
    key.parent.mkdir(parents=True)
    return key


def test_missing_disabled_or_invalid_key(local, monkeypatch):
    assert model.local_chat_config() is None
    local.write_text("invalid")
    assert model.local_chat_config() is None
    local.write_text("a" * 64)
    config = model.local_chat_config()
    assert config["base_url"] == "http://127.0.0.1:17735/v1"
    assert config["model_name"] == "Qwen3-4B"
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "0")
    assert model.local_chat_config() is None


def test_status_returns_no_secret(local, monkeypatch):
    local.write_text("a" * 64)
    client = MagicMock()
    client.return_value.__aenter__.return_value.get = AsyncMock()
    result = MagicMock()
    result.json.return_value = {"data": [{"id": "Qwen3-4B"}]}
    client.return_value.__aenter__.return_value.get.return_value = result
    monkeypatch.setattr(model.httpx, "AsyncClient", client)
    assert asyncio.run(model.status()) == {"ready": True, "model": "Qwen3-4B"}
    assert client.call_args.kwargs["trust_env"] is False
    result.json.return_value = {"data": [{"id": "different"}]}
    assert asyncio.run(model.status())["ready"] is False


def test_editor_local_only_never_uses_configured_provider(local, monkeypatch):
    router = import_module("fastapi_app.api.v1.ai.router")
    monkeypatch.setattr(router, "get_ai_config", lambda *args: pytest.fail("used a remote provider"))
    create = AsyncMock()
    client = MagicMock()
    client.return_value.chat.completions.create = create
    client.return_value.close = AsyncMock()
    monkeypatch.setattr("openai.AsyncOpenAI", client)
    app = FastAPI()
    app.include_router(router.router)
    with TestClient(app) as browser:
        payload = dict(local_only=True, stream=False, structured_output=True, message="字幕")
        assert browser.post("/ai/chat", json=payload).status_code == 400
        local.write_text("a" * 64)
        create.return_value = MagicMock()
        create.return_value.choices[0].message.content = '{"title":"测试"}'
        reply = browser.post("/ai/chat", json=payload)
        assert reply.status_code == 200
        assert reply.json()["content"] == '{"title":"测试"}'
        assert create.call_args.kwargs["response_format"]["type"] == "json_object"
        assert "a"*64 not in reply.text
        create.side_effect = RuntimeError("a"*64)
        failure = browser.post("/ai/chat", json=payload)
        assert failure.status_code == 503 and "a"*64 not in failure.text
