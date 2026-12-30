"""Launch Prism's pinned official Hermes dashboard in the GameOps workspace.

Use the dedicated interpreter with -I -B -X utf8. --check verifies the
installation without binding a port or starting an agent.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import secrets
import sys


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "Prism/tools/hermes-agent"
DIST = SOURCE / "hermes_cli/web_dist"
VENV = ROOT / ".cache/hermes-venv"
HOME = ROOT / "data/prism/hermes-home"
CACHE = ROOT / ".cache/hermes-local"
WORKSPACE = ROOT / "data/prism/hermes-workspace"
PORT = 9119
TUI = SOURCE / "ui-tui"
KEY_FILE = ROOT / ".cache/llm/inference.key"


def _local_chat():
    """Initialize only this project's profile. Never replace user settings."""
    config = _local(HOME / "config.yaml")
    if not config.exists():
        with config.open("xb") as dest:
            dest.write((ROOT / "tools/hermes-local.yaml").read_bytes())
    _local(KEY_FILE).parent.mkdir(exist_ok=True, parents=True)
    if not KEY_FILE.exists():
        with KEY_FILE.open("x", encoding="ascii") as file:
            file.write(secrets.token_hex(32))
    key = KEY_FILE.read_text(encoding="ascii").strip()
    if not re.fullmatch("[0-9a-f]{64}", key):
        raise SystemExit("Invalid local inference key")
    os.environ["GAMEOPS_INFERENCE_KEY"] = key


def _local(path: Path) -> Path:
    if not path.resolve().is_relative_to(ROOT):
        raise RuntimeError("Hermes path is outside GameOps")
    return path


def _runtime_environment() -> None:
    if Path(sys.prefix).resolve() != _local(VENV).resolve():
        raise SystemExit("Use GameOps .cache/hermes-venv/Scripts/python.exe")
    if not _local(SOURCE / "hermes_cli/main.py").is_file():
        raise SystemExit("Missing the Prism Hermes Agent source")
    if (SOURCE / ".env").exists():
        # Upstream loads this file as a fallback even with HERMES_HOME set.
        raise SystemExit("The embedded Hermes source must not contain a .env file")

    # A positive list keeps desktop profiles, external API keys, proxy settings
    # and messaging credentials out of the CLI and any inherited environment.
    node = shutil.which("node.exe")
    if not node or not _local(TUI / "dist/entry.js").is_file():
        raise SystemExit("Build Hermes ui-tui and provide Node.js before opening Chat")
    keep = {"WINDIR", "SYSTEMROOT", "SYSTEMDRIVE", "COMSPEC", "PATHEXT",
            "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"}
    for key in list(os.environ):
        if key.upper() not in keep:
            del os.environ[key]
    profile = CACHE / "profile"
    paths = {
        "HOME": profile, "USERPROFILE": profile, "APPDATA": profile / "AppData/Roaming",
        "LOCALAPPDATA": profile / "AppData/Local", "XDG_CONFIG_HOME": profile / "config",
        "XDG_DATA_HOME": profile / "data", "XDG_CACHE_HOME": CACHE,
        "TEMP": CACHE / "tmp", "TMP": CACHE / "tmp", "TMPDIR": CACHE / "tmp",
        "SQLITE_TMPDIR": CACHE / "tmp", "PIP_CACHE_DIR": CACHE / "pip",
        "UV_CACHE_DIR": CACHE / "uv", "npm_config_cache": CACHE / "npm",
        "HERMES_HOME": HOME, "PRISM_HERMES_HOME": HOME, "HERMES_INSTALL_ROOT": HOME,
        "HERMES_RUNTIME_DIR": HOME / "tools", "HERMES_GATEWAY_LOCK_DIR": HOME / "gateway-locks",
        "HERMES_MANAGED_DIR": HOME / "managed", "PRISM_WORKSPACE_ROOT": WORKSPACE,
        "PRISM_HERMES_WORKSPACE": WORKSPACE, "PRISM_RUNTIME_DATA_DIR": ROOT / "data/prism/runtime",
    }
    for name, path in paths.items():
        _local(path).mkdir(parents=True, exist_ok=True)
        os.environ[name] = str(path)
    os.environ.update(
        HOMEDRIVE=profile.drive, HOMEPATH=str(profile)[len(profile.drive):],
        PATH=os.pathsep.join(map(str, [VENV / "Scripts", Path(sys.base_prefix),
                                     Path(os.environ["SYSTEMROOT"]) / "System32"])),
        VIRTUAL_ENV=str(VENV), PYTHONPATH=str(SOURCE), PYTHONUTF8="1",
        PYTHONIOENCODING="utf-8", PYTHONDONTWRITEBYTECODE="1", PYTHONNOUSERSITE="1",
        PRISM_LOCAL_STUDIO="1", PRISM_HERMES_PYTHON=sys.executable,
        PRISM_HERMES_SOURCE=str(SOURCE), HERMES_WEB_DIST=str(DIST),
        HERMES_NODE=node, HERMES_TUI_DIR=str(TUI), HERMES_SKIP_NODE_BOOTSTRAP="1",
        HERMES_IGNORE_RULES="1", HERMES_CWD=str(WORKSPACE), HERMES_TUI_TOOLSETS="gameops",
        # The prebuilt TUI attaches to the existing loopback gateway. It does
        # not need to launch a shell, npm, or a second unsupervised Python.
        NODE_OPTIONS=(f'--permission --allow-net --allow-fs-read="{TUI}" '
                      f'--allow-fs-read="{HOME}" --allow-fs-write="{HOME}" '
                      f'--allow-fs-read="{CACHE}" --allow-fs-write="{CACHE}" '
                      f'--allow-fs-read="{WORKSPACE}" --allow-fs-write="{WORKSPACE}"'),
        PRISM_HERMES_DASHBOARD_PORT=str(PORT), HERMES_CONFIG_PATH=str(HOME / "config.yaml"),
        PRISM_HERMES_AUTO_GATEWAY="0", AGENT_API_BASE_URL="http://127.0.0.1:17732/api/v1",
        HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", DO_NOT_TRACK="1",
        PIP_NO_INDEX="1", UV_OFFLINE="1", npm_config_offline="true",
        NO_PROXY="localhost,127.0.0.1,::1",
    )
    _local_chat()
    sys.dont_write_bytecode = True
    os.chdir(SOURCE)
    sys.path.insert(0, str(SOURCE))


def _offline(event, args):
    """Keep this dashboard profile local, including startup background jobs."""
    if event in {"socket.connect", "socket.bind", "socket.sendto"}:
        address = args[-1]
        host = address[0] if isinstance(address, tuple) else None
    elif event in {"socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr"}:
        host = args[0]
    elif event in {"subprocess.Popen", "os.system", "os.startfile", "os.spawn", "os.exec"}:
        raise PermissionError("External commands are disabled for the local dashboard")
    else:
        return
    if host not in {"localhost", "127.0.0.1", "::1", b"localhost", b"127.0.0.1", b"::1"}:
        raise PermissionError("External network is disabled for the local dashboard")


def _gameops_state(args, **kwargs):
    """Only return counts. Never forward job metadata or model-supplied arguments."""
    import httpx
    if args:
        return json.dumps({"error": "此查询不需要参数"}, ensure_ascii=False)
    try:
        with httpx.Client(trust_env=False, follow_redirects=False, timeout=6) as client:
            reply = client.post("http://127.0.0.1:17732/api/v1/tool-catalog/gameops_state", json={})
            reply.raise_for_status()
            data = reply.json()["result"]
            if data.get("local") is not True or not isinstance(data.get("jobs"), list):
                raise ValueError
            states = [row["state"] for row in data["jobs"]]
            labels = {"done": "已完成", "failed": "失败", "waiting": "等待定时分发",
                      "queued": "排队", "running": "执行中"}
            return json.dumps({"本地任务总数": len(states),
                               **{label: states.count(key) for key, label in labels.items()}},
                              ensure_ascii=False)
    except (httpx.HTTPError, LookupError, TypeError, AttributeError, ValueError):
        return json.dumps({"error": "查询失败，请检查游戏投放服务"}, ensure_ascii=False)


def _register_workbench():
    from tools.registry import registry
    from toolsets import create_custom_toolset
    name = "gameops_state"
    description = "读取本机游戏投放工作台的任务总数、已完成、失败、排队、执行中和等待定时分发数量。查询任务状态时请调用此工具。"
    registry.register(name=name, toolset="gameops", description=description, handler=_gameops_state,
                      schema={"name": name, "description": description,
                              "parameters": {"type": "object", "properties": {}, "additionalProperties": False}})
    create_custom_toolset("gameops", "本地投放任务统计", [name])


def _verify_bundle() -> None:
    index = _local(DIST / "index.html")
    if not index.is_file():
        raise SystemExit("Missing Hermes web_dist/index.html. Build the web workspace first.")
    scripts = re.findall(r'<script\b[^>]*\bsrc=["\x27]([^"\x27]+)', index.read_text(encoding="utf-8"))
    if not scripts:
        raise SystemExit("Missing Hermes dashboard bundle")
    for url in scripts:
        asset = (DIST / url.partition("?")[0].lstrip("/")).resolve()
        if not asset.is_relative_to(DIST.resolve()) or not asset.is_file():
            raise SystemExit("Missing Hermes dashboard script in web_dist")


def main() -> None:
    check = sys.argv[1:] == ["--check"]
    if not check and len(sys.argv) != 1:
        raise SystemExit("Usage: prism-hermes.py [--check]")
    _runtime_environment()
    sys.addaudithook(_offline)
    sys.argv = ["hermes", "dashboard", "--host", "127.0.0.1", "--port", str(PORT),
                "--no-open", "--skip-build", "--isolated"]
    import dotenv  # noqa: F401  Prism's runtime readiness check
    import ruamel.yaml  # noqa: F401
    import uvicorn  # noqa: F401
    from hermes_cli import main as cli

    if not Path(cli.__file__).resolve().is_relative_to(SOURCE.resolve()):
        raise SystemExit("Unexpected Hermes CLI source")
    _verify_bundle()
    _register_workbench()
    if check:
        from model_tools import get_tool_definitions
        names = {item["function"]["name"] for item in
                 get_tool_definitions(enabled_toolsets=["gameops"], quiet_mode=True)}
        if names != {"gameops_state"}:
            raise SystemExit(f"Unexpected tools enabled for local chat: {sorted(names)}")
        from hermes_cli.web_server import app
        from hermes_cli.web_server_chat import PtyBridge
        from hermes_cli.runtime_provider import resolve_runtime_provider
        if not PtyBridge or not PtyBridge.is_available():
            raise SystemExit("Windows chat terminal is unavailable")
        provider = resolve_runtime_provider()
        if provider.get("base_url") == "http://127.0.0.1:17735/v1":
            if provider.get("api_key") != os.environ["GAMEOPS_INFERENCE_KEY"]:
                raise SystemExit("Local chat credential is not configured")
        else:
            print("Using custom project model settings")
        if not callable(app) or not app.routes:
            raise SystemExit("Hermes dashboard application failed to load")
    # Same ready marker as Prism/scripts/packaging/provision/provision.py.
    stamp = _local(VENV / ".hermes-runtime-ready")
    stamp.write_text(f"{sys.version_info.major}.{sys.version_info.minor}\n", encoding="utf-8")
    if check:
        print("Hermes CLI, dashboard ASGI application and web bundle ready")
        return
    cli.main()


if __name__ == "__main__":
    main()
