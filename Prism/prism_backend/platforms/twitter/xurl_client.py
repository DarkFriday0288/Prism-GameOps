"""
xurl 客户端封装 —— 供 Prism 的推特(Twitter/X)平台适配器复用。

xurl 是 X 开发者平台的官方 CLI。它把 OAuth 2.0 PKCE token 存在 ~/.xurl，
Prism 从不接触、也绝不打印该文件（见安全约束）。本模块只用「无内联密钥」的
安全命令，且逐条避免被禁止的 flag（--bearer-token / --consumer-key 等）。

对外暴露：
    parse_account_ref(account_file)      -> (app, username)
    compose_text(title, description, tags) -> str
    media_params(file_path)              -> (mime, category)
    xurl_available()                     -> bool
    auth_status()                        -> dict
    whoami()                             -> str
    upload_media(file_path, account_ref=None) -> media_id
    post(text, media_ids=None, account_ref=None) -> dict(含 tweet id / text)
"""

from __future__ import annotations

import asyncio
import hashlib
import re
import json
import mimetypes
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


class XurlError(RuntimeError):
    """xurl 命令执行失败（非零退出码或返回 X API errors）。"""


_ROOT = Path(__file__).resolve().parents[4]
_BINARY = _ROOT / "tools" / "xurl" / "xurl.exe"
_SHA256 = "ed293ebdd170ad1b01c9f68f7fd3086466bf32ab02b4b701cc7224bc4cff9bca"


def _studio():
    return os.getenv("PRISM_LOCAL_STUDIO") == "1"


def _options():
    if not _studio():
        return {}
    # Keep the X CLI's own profile in the GameOps directory. Do not inherit
    # credentials, API endpoint overrides, or another user's home directory.
    home = _ROOT / "data" / "prism" / "x-auth"
    if home.resolve() != home:
        raise XurlError("X 授权目录必须位于工作目录内。")
    env = {k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR", "COMSPEC", "PATH", "PATHEXT")
           if k in os.environ}
    for name, directory in (("USERPROFILE", home), ("HOME", home), ("LOCALAPPDATA", home / "local"),
                            ("APPDATA", home / "roaming"), ("TEMP", home / "tmp"), ("TMP", home / "tmp")):
        directory.mkdir(parents=True, exist_ok=True)
        env[name] = str(directory)
    return dict(env=env, cwd=_ROOT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def xurl_available() -> bool:
    if _studio():
        try:
            return (_BINARY.resolve() == _BINARY and
                    hashlib.sha256(_BINARY.read_bytes()).hexdigest() == _SHA256)
        except OSError:
            return False
    return shutil.which("xurl") is not None


def _xurl_bin() -> str:
    if _studio():
        if not xurl_available():
            raise XurlError("工作目录内的 xurl 未通过完整性检查，请恢复官方 Windows 版本。")
        return str(_BINARY)
    path = shutil.which("xurl")
    if not path:
        raise XurlError(
            "未找到 `xurl` 命令。请先安装：curl -fsSL "
            "https://raw.githubusercontent.com/xdevplatform/xurl/main/install.sh | bash，"
            "再在终端手动运行 `xurl auth oauth2 --app <app>` 完成登录。"
        )
    return path


def parse_account_ref(account_file: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
    """
    把账号标识解析成 (xurl app 名, username)。

    兼容两种写法：
      - "my-app"                -> (app="my-app", user=None)  使用该 app 的默认账号
      - "my-app@myhandle"       -> (app="my-app", user="myhandle")
    如果传入的是一段被 path_utils.resolve_cookie_file 拼过的路径
    （例如 ".../cookiesFile/my-app"），会自动取 basename 恢复 app 名。
    """
    raw = str(account_file or "").strip()
    if not raw:
        return None, None
    # 恢复被 resolve_cookie_file 拼成路径的原始标识
    if os.sep in raw or (os.altsep and os.altsep in raw):
        cand = Path(raw)
        if not cand.is_file() and cand.name:
            raw = cand.name
    app, _, user = raw.partition("@")
    return (app or None), (user or None)


def compose_text(title: Optional[str], description: Optional[str], tags: Optional[List[str]]) -> str:
    """标题 + 描述 + 话题(#tag) 组合成推特正文。超过 280 个 Unicode 字符直接报错，不截断。

    这里按 Python 字符数计数。推特自身的加权字数（链接、CJK）未经平台实测，不在这里换算。
    """
    parts: List[str] = []
    for part in (title, description):
        text = str(part or "").strip()
        if text:
            parts.append(text)
    hashtags: List[str] = []
    for tag in (tags or []):
        clean = str(tag or "").strip().lstrip("#")
        if clean:
            hashtags.append(f"#{clean}")
    text = "\n\n".join(parts)
    if hashtags:
        text = (text + "\n\n" + " ".join(hashtags)).strip()
    if len(text) > 280:
        raise ValueError(
            f"推特正文 {len(text)} 字，超过 280，已拒绝，不会截断。"
            "请缩短定稿后重试；推特加权字数规则未经平台实测。"
        )
    return text


def media_params(file_path: str) -> Tuple[str, str]:
    """按扩展名/内容类型推断 X 媒体 category 与 media-type。"""
    ext = Path(file_path).suffix.lower()
    mime, _ = mimetypes.guess_type(file_path) or ("application/octet-stream", None)
    mime = mime or "application/octet-stream"
    if ext == ".gif":
        category = "tweet_gif"
    elif mime.startswith("image/"):
        category = "tweet_image"
    else:
        category = "tweet_video"
    return mime, category


async def _run(args: List[str], account_ref: Optional[str] = None, timeout: int = 600) -> Dict[str, Any]:
    cmd: List[str] = [_xurl_bin()]
    app, user = parse_account_ref(account_ref)
    if app and app != "default":
        cmd.extend(["--app", app])
    if user:
        cmd.extend(["-u", user])
    cmd.extend(args)

    try:
        proc = await asyncio.to_thread(
            subprocess.run, cmd, capture_output=True, encoding="utf-8", errors="replace",
            timeout=timeout, **_options(),
        )
    except (subprocess.SubprocessError, OSError):
        raise XurlError("X 客户端未能响应。若正在发布，请核对平台记录后再试。") from None
    stdout = proc.stdout or ""
    payload: Dict[str, Any] = {}
    if stdout.strip():
        try:
            payload = json.loads(stdout)
        except (ValueError, TypeError):
            payload = {"_raw": stdout.strip(), "text": stdout.strip()}

    if proc.returncode != 0 or (isinstance(payload, dict) and payload.get("errors")):
        # Do not expose CLI diagnostics, paths, or authorization details.
        if args[:1] == ["post"]:
            raise XurlError("X 未确认发布结果，请先核对平台记录，避免重复提交。")
        raise XurlError("X 请求未成功，请检查应用注册、账号授权、平台权限及网络。")

    if not isinstance(payload, dict):
        payload = {"data": payload}
    return payload


def _pick(payload: Dict[str, Any], keys: List[str]) -> Optional[str]:
    """Accept only named fields in the endpoint's data or top-level object."""
    if not isinstance(payload, dict) or payload.get("errors") or payload.get("error"):
        return None
    for record in (payload.get("data"), payload):
        if not isinstance(record, dict) or record.get("errors") or record.get("error"):
            continue
        for key in keys:
            value = record.get(key)
            if type(value) in (str, int) and str(value).strip():
                return str(value).strip()
    return None


async def auth_status() -> Dict[str, Any]:
    """`xurl auth status` —— 校验是本机是否已注册 app 且默认 app 有 token。"""
    payload = await _run(["auth", "status"], timeout=60)
    # auth status 可能返回非 JSON（表格/文本），此时以 raw 兜底
    return payload


async def whoami(app: Optional[str] = None, username: Optional[str] = None) -> str:
    """返回当前账号 handle（可带 @）。"""
    payload = await _run(["whoami"], account_ref=_account_ref(app, username), timeout=60)
    handle = _pick(payload, ["username", "handle", "user_name"])
    if not handle or not re.fullmatch(r"@?[A-Za-z0-9_]{1,15}", handle):
        raise XurlError("未能核实 X 账号名称，请重新授权。")
    expected = username or parse_account_ref(app)[1]
    if expected and expected.lower() != handle.lstrip("@").lower():
        raise XurlError("X 当前身份与所选账号不一致，请重新授权。")
    return handle.lstrip("@")


def _account_ref(app: Optional[str], username: Optional[str]) -> Optional[str]:
    if app and username:
        return f"{app}@{username}"
    if app:
        return app
    return username


async def upload_media(file_path: str, account_ref: Optional[str] = None) -> str:
    """上传一张图片/一段视频，返回 media_id。视频会等待服务端处理完成。"""
    mime, category = media_params(file_path)
    payload = await _run(
        ["media", "upload", "--media-type", mime, "--category", category, file_path],
        account_ref=account_ref,
        timeout=600,
    )
    media_id = _pick(payload, ["media_id_string", "media_id", "id", "media_key"])
    if not media_id or not re.fullmatch(r"(?:[0-9]+_)?[1-9][0-9]*", media_id):
        raise XurlError("xurl media upload 未返回有效的 media_id")
    if category in ("tweet_video", "tweet_gif"):
        await _run(["media", "status", "--wait", media_id], account_ref=account_ref, timeout=900)
    return media_id


def start_oauth_browser(app: Optional[str] = None) -> bool:
    """在运行后端的机器上启动 `xurl auth oauth2 --app <app>`，弹出浏览器授权。

    不接收任何密钥（client-id/secret 已在 ~/.xurl），不等待授权完成——前端轮询
    /api/v1/accounts/twitter/whoami 确认 token 就绪后再绑定。后台进程 detach，避免阻塞请求。
    """
    cmd: List[str] = [_xurl_bin()]
    app, _ = parse_account_ref(app)
    if app and app != "default":
        cmd.extend(["--app", app])
    if _studio():
        if not app or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", app):
            raise XurlError("请填写有效的 X 应用名称。")
        apps = subprocess.run([cmd[0], "auth", "apps", "list"], timeout=6, capture_output=True,
                              encoding="utf-8", errors="replace", **_options())
        if apps.returncode or not re.search(r"(?m)^\s*▸?\s*" + re.escape(app) + r"\s+\(client_id:", apps.stdout):
            raise XurlError("请先在 GameOps 目录运行 prism-xurl.cmd 注册此应用。")
    cmd.extend(["auth", "oauth2"])
    subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
        **_options(),
    )
    return True


async def post(text: str, media_ids: Optional[List[str]] = None, account_ref: Optional[str] = None) -> Dict[str, Any]:
    """发布一条推文，返回 {id, text, url}。"""
    if not text.strip():
        raise XurlError("推文正文为空")
    app, user = parse_account_ref(account_ref)
    args: List[str] = ["post"]
    for media_id in (media_ids or []):
        args.extend(["--media-id", str(media_id)])
    args.extend(["--", text])
    payload = await _run(args, account_ref=account_ref, timeout=120)
    tweet_id = _pick(payload, ["id", "tweet_id"])
    if not tweet_id or not re.fullmatch(r"[1-9][0-9]{0,19}", tweet_id):
        raise XurlError("未取得有效的 X 作品编号，请先核对平台记录，避免重复提交。")
    # A profile lookup must never turn a completed post into a retry.
    handle = user if user and re.fullmatch(r"[A-Za-z0-9_]{1,15}", user) else None
    if not handle:
        try:
            handle = await whoami(app=app)
        except (XurlError, OSError, subprocess.SubprocessError):
            pass
    url = f"https://x.com/{handle}/status/{tweet_id}" if handle and tweet_id else None
    return {
        "id": tweet_id,
        "text": payload.get("data", {}).get("text") if isinstance(payload.get("data"), dict) else text,
        "url": url,
    }
