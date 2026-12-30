"""Isolated Windows development entry point. Leaves normal Prism launchers unchanged."""
import os
from pathlib import Path
import sys

from fastapi_app.services.studio_subscription import permits


def configure() -> None:
    gameops = Path(__file__).resolve().parents[2]
    root = gameops / "data" / "prism" / "runtime"
    root.mkdir(exist_ok=True, parents=True)
    os.environ.update({
        "PRISM_LOCAL_STUDIO": "1",
        "PRISM_GAMEOPS_ENABLED": "1",
        "PRISM_RUNTIME_DATA_DIR": str(root),
        "PRISM_PERSONA_SOURCE": str(root.parent / "persona"),
        "PRISM_PROJECT_TEMP": "1",
        "PRISM_BACKEND_HOST": "127.0.0.1",
        "PRISM_BACKEND_PORT": "17732",
        "PRISM_FRONTEND_PORT": "17733",
        "AUTOMATION_WORKER_URL": "http://127.0.0.1:17734",
        "AUTOMATION_WORKER_HOST": "127.0.0.1",
        "AUTOMATION_WORKER_PORT": "17734",
        "PRISM_LOGIN_HEADLESS": "1",
        "DOUYIN_TIKTOK_API_ENABLED": "false",
        "PRISM_DOUYIN_LOGIN_MODE": "browser",
        "PRISM_PM2_MANAGES_HERMES_UI": "1",
        "PLAYWRIGHT_AUTO_INSTALL": "0",
        "PERSONA_ENABLED": "false",
        "DATABASE_URL": "",
        "NO_PROXY": "localhost,127.0.0.1",
    })
    # No inherited desktop credentials or remote transports in this profile.
    for key in list(os.environ):
        if key.upper().endswith(("_API_KEY", "_ACCESS_TOKEN", "_AUTH_TOKEN", "_PROXY")) and key.upper() != "NO_PROXY":
            del os.environ[key]
    # The stock router imports its optional readers even when external calls
    # are disabled. Prepare their shipped empty configs without touching .env.
    crawlers = Path(__file__).resolve().parent / "douyin_tiktok_api" / "crawlers"
    for example in crawlers.glob("*/*/config.example.yaml"):
        config = example.with_name("config.yaml")
        if not config.exists():
            with config.open("xb") as handle:
                handle.write(example.read_bytes())
    if os.environ.get("PRISM_STUDIO_QUEUE") == "1":
        from fastapi_app.services import studio_queue
        studio_queue.configure()
    else:
        # Fail closed if the private broker did not start. No desktop Redis fallback.
        os.environ.update(REDIS_URL="", CELERY_BROKER_URL="memory://",
                          CELERY_RESULT_BACKEND="cache+memory://")
    from fastapi_app.services import workspaces
    registry = workspaces.load_registry()
    ws = next((item for item in registry["workspaces"] if item["name"] == "GameOps" and not item.get("builtin")), None)
    if ws is None:
        ws = workspaces.create_workspace("GameOps", description="本机联调")
    wid = ws["id"]
    if not wid.startswith("ws-") or not wid[3:].isdigit():
        raise ValueError("Invalid local workspace")
    if registry.get("active") != wid:
        workspaces.set_active(wid)
    folder = workspaces.workspace_data_dir(wid)
    if not folder.resolve().is_relative_to(root.resolve()):
        raise ValueError("Unexpected workspace location")
    os.environ.update(PRISM_WORKSPACE=wid, PRISM_DATA_DIR=str(folder))
    os.environ["PATH"] = os.pathsep.join([
        str(gameops / "node_modules" / ("@" + tool + "-installer") / "win32-x64")
        for tool in ("ffmpeg", "ffprobe")
    ] + [os.environ.get("PATH", "")])


def offline_only(event, args):
    # Only the subscription downloader can scope one public DNS/TCP operation.
    if event not in {"socket.connect", "socket.getaddrinfo"}:
        return
    if permits(event, args):
        return
    host = args[0] if event == "socket.getaddrinfo" else args[1][0] if isinstance(args[1], tuple) else None
    if host not in {None, "", "localhost", "127.0.0.1", "::1", b"localhost", b"127.0.0.1", b"::1"}:
        raise PermissionError("External network disabled in Prism local studio")


def login_app():
    """Run Prism's native browser worker on its own Windows Proactor loop."""
    from fastapi import Request
    from fastapi.responses import JSONResponse
    from starlette.middleware.trustedhost import TrustedHostMiddleware
    from tools.project_browsers import default_executable, is_project_executable
    from loguru import logger

    chrome = default_executable("chromium")
    if not chrome or not is_project_executable(chrome["executablePath"]):
        raise RuntimeError("Missing Prism login browser. Restart with prism.cmd.")
    os.environ["LOCAL_CHROME_PATH"] = chrome["executablePath"]
    from automation_worker.worker import app

    # Native worker diagnostics may include login IDs, URLs and query parameters.
    # Keep only module, line and severity in this profile.
    logger.remove()
    logger.add(sys.stderr, level="WARNING", format="{time:HH:mm:ss} {level} {name}:{line}",
               backtrace=False, diagnose=False)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    @app.middleware("http")
    async def internal_only(request: Request, call_next):
        # The browser must use the API, never call the worker directly.
        if request.headers.get("origin") or request.headers.get("sec-fetch-site"):
            return JSONResponse(status_code=403, content={"detail": "仅供本机 Prism 后端调用"})
        if request.url.path.rstrip("/") == "/qrcode/generate" and request.query_params.get("mode", "browser") != "browser":
            return JSONResponse(status_code=400, content={"detail": "仅支持浏览器登录"})
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    return app


if __name__ == "__main__":
    sys.addaudithook(offline_only)
    if "--prepare-queue" in sys.argv:
        from fastapi_app.services import studio_queue
        studio_queue.configure(prepare=True)
        sys.exit(0)
    configure()
    if "--publish-worker" in sys.argv or "--check-queue" in sys.argv:
        from fastapi_app.services import studio_queue
        if os.environ.get("PRISM_STUDIO_QUEUE") != "1":
            raise SystemExit("The local queue is not configured")
        if "--publish-worker" in sys.argv:
            studio_queue.start_worker()
        else:
            studio_queue.check_worker()
        sys.exit(0)
    import uvicorn
    from fastapi_app.core.config import settings

    if "--prepare-gateway" in sys.argv:
        from fastapi_app.services.persona_proxy_gateway import initialize
        initialize()
        sys.exit(0)
    if "--login-worker" in sys.argv:
        app, port = login_app(), 17734
    else:
        from fastapi_app.main import app
        port = 17732

    if Path(settings.DATA_DIR).resolve() != Path(os.environ["PRISM_DATA_DIR"]).resolve():
        raise RuntimeError("Unexpected Prism data directory")
    uvicorn.run(app, host="127.0.0.1", port=port, loop="asyncio", proxy_headers=False, access_log=False)
