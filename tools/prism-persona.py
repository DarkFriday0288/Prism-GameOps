"""Run the pinned Persona Studio panel or its local management API in isolation."""

from __future__ import annotations

import os
from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "Prism/tools/persona-studio"
STORE = ROOT / "data/prism/persona-studio"
CACHE = ROOT / ".cache/persona-local"
VENV = ROOT / ".cache/persona-venv"
HOST = "127.0.0.1"
PORTS = {"api": 8787, "dashboard": 5173}
ORIGIN = "http://127.0.0.1:5173"
BROWSER = os.environ.get("LOCAL_CHROME_PATH", "")


def local(path: Path) -> Path:
    if not path.resolve().is_relative_to(ROOT):
        raise RuntimeError("Persona path is outside GameOps")
    return path


def configure():
    if Path(sys.prefix).resolve() != local(VENV).resolve():
        raise SystemExit("Use GameOps .cache/persona-venv/Scripts/python.exe")
    keep = {"WINDIR", "SYSTEMROOT", "SYSTEMDRIVE", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"}
    for name in list(os.environ):
        if name.upper() not in keep:
            del os.environ[name]
    home = CACHE / "profile"
    for name, path in {
        "HOME": home, "USERPROFILE": home, "TEMP": CACHE / "tmp", "TMP": CACHE / "tmp",
        "TMPDIR": CACHE / "tmp", "SQLITE_TMPDIR": CACHE / "tmp", "XDG_CACHE_HOME": CACHE,
        "APPDATA": home / "Roaming", "LOCALAPPDATA": home / "Local",
        "XDG_CONFIG_HOME": home / "config", "XDG_DATA_HOME": home / "data",
    }.items():
        local(path).mkdir(parents=True, exist_ok=True)
        os.environ[name] = str(path)
    os.environ.update(HOMEDRIVE=home.drive, HOMEPATH=str(home)[len(home.drive):],
                      PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1", PIP_NO_INDEX="1")
    local(STORE).mkdir(parents=True, exist_ok=True)
    os.chdir(STORE)
    sys.dont_write_bytecode = True


def restrict(event, args):
    if event == "subprocess.Popen":
        profiles = sys.modules.get("persona_local_profiles")
        if profiles is not None and profiles.approved_launch(args):
            return
    if event in {"subprocess.Popen", "os.system", "os.startfile", "os.spawn", "os.exec"}:
        raise PermissionError("Launching external processes is disabled")
    if event in {"socket.connect", "socket.bind", "socket.sendto"}:
        addr = args[-1]
        host = addr[0] if isinstance(addr, tuple) else None
    elif event in {"socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr"}:
        host = args[0]
    else:
        return
    if host not in {HOST, b"127.0.0.1", "::1", b"::1", "localhost", b"localhost"}:
        raise PermissionError("External networking is disabled")


def dashboard():
    from fastapi import FastAPI
    from fastapi.responses import HTMLResponse
    from fastapi.staticfiles import StaticFiles

    dist = local(SOURCE / "dashboard/dist")
    html = local(dist / "index.html").read_text(encoding="utf-8")
    # The upstream HTML links remote fonts. Use system fonts in the offline dashboard.
    html = re.sub(r'<link\b[^>]*\bhref="https?://[^"]+"[^>]*>', "", html, flags=re.I)
    scripts = re.findall(r'<script\b[^>]*\bsrc="([^"]+)"', html)
    if not scripts or not all(local(dist / name.lstrip("/")).is_file() for name in scripts):
        raise SystemExit("Missing Persona dashboard bundle")
    app = FastAPI(openapi_url=None)

    @app.get("/api/health")
    def health():
        return {"ok": True, "component": "dashboard"}

    @app.get("/")
    def index():
        return HTMLResponse(html, headers={
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                                       "connect-src http://127.0.0.1:8787; frame-ancestors http://127.0.0.1:17733 "
                                       "http://localhost:17733; base-uri 'none'; form-action 'none'",
        })

    app.mount("/assets", StaticFiles(directory=local(dist / "assets")))
    return app


def api():
    engine = local(SOURCE / "engine")
    if not local(engine / "persona/server.py").is_file():
        raise SystemExit("Missing Persona Studio API")
    sys.path.insert(0, str(engine))
    sys.path.insert(0, str(ROOT / "tools"))
    from persona_local_profiles import LocalEnvironments
    from persona.server import create_app
    app = create_app(data_dir=str(STORE), start_scheduler=False)
    app.state.local_environments = LocalEnvironments(ROOT, STORE, BROWSER)
    app.state.local_environments.mount(app)
    return app


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in PORTS:
        raise SystemExit("Specify api or dashboard")
    part = sys.argv[1]
    configure()
    sys.addaudithook(restrict)
    import uvicorn
    from starlette.middleware.trustedhost import TrustedHostMiddleware
    from starlette.responses import JSONResponse

    app = api() if part == "api" else dashboard()
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=[HOST])

    @app.middleware("http")
    async def local_only(request, call_next):
        if part == "api":
            # Only local metadata, ordinary Chrome workspaces and folders.
            if request.headers.get("origin") not in (None, ORIGIN):
                return JSONResponse({"detail": "Local dashboard only"}, status_code=403)
            if request.method == "GET" and request.url.path == "/api/engines":
                # The manager does not register any launch adapters.
                return JSONResponse({}, headers={"Access-Control-Allow-Origin": ORIGIN})
            allowed = {
                "GET": {"/api/health", "/api/profiles", "/api/config"},
                "POST": {"/api/folders", "/api/folders/rename", "/api/folders/delete"},
            }
            workspace = re.fullmatch(r"/local/profiles(?:/[0-9a-f]{32}(?:/start|/stop)?)?", request.url.path)
            if request.method != "OPTIONS" and not workspace and request.url.path not in allowed.get(request.method, set()):
                return JSONResponse({"detail": "Unavailable in local management mode"}, status_code=403,
                                    headers={"Access-Control-Allow-Origin": ORIGIN})
            if request.method in {"POST", "PUT"} and (
                request.headers.get("origin") != ORIGIN or
                not request.headers.get("content-type", "").lower().startswith("application/json")
            ):
                return JSONResponse({"detail": "Local dashboard only"}, status_code=403)
            if request.method == "POST" and request.url.path in {"/api/folders/rename", "/api/folders/delete"}:
                try:
                    folder = await request.json()
                except ValueError:
                    return JSONResponse({"detail": "Invalid JSON"}, status_code=400)
            else:
                folder = None
        response = await call_next(request)
        if part == "api" and response.status_code == 200 and isinstance(folder, dict):
            if request.url.path.endswith("/rename"):
                app.state.local_environments.move_folder(folder.get("from"), folder.get("to"))
            else:
                app.state.local_environments.move_folder(folder.get("name"), "")
        response.headers["X-GameOps-Persona"] = part
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    uvicorn.run(app, host=HOST, port=PORTS[part], loop="asyncio", proxy_headers=False, access_log=False)


if __name__ == "__main__":
    main()
