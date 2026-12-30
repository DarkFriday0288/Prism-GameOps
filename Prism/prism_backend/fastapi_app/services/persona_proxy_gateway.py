"""
Persona 代理网关服务 —— 每个订阅节点分配独立端口。

职责：
1. 从订阅 URL 抓取节点（支持 base64 明文 / Clash YAML 两种格式）。
2. 为每个节点分配独立端口（8001 起），生成对应 listener。
3. 生成 tools/persona-studio/proxies/config.yaml + nodes.yaml。
4. 通过 mihomo external-controller 热重载（PUT /configs?force=true），无需重启进程。

数据文件：
- PROXIES_DIR = tools/persona-studio/proxies/
- config.yaml / nodes.yaml / gateway.json
"""
from __future__ import annotations

import base64
import json
import os
import concurrent.futures
import socket
import time
import secrets
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

import requests
import yaml

from fastapi_app.core.config import settings
from fastapi_app.services import studio_subscription

# ---------------------------------------------------------------------------
# 路径与常量
# ---------------------------------------------------------------------------
PROXIES_DIR = Path(os.environ.get("PRISM_PERSONA_SOURCE", Path(settings.BASE_DIR).parent / "tools" / "persona-studio")) / "proxies"
CONFIG_PATH = PROXIES_DIR / "config.yaml"
NODES_PATH = PROXIES_DIR / "nodes.yaml"
STATE_PATH = PROXIES_DIR / "gateway.json"

CONTROLLER_URL = "http://127.0.0.1:9093"
_LOCAL = os.environ.get("PRISM_LOCAL_STUDIO") == "1"
_LOCK = threading.Lock()
_PORT_POOL = concurrent.futures.ThreadPoolExecutor(max_workers=32, thread_name_prefix="gateway-probe")
_IMPORT_SECONDS = 24.0
_CLEAR_SECONDS = 12.0
_RELOAD_SECONDS = 4.5
_PREPARE_SECONDS = 12.0
_PORT_SECONDS = 0.65
_BUSY = "代理网关正在处理其他操作，请稍后重试。"
_TIMEOUT = "网关响应超时，请确认网关状态后重试。"


class GatewayError(Exception):
    """Messages are safe for display. Do not include URL, node or controller details."""


@contextmanager
def _mutation():
    # Never queue an import behind an earlier one. A queued request could
    # otherwise replace a newer configuration after its caller has timed out.
    if not _LOCK.acquire(blocking=False):
        raise GatewayError(_BUSY)
    try:
        yield
    finally:
        _LOCK.release()


def _remaining(deadline):
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise studio_subscription.SubscriptionTimeout(_TIMEOUT)
    return seconds


def controller_secret() -> str:
    if not _LOCAL:
        return os.environ.get("PRISM_GATEWAY_SECRET", "persona_gateway")
    key = PROXIES_DIR / ".controller-key"
    if not key.exists():
        with key.open("x", encoding="ascii") as out:
            out.write(secrets.token_hex(32))
    token = key.read_text(encoding="ascii").strip()
    if len(token) != 64:
        raise GatewayError("本机网关密钥文件无效，请检查网关配置。")
    return token

BASE_PORT = 8001  # 每个节点的端口起点
MAX_NODES = 100   # 最多支持的节点数（避免端口冲突）


def fetch_subscription(url: str) -> str:
    if _LOCAL:
        return studio_subscription.fetch(url)
    response = requests.get(url, headers={"User-Agent": "clash.meta"}, timeout=20)
    response.raise_for_status()
    return response.content.decode("utf-8-sig")


def _b64decode_safe(s: str) -> Optional[str]:
    try:
        s = s.strip()
        s += "=" * (-len(s) % 4)
        return base64.b64decode(s, altchars=b"-_", validate=True).decode("utf-8")
    except Exception:
        return None


def _parse_ss(uri: str) -> Optional[Dict[str, Any]]:
    """ss://BASE64(method:password)@host:port#name 或 ss://BASE64(whole)"""
    rest = uri[len("ss://"):]
    name = ""
    if "#" in rest:
        rest, frag = rest.split("#", 1)
        name = requests.utils.unquote(frag).strip()
    if "@" in rest:
        userinfo, hostport = rest.rsplit("@", 1)
        decoded = _b64decode_safe(userinfo) or userinfo
        if ":" not in decoded:
            return None
        method, password = decoded.split(":", 1)
        hostport = hostport.split("/")[0].split("?")[0]
        if ":" not in hostport:
            return None
        host, port_s = hostport.rsplit(":", 1)
    else:
        decoded = _b64decode_safe(rest) or rest
        if "@" not in decoded:
            return None
        userinfo, hostport = decoded.rsplit("@", 1)
        if ":" not in userinfo:
            return None
        method, password = userinfo.split(":", 1)
        hostport = hostport.split("/")[0].split("?")[0]
        if ":" not in hostport:
            return None
        host, port_s = hostport.rsplit(":", 1)
        name = name or host
    try:
        port = int(port_s)
    except ValueError:
        return None
    return {"name": name or host, "type": "ss", "server": host, "port": port, "cipher": method, "password": password}


def _parse_vmess(uri: str) -> Optional[Dict[str, Any]]:
    rest = uri[len("vmess://"):]
    decoded = _b64decode_safe(rest)
    if not decoded:
        return None
    try:
        obj = json.loads(decoded)
    except Exception:
        return None
    return {
        "name": obj.get("ps") or obj.get("name") or obj.get("add", ""),
        "type": "vmess",
        "server": obj.get("add"),
        "port": int(obj.get("port", 0)),
        "uuid": obj.get("id"),
        "alterId": int(obj.get("aid", 0)),
        "cipher": obj.get("scy") or "auto",
        "udp": True,
        "tls": obj.get("tls") == "tls",
        "servername": obj.get("sni") or "",
        "sni": obj.get("sni") or "",
        "network": obj.get("net") or "tcp",
    }


def _parse_trojan_vless(uri: str) -> Optional[Dict[str, Any]]:
    scheme_end = uri.index("://")
    scheme = uri[:scheme_end]
    rest = uri[scheme_end + 3:]
    password, rest2 = rest.split("@", 1) if "@" in rest else ("", rest)
    if "#" in rest2:
        hostport, frag = rest2.split("#", 1)
        name = requests.utils.unquote(frag).strip()
    else:
        hostport = rest2
        name = ""
    params = {}
    if "?" in hostport:
        hostport, qs = hostport.split("?", 1)
        for kv in qs.split("&"):
            if "=" in kv:
                k, v = kv.split("=", 1)
                params[k] = requests.utils.unquote(v)
    if ":" not in hostport:
        return None
    host, port_s = hostport.rsplit(":", 1)
    try:
        port = int(port_s)
    except ValueError:
        return None
    node: Dict[str, Any] = {
        "name": name or host,
        "type": scheme,
        "server": host,
        "port": port,
        "password" if scheme == "trojan" else "uuid": password,
        "udp": True,
        "sni": params.get("sni") or params.get("host") or host,
        "network": params.get("type") or "tcp",
    }
    if scheme == "vless":
        node["flow"] = params.get("flow", "")
    return node


def _parse_hysteria2(uri: str) -> Optional[Dict[str, Any]]:
    rest = uri[len("hysteria2://"):] if uri.startswith("hysteria2://") else uri[len("hy2://"):]
    if "#" in rest:
        rest, frag = rest.split("#", 1)
        name = requests.utils.unquote(frag).strip()
    else:
        name = ""
    password, rest2 = rest.split("@", 1) if "@" in rest else ("", rest)
    params = {}
    if "?" in rest2:
        rest2, qs = rest2.split("?", 1)
        for kv in qs.split("&"):
            if "=" in kv:
                k, v = kv.split("=", 1)
                params[k] = requests.utils.unquote(v)
    rest2 = rest2.split("/")[0]
    if ":" not in rest2:
        return None
    host, port_s = rest2.rsplit(":", 1)
    try:
        port = int(port_s)
    except ValueError:
        return None
    return {
        "name": name or host,
        "type": "hysteria2",
        "server": host,
        "port": port,
        "password": password,
        "sni": params.get("sni") or host,
        "skip-cert-verify": True,
        "obfs": params.get("obfs", ""),
        "obfs-password": params.get("obfs-password", ""),
    }


_SCHEME_TAGS = ("vmess:", "trojan:", "vless:", "ss:", "hy2:", "hysteria2:")


def _display_name(name: str) -> str:
    n = (name or "").strip()
    for tag in _SCHEME_TAGS:
        if n.startswith(tag):
            return n[len(tag):]
    return n





def _parse_plain_links(text: str) -> List[Dict[str, Any]]:
    nodes: List[Dict[str, Any]] = []
    for raw_line in text.splitlines():
        uri = raw_line.strip()
        if not uri or uri.startswith("#"):
            continue
        try:
            node = None
            if uri.startswith("ss://"):
                node = _parse_ss(uri)
            elif uri.startswith("vmess://"):
                node = _parse_vmess(uri)
            elif uri.startswith("trojan://") or uri.startswith("vless://"):
                node = _parse_trojan_vless(uri)
            elif uri.startswith("hysteria2://") or uri.startswith("hy2://"):
                node = _parse_hysteria2(uri)
            if node and node.get("server"):
                node["name"] = _display_name(node["name"])
                nodes.append(node)
                if len(nodes) > MAX_NODES:
                    break
        except Exception:
            continue
    return nodes


def _parse_yaml_proxies(text: str) -> List[Dict[str, Any]]:
    try:
        obj = yaml.load(text, Loader=getattr(yaml, "CSafeLoader", yaml.SafeLoader))
    except Exception:
        return []
    if not isinstance(obj, dict):
        return []
    proxies = obj.get("proxies")
    if not isinstance(proxies, list):
        return []
    nodes = []
    for p in proxies:
        if isinstance(p, dict) and p.get("name") and p.get("server"):
            nodes.append({**p, "name": _display_name(str(p["name"]))})
            if len(nodes) > MAX_NODES:
                break
    return nodes


def parse_subscription(text: str) -> List[Dict[str, Any]]:
    text = text.strip()
    if ":" not in text:
        decoded = _b64decode_safe("".join(text.split()))
        if decoded and decoded.lstrip().startswith(_SCHEME_TAGS):
            return _parse_plain_links(decoded)
    if text.startswith(_SCHEME_TAGS):
        return _parse_plain_links(text)
    return _parse_yaml_proxies(text) or _parse_plain_links(text)


# ---------------------------------------------------------------------------
# 端口分配与配置生成
# ---------------------------------------------------------------------------

_OPTIONS = set("""
    name type server port username password uuid cipher alterId udp tls servername
    sni network skip-cert-verify client-fingerprint fingerprint flow obfs obfs-password
    alpn reality-opts ws-opts grpc-opts h2-opts http-opts plugin plugin-opts packet-encoding
    udp-over-tcp udp-over-tcp-version ip-version tfo mptcp ports hop-interval up down
    udp-relay-mode congestion-controller reduce-rtt token smux encryption
""".split())
_TYPES = {"http", "socks5", "ss", "ssr", "vmess", "vless", "trojan", "hysteria",
          "hysteria2", "tuic", "anytls"}


def _normalize_nodes(nodes):
    if not nodes:
        raise GatewayError("未能解析出节点，请检查订阅是否有效，或选择 Clash 格式。")
    if len(nodes) > MAX_NODES:
        raise GatewayError(f"当前最多支持 {MAX_NODES} 个节点，请减少订阅节点数。")
    result, names = [], {"DIRECT", "REJECT", "GLOBAL", "PASS", "COMPATIBLE"}
    for raw in nodes:
        node = {k: v for k, v in raw.items() if k in _OPTIONS and v is not None and v != ""}
        if node.get("type") not in _TYPES or not isinstance(node.get("server"), str):
            raise GatewayError("订阅包含不支持的节点类型或无效地址，请使用 Clash Meta 订阅。")
        try:
            node["port"] = int(node["port"])
            if not 0 < node["port"] <= 65535:
                raise ValueError
        except (ValueError, KeyError, TypeError):
            raise GatewayError("订阅中有无效节点端口。") from None
        label = str(node.get("name", "")).strip()
        if not label or len(label) > 160 or "://" in label or any(ord(c) < 32 for c in label):
            label = f"节点 {len(result) + 1}"
        name, index = label, 1
        while name in names:
            index += 1
            name = f"{label} ({index})"
        names.add(name)
        node["name"] = name
        result.append(node)
    return result


def _assign_ports(nodes):
    return {node["name"]: BASE_PORT + i for i, node in enumerate(nodes)}


def _dump(obj):
    return yaml.dump(obj, Dumper=getattr(yaml, "CSafeDumper", yaml.SafeDumper),
                     allow_unicode=True, sort_keys=False)


def build_config(nodes, port_map):
    # Never merge top-level options (controller, routes, TUN etc.) from a feed.
    return _dump({
        "allow-lan": False, "mode": "rule", "log-level": "silent",
        "external-controller": CONTROLLER_URL.split("://", 1)[-1],
        "secret": controller_secret(), "ipv6": True, "geo-auto-update": False,
        "proxies": nodes,
        "listeners": [
            {"name": f"prism-{port}", "type": "mixed", "listen": "127.0.0.1",
             "port": port, "proxy": name, "udp": True} for name, port in port_map.items()
        ],
        "rules": ["MATCH,REJECT"],
    })


def _atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="wb") as handle:
        staging = Path(handle.name)
        try:
            handle.write(data)
        except Exception:
            handle.close()
            staging.unlink(missing_ok=True)
            raise
    try:
        os.replace(staging, path)
    finally:
        staging.unlink(missing_ok=True)


def initialize():
    PROXIES_DIR.mkdir(exist_ok=True, parents=True)
    if not CONFIG_PATH.exists():
        _atomic(CONFIG_PATH, build_config([], {}).encode())


def _load_state():
    if STATE_PATH.is_file():
        return json.loads(STATE_PATH.read_text(encoding="utf-8"))
    return {}


def _request(method, path, **options):
    with requests.Session() as client:
        client.trust_env = False
        # Reload only needs the HTTP status. A slow optional response body
        # must not block the mutation lock or delay a compensating reload.
        response = client.request(method, CONTROLLER_URL + path, allow_redirects=False,
                                  headers={"Authorization": "Bearer " + controller_secret()},
                                  stream=method == "PUT", **options)
        if method == "PUT":
            response.close()
        return response


def _online():
    try:
        r = _request("GET", "/version", timeout=(0.25, 0.65))
        return r.status_code == 200 and bool(r.json().get("version"))
    except requests.ConnectTimeout:
        return False
    except requests.Timeout:
        raise studio_subscription.SubscriptionTimeout(_TIMEOUT) from None
    except (OSError, ValueError, requests.RequestException):
        return False


def _check_one_port(port: int) -> bool:
    # Check the local SOCKS5 greeting only. No DNS lookup or proxy traffic.
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(0.15)
            sock.connect(("127.0.0.1", port))
            sock.sendall(b"\x05\x01\x00")
            return sock.recv(1) == b"\x05" and sock.recv(1) == b"\x00"
    except OSError:
        return False


def _managed_listeners():
    """Check both protocols on the managed gateway, never another process's SOCKS port."""
    marker = os.environ.get("PRISM_GATEWAY_PROCESS_FILE") if _LOCAL else None
    if not marker:
        return None
    import psutil
    try:
        saved = json.loads(Path(marker).read_text(encoding="utf-8-sig"))
        proc = psutil.Process(int(saved["id"]))
        if Path(proc.exe()) != Path(saved["path"]):
            raise ValueError
        sockets = proc.net_connections(kind="inet4")
        tcp = {c.laddr.port for c in sockets if c.status == psutil.CONN_LISTEN and c.laddr.ip == "127.0.0.1"}
        udp = {c.laddr.port for c in sockets if c.type == socket.SOCK_DGRAM and c.laddr.ip == "127.0.0.1"}
        if int(CONTROLLER_URL.rsplit(":", 1)[1]) not in tcp:
            raise ValueError
        return tcp, udp
    except (OSError, psutil.Error, KeyError, ValueError, TypeError):
        raise GatewayError("无法确认网关进程，请重启 Prism 后重试。") from None


def _ports(mapping, seconds=_PORT_SECONDS):
    if not mapping:
        return {}
    # One budget for every node combined, not one timeout per batch. Avoid
    # executor.__exit__ waiting for a stalled local listener on the slow path.
    listeners = _managed_listeners()
    complete = listeners[0] & listeners[1] if listeners is not None else None
    probes = {key: _PORT_POOL.submit(_check_one_port, port) for key, port in mapping.items()
              if complete is None or port in complete}
    done, pending = concurrent.futures.wait(probes.values(), timeout=seconds)
    for probe in pending:
        probe.cancel()
    return {name: probes.get(name) in done and probes[name].result() for name in mapping}


def _reload(config, mapping):
    deadline = time.monotonic() + _RELOAD_SECONDS
    try:
        response = _request("PUT", "/configs?force=true", json={"payload": config}, timeout=(0.3, 2.2))
    except requests.Timeout:
        raise studio_subscription.SubscriptionTimeout(_TIMEOUT) from None
    except requests.RequestException:
        raise GatewayError("无法连接网关，请重新运行 prism.cmd。") from None
    _remaining(deadline)
    if response.status_code not in (200, 204):
        raise GatewayError("网关拒绝了节点配置，请检查订阅格式和节点参数。")
    pending = mapping
    for delay in (0.04, 0.12, 0.25):
        if not pending:
            break
        time.sleep(min(delay, _remaining(deadline)))
        ports = _ports(pending, min(_PORT_SECONDS, _remaining(deadline)))
        pending = {name: port for name, port in pending.items() if not ports[name]}
    _remaining(deadline)
    if pending:
        raise GatewayError("部分节点未能监听，请检查端口是否被占用。")
    return {"ok": True, "http": response.status_code}


def _wait_retired(before, after, deadline):
    """Wait for retired local SOCKS listeners, including a rollback's extra ports.

    The controller can acknowledge a change before its listener threads drain.
    Never treat a queued, unfinished probe as proof a port is closed.
    """
    pending = set(before.values()) - set(after.values())
    if not pending:
        return
    for delay in (0.04, 0.10, 0.20):
        time.sleep(min(delay, _remaining(deadline)))
        listeners = _managed_listeners()
        if listeners is not None:
            pending &= listeners[0] | listeners[1]
            if not pending:
                return
            continue
        futures = {_PORT_POOL.submit(_check_one_port, port): port for port in pending}
        done, waiting = concurrent.futures.wait(futures, timeout=min(_PORT_SECONDS, _remaining(deadline)))
        for future in waiting:
            future.cancel()
        pending -= {futures[f] for f in done if not f.result()}
        if not pending:
            return
    raise GatewayError("旧节点端口仍在响应，未确认配置生效，请刷新网关状态。")


def _apply(nodes, deadline, *, cancelled=None):
    # Keep one entire reload in reserve for rollback. A deadline can discard a
    # read-only preparation, never abandon an in-flight commit in another thread.
    commit_by = deadline - _RELOAD_SECONDS - 0.25
    studio_subscription.check_cancelled(cancelled)
    mapping = _assign_ports(nodes)
    _remaining(commit_by)
    initialize()
    if not studio_subscription.bounded_read(1.2, _TIMEOUT, _online, cancelled=cancelled):
        raise GatewayError("代理网关离线，请启动 prism.cmd 后再试。")
    existing = _load_state().get("port_map", {})
    # A mixed listener binds TCP first. In Mihomo v1.19.36 a failed UDP
    # bind can leave a responding TCP socket outside the reload registry.
    # Reject unavailable pairs before the controller sees any of the change.
    for port in sorted(set(mapping.values()) - set(existing.values())):
        try:
            with socket.socket() as tcp, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
                tcp.bind(("127.0.0.1", port))
                udp.bind(("127.0.0.1", port))
        except OSError:
            raise GatewayError(f"本机端口 {port} 已被占用，已保留原配置。") from None
    candidate = build_config(nodes, mapping)
    state = {"port_map": mapping, "updated_at": time.strftime("%Y-%m-%d %H:%M:%S")} if nodes else {}
    files = {CONFIG_PATH: candidate, NODES_PATH: _dump({"proxies": nodes}),
             STATE_PATH: json.dumps(state, ensure_ascii=False, indent=2)}
    original = {path: path.read_bytes() if path.exists() else None for path in files}
    written = []
    _remaining(commit_by - _RELOAD_SECONDS)
    studio_subscription.check_cancelled(cancelled)
    try:
        # A lost acknowledgement does not imply the controller rejected the
        # candidate. Finish the PUT under the mutation lock, then compensate if
        # the client has gone away. Never interrupt the rollback itself.
        applied_by = min(commit_by, time.monotonic() + _RELOAD_SECONDS)
        reload = _reload(candidate, mapping)
        _wait_retired(existing, mapping, applied_by)
        for path, text in files.items():
            studio_subscription.check_cancelled(cancelled)
            _remaining(commit_by)
            _atomic(path, text.encode())
            written.append(path)
        # Once the state marker is durable, a later disconnect can leave this
        # complete transaction in place. The status read then reflects it.
        _remaining(commit_by)
    except Exception:
        disk_error = False
        for path in reversed(written):
            try:
                if original[path] is None:
                    path.unlink(missing_ok=True)
                else:
                    _atomic(path, original[path])
            except OSError:
                # Still attempt every remaining file and the live rollback.
                disk_error = True
        try:
            rollback_by = time.monotonic() + _RELOAD_SECONDS
            _reload(original[CONFIG_PATH].decode("utf-8"), existing)
            _wait_retired(mapping, existing, rollback_by)
        except Exception:
            if disk_error:
                raise GatewayError("网关和配置文件恢复失败，请检查本机磁盘与网关状态。") from None
            raise GatewayError("网关热重载异常，请重启 Prism 恢复已保存的配置。") from None
        if disk_error:
            raise GatewayError("网关已恢复旧配置，但文件恢复失败，请检查磁盘权限。") from None
        raise
    return {"total_nodes": len(mapping), "port_map": mapping, "reload": reload}


def _prepare(url, content):
    if content is not None:
        if not _LOCAL or url is not None:
            raise studio_subscription.SubscriptionError("当前模式不支持此导入方式。")
        text = studio_subscription.offline_text(content)
    else:
        text = fetch_subscription(url)
    return _normalize_nodes(parse_subscription(text))


def generate_and_reload(url: Optional[str] = None, content: Optional[str] = None, *, cancelled=None):
    with _mutation():
        deadline = time.monotonic() + _IMPORT_SECONDS
        nodes = studio_subscription.bounded_read(
            _PREPARE_SECONDS, "订阅解析超时，请减少节点数量后重试。", _prepare, url, content,
            cancelled=cancelled,
        )
        return _apply(nodes, deadline, cancelled=cancelled)


def current_status():
    # gateway.json is atomically replaced last, after the new listeners work.
    state = _load_state()
    mapping = state.get("port_map", {})
    online = studio_subscription.bounded_read(1.2, _TIMEOUT, _online)
    return {"port_map": mapping, "ports": _ports(mapping) if online else dict.fromkeys(mapping, False),
            "updated_at": state.get("updated_at", ""), "controller_ok": online}


def reload_existing(*, cancelled=None):
    with _mutation():
        mapping = _load_state().get("port_map", {})
        if not mapping or not CONFIG_PATH.exists():
            raise GatewayError("尚未导入订阅。")
        config = CONFIG_PATH.read_text(encoding="utf-8")
        studio_subscription.check_cancelled(cancelled)
        return {"reload": _reload(config, mapping)}


def clear_subscription(*, cancelled=None):
    with _mutation():
        return {**_apply([], time.monotonic() + _CLEAR_SECONDS, cancelled=cancelled), "cleared": True}
