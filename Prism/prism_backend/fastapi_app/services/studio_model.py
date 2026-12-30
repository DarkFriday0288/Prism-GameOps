"""Shared local chat endpoint for the Prism editor and Hermes Dashboard."""
import os
from pathlib import Path
import re

import httpx


BASE = "http://127.0.0.1:17735/v1"
MODEL = "Qwen3-4B"


def local_chat_config():
    if os.environ.get("PRISM_LOCAL_STUDIO") != "1":
        return None
    root = Path(__file__).resolve().parents[4]
    key = root / ".cache/llm/inference.key"
    if not key.resolve().is_relative_to(root):
        return None
    try:
        token = key.read_text(encoding="ascii").strip()
    except (OSError, UnicodeError):
        return None
    if not re.fullmatch("[0-9a-f]{64}", token):
        return None
    return dict(service_type="chat", provider="openai_compatible", model_name=MODEL,
                base_url=BASE, api_key=token, extra_config={}, is_active=1, local=True)


async def status():
    config = local_chat_config()
    ready = False
    if config:
        try:
            async with httpx.AsyncClient(timeout=5, trust_env=False, follow_redirects=False) as client:
                result = await client.get(f"{BASE}/models", headers={"Authorization": "Bearer " + config["api_key"]})
                result.raise_for_status()
                ready = any(row["id"] == MODEL for row in result.json()["data"])
        except (httpx.HTTPError, ValueError, TypeError, KeyError):
            pass
    return {"model": MODEL, "ready": ready}
