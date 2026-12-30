"""Bounded HTTPS download for an explicitly requested local-studio subscription."""
from __future__ import annotations

import gzip
import http.client
import io
import ipaddress
import re
import socket
import ssl
import threading
import time
from concurrent.futures import Future, wait
from contextlib import closing, contextmanager
from urllib.parse import quote, urljoin, urlsplit


class SubscriptionError(ValueError):
    """Only messages suitable for returning to the user belong here."""


class SubscriptionTimeout(SubscriptionError):
    """A bounded, read-only import stage exhausted its budget."""


class SubscriptionCancelled(SubscriptionError):
    """The requesting client disconnected before the commit completed."""


def check_cancelled(cancelled):
    if cancelled is not None and cancelled.is_set():
        raise SubscriptionCancelled("客户端已断开，已停止本次操作。")


class _Scope(threading.local):
    expected = None
    cancelled = None


_LIMIT = 4 * 1024 * 1024
_REDIRECTS = 3
DOWNLOAD_SECONDS = 10.0
_DNS_SECONDS = 3.0
_DOWNLOAD_TIMEOUT = "订阅下载超时，请检查网络或使用离线导入。"
_DNS_TIMEOUT = "订阅域名解析超时，请检查网络或使用离线导入。"
_PUBLIC_ONLY = "仅允许使用公网 HTTPS 订阅地址。"
_INVALID = "订阅地址无效，请检查链接。"
_TOO_LARGE = "订阅内容超过 4 MiB，请使用较小的订阅。"
_scope = _Scope()
_slots = threading.BoundedSemaphore(8)


def bounded_read(seconds, message, action, *args, cancelled=None):
    """Time out even OS DNS and trickling HTTP headers. Never run writes here.

    Python cannot cancel getaddrinfo. Limit stranded calls, discard late
    results and keep all state changes on the original caller's thread.
    """
    # Pass only the stop signal into nested download and DNS reads. Never
    # inherit a permission granted in the parent thread's socket audit scope.
    if cancelled is None:
        cancelled = _scope.cancelled
    check_cancelled(cancelled)
    if seconds <= 0:
        raise SubscriptionTimeout(message)
    if not _slots.acquire(blocking=False):
        raise SubscriptionError("订阅处理繁忙，请稍后重试。")
    outcome = Future()

    def run():
        _scope.cancelled = cancelled
        try:
            check_cancelled(cancelled)
            outcome.set_result(action(*args))
        except BaseException as exc:
            outcome.set_exception(exc)
        finally:
            _slots.release()

    try:
        threading.Thread(target=run, daemon=True).start()
    except BaseException:
        _slots.release()
        raise
    deadline = time.monotonic() + seconds
    while True:
        check_cancelled(cancelled)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise SubscriptionTimeout(message)
        done, _ = wait([outcome], timeout=remaining if cancelled is None else min(remaining, 0.05))
        if not done:
            continue
        check_cancelled(cancelled)
        try:
            return outcome.result()
        except TimeoutError:
            raise SubscriptionTimeout(message) from None


def offline_text(content: str) -> str:
    if len(content) > _LIMIT or len(content.encode("utf-8")) > _LIMIT:
        raise SubscriptionError(_TOO_LARGE)
    text = content.removeprefix("\ufeff").strip()
    if not text:
        raise SubscriptionError("订阅内容为空，请粘贴订阅原文。")
    return text


@contextmanager
def _allow(event, args):
    previous = getattr(_scope, "expected", None)
    _scope.expected = (event, args)
    try:
        yield
    finally:
        _scope.expected = previous


def permits(event, args) -> bool:
    """Called by the process audit hook. No allowance during TLS or HTTP."""
    expected = getattr(_scope, "expected", None)
    if expected is None or expected[0] != event:
        return False
    target = expected[1]
    if event == "socket.getaddrinfo":
        # CPython may supply the IDNA name as bytes in audit events.
        return (len(args) == 5 and args[0] in (target[0], target[0].encode("ascii"))
                and args[1:] == target[1:])
    return (event == "socket.connect" and len(args) == 2 and args[0] is target[0]
            and args[1] == target[1])


def _public_ip(ip):
    if (not ip.is_global or ip.is_multicast or ip.is_reserved or ip.is_loopback
            or ip.is_link_local or ip.is_unspecified or ip.is_private):
        raise SubscriptionError(_PUBLIC_ONLY)
    if ip.version == 6:
        # Exclude mapped/transition and scoped addresses, even on older Python.
        if (ip.scope_id or ip not in ipaddress.ip_network("2000::/3")
                or ip.sixtofour or ip.teredo or ip in ipaddress.ip_network("3fff::/20")):
            raise SubscriptionError(_PUBLIC_ONLY)
    elif (ip in ipaddress.ip_network("192.0.0.0/24") or ip in ipaddress.ip_network("192.88.99.0/24")
          or ip == ipaddress.ip_address("168.63.129.16")):
        raise SubscriptionError(_PUBLIC_ONLY)
    return str(ip)


def _resolve(args):
    with _allow("socket.getaddrinfo", args):
        return socket.getaddrinfo(*args)


def _addresses(host, port, deadline):
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None:
        family = socket.AF_INET if literal.version == 4 else socket.AF_INET6
        return [(family, _public_ip(literal))]
    if (len(host) > 253 or "." not in host or host.endswith((".localhost", ".local", ".internal", ".lan"))
            or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part)
                       for part in host.split("."))):
        raise SubscriptionError(_PUBLIC_ONLY)
    args = (host, port, socket.AF_UNSPEC, socket.SOCK_STREAM, socket.IPPROTO_TCP)
    records = bounded_read(min(_DNS_SECONDS, _timeout(deadline)), _DNS_TIMEOUT, _resolve, args)
    # Check the entire answer before connecting. Never let an HTTP library
    # perform a second resolution between validation and the TCP connection.
    targets = []
    for family, _, _, _, address in records:
        ip = ipaddress.ip_address(address[0])
        if (family != (socket.AF_INET if ip.version == 4 else socket.AF_INET6)
                or address[1] != port or any(address[2:])):
            raise SubscriptionError(_PUBLIC_ONLY)
        targets.append((family, _public_ip(ip)))
    if not targets:
        raise SubscriptionError("无法解析订阅域名，请检查地址和网络。")
    # Try the alternate family early when the machine has no working IPv6.
    targets = list(dict.fromkeys(targets))
    for idx, (family, _) in enumerate(targets[1:], 1):
        if family != targets[0][0]:
            targets.insert(1, targets.pop(idx))
            break
    return targets[:4]


def _validate_text(url):
    if (not isinstance(url, str) or not url or len(url) > 8192 or "\\" in url
            or any(ord(c) < 33 or ord(c) == 127 for c in url)):
        raise SubscriptionError(_INVALID)


def _parse(url):
    _validate_text(url)
    parsed = urlsplit(url)
    if parsed.scheme != "https":
        raise SubscriptionError(_PUBLIC_ONLY)
    if not re.fullmatch(r"(?:\[[0-9a-fA-F:.]+\]|[^\[\]:@%]+)(?::[0-9]+)?", parsed.netloc):
        raise SubscriptionError(_INVALID)
    host = parsed.hostname.removesuffix(".").encode("idna").decode("ascii").lower()
    port = 443 if parsed.port is None else parsed.port
    if not port:
        raise SubscriptionError(_INVALID)
    path = quote(parsed.path or "/", safe="/%:@!$&'()*+,;=-._~")
    if parsed.query:
        path += "?" + quote(parsed.query, safe="/?%:@!$&'()*+,;=-._~")
    return host, port, path


def _timeout(deadline):
    check_cancelled(_scope.cancelled)
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError
    return min(remaining, 10)


def _connect(host, port, deadline):
    targets = _addresses(host, port, deadline)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    for index, (family, ip) in enumerate(targets):
        address = (ip, port)
        try:
            with closing(socket.socket(family, socket.SOCK_STREAM)) as raw:
                attempt = min(deadline, time.monotonic() + (2.0 if index + 1 < len(targets) else 4.0))
                raw.settimeout(_timeout(attempt))
                with _allow("socket.connect", (raw, address)):
                    raw.connect(address)
                raw.settimeout(_timeout(attempt))
                return context.wrap_socket(raw, server_hostname=host)
        except ssl.SSLCertVerificationError:
            raise
        except OSError:
            if index + 1 == len(targets):
                raise


def _body(response, deadline):
    length = response.getheader("Content-Length")
    if length is not None:
        if not re.fullmatch(r"[0-9]+", length) or int(length) > _LIMIT:
            raise SubscriptionError(_TOO_LARGE)
    data = bytearray()
    while len(data) <= _LIMIT:
        _timeout(deadline)
        part = response.read1(min(65536, _LIMIT + 1 - len(data)))
        if not part:
            break
        data.extend(part)
    if len(data) > _LIMIT:
        raise SubscriptionError(_TOO_LARGE)
    if length is not None and len(data) != int(length):
        raise SubscriptionError("订阅内容不完整，请重新导入。")
    encoding = response.getheader("Content-Encoding", "identity").strip().lower()
    if encoding == "gzip":
        with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
            data = stream.read(_LIMIT + 1)
        if len(data) > _LIMIT:
            raise SubscriptionError(_TOO_LARGE)
    elif encoding != "identity":
        raise SubscriptionError("订阅内容的压缩格式不受支持。")
    text = data.decode("utf-8-sig")
    if not text.strip():
        raise SubscriptionError("订阅内容为空，请检查订阅是否有效。")
    return text


def _download(url, deadline):
    for hop in range(_REDIRECTS + 1):
        _timeout(deadline)
        host, port, path = _parse(url)
        # The standard HTTP serializer operates on our already verified TLS
        # socket. Disable auto-open so it cannot reconnect by hostname.
        with closing(http.client.HTTPConnection(host, port)) as conn:
            conn.auto_open = False
            conn.sock = _connect(host, port, deadline)
            conn.sock.settimeout(_timeout(deadline))
            authority = f"[{host}]" if ":" in host else host
            conn.request("GET", path, headers={
                "Host": authority if port == 443 else f"{authority}:{port}",
                "User-Agent": "clash.meta", "Accept-Encoding": "identity", "Connection": "close",
            })
            with conn.getresponse() as response:
                if response.status == 200:
                    return _body(response, deadline)
                if response.status not in (301, 302, 303, 307, 308):
                    raise SubscriptionError(f"订阅服务返回 HTTP {response.status}，请检查链接和订阅状态。")
                if hop == _REDIRECTS:
                    raise SubscriptionError("订阅链接重定向次数过多。")
                location = response.getheader("Location")
                _validate_text(location)
                url = urljoin(url, location)


def fetch(url: str) -> str:
    """Fetch one user-supplied subscription without proxies or stored credentials."""
    try:
        return bounded_read(DOWNLOAD_SECONDS, _DOWNLOAD_TIMEOUT, _download,
                            url, time.monotonic() + DOWNLOAD_SECONDS)
    except SubscriptionError:
        raise
    except ssl.SSLCertVerificationError:
        message = "订阅站点证书验证失败，请检查链接和系统时间。"
    except ssl.SSLError:
        message = "无法与订阅站点建立安全连接。"
    except TimeoutError:
        message = _DOWNLOAD_TIMEOUT
    except socket.gaierror:
        message = "无法解析订阅域名，请检查地址和网络。"
    except UnicodeError:
        message = "订阅地址或内容编码无效，请使用 UTF-8 格式。"
    except ValueError:
        message = _INVALID
    except Exception:
        message = "订阅下载失败，请检查链接和网络后重试。"
    # Outside the except clause, so a URL-bearing exception is never chained.
    raise SubscriptionError(message)
