"""Read-only probes for GameOps runtime dependencies, no account or URL data."""
import asyncio
import os

import httpx


async def runtime_status():
    from .gameops import request_gameops
    from .persona_proxy_gateway import _online
    from .studio_model import status

    from .studio_queue import worker_ready as queue

    async def probe(action):
        try:
            return bool(await asyncio.wait_for(action, timeout=5))
        except Exception:
            return False

    async with httpx.AsyncClient(timeout=3, trust_env=False, follow_redirects=False) as client:
        async def http(port, path, valid):
            result = await client.get(f"http://127.0.0.1:{port}{path}")
            return result.status_code == 200 and valid(result.json())

        async def engine():
            return (await request_gameops("state")).get("local") is True

        async def model():
            return (await status())["ready"]

        checks = {
            "render": engine(),
            "gateway": asyncio.to_thread(_online),
            "login": http(17734, "/health", lambda d: d.get("service") == "automation-worker" and d.get("status") == "ok"),
            "hermes": http(9119, "/api/health", lambda d: d.get("ok") and d.get("version")),
            "model": model(),
            "persona": http(8787, "/api/health", lambda d: d.get("ok") and d.get("version")),
            "persona_ui": http(5173, "/api/health", lambda d: d.get("component") == "dashboard"),
        }
        if os.environ.get("PRISM_STUDIO_QUEUE") == "1":
            checks["queue"] = asyncio.to_thread(queue)
        results = await asyncio.gather(*(probe(action) for action in checks.values()))
        return {"local": True, "services": {"queue": False, **dict(zip(checks, results))}}
