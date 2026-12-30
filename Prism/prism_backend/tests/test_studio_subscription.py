"""Exercise the local importer with in-memory DNS, TCP and TLS fixtures."""
import gzip
import io
import socket
import ssl
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock

import pytest

from fastapi_app.services import studio_subscription as sub


_URL = "https://feed.example.invalid/import?token=private-fixture"
_IP = "93.184.216.34"


def _reply(body=b"fixture", status=200, headers=b""):
    return b"HTTP/1.1 %d Fixture\r\n" % status + headers + b"\r\n" + body


@pytest.fixture
def wire(monkeypatch):
    trace = {"lookups": [], "connects": [], "requests": [], "tls": [], "responses": [_reply()],
             "ips": [_IP]}

    def resolve(*args):
        host, port, family, kind, protocol = args
        trace["lookups"].append(host)
        assert sub.permits("socket.getaddrinfo", args)
        assert sub.permits("socket.getaddrinfo", (host.encode(), *args[1:]))
        assert not sub.permits("socket.getaddrinfo", ("other.invalid", *args[1:]))
        assert not sub.permits("socket.getaddrinfo", (host, port + 1, family, kind, protocol))
        assert not sub.permits("socket.connect", (None, (_IP, port)))
        with ThreadPoolExecutor(1) as pool:
            assert not pool.submit(sub.permits, "socket.getaddrinfo", args).result()
        return [(socket.AF_INET6 if ":" in ip else socket.AF_INET, kind, protocol, "", (ip, port))
                for ip in trace["ips"]]

    class FakeSocket:
        def __init__(self, *args):
            self.sent = b""

        def settimeout(self, seconds):
            assert 0 < seconds <= 20

        def connect(self, address):
            trace["connects"].append(address)
            assert sub.permits("socket.connect", (self, address))
            assert not sub.permits("socket.connect", (object(), address))
            assert not sub.permits("socket.connect", (self, ("127.0.0.1", address[1])))
            assert not sub.permits("socket.connect", (self, (address[0], address[1] + 1)))
            assert not sub.permits("socket.getaddrinfo", (address[0], *address))
            with ThreadPoolExecutor(1) as pool:
                assert not pool.submit(sub.permits, "socket.connect", (self, address)).result()

        def sendall(self, data):
            self.sent += data

        def makefile(self, *args):
            trace["requests"].append(self.sent)
            return io.BytesIO(trace["responses"].pop(0))

        def close(self):
            pass

    def wrap(context, raw, *, server_hostname):
        assert context.check_hostname
        assert context.verify_mode == ssl.CERT_REQUIRED
        assert not sub.permits("socket.connect", (raw, trace["connects"][-1]))
        trace["tls"].append(server_hostname)
        return raw

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    monkeypatch.setattr(socket, "socket", FakeSocket)
    monkeypatch.setattr(ssl.SSLContext, "load_default_certs", Mock())
    monkeypatch.setattr(ssl.SSLContext, "wrap_socket", wrap)
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.example.invalid:9090")
    return trace


def test_pinned_connection_and_thread_local_scope(wire):
    assert sub.fetch(_URL) == "fixture"
    assert wire["lookups"] == wire["tls"] == ["feed.example.invalid"]
    assert wire["connects"] == [(_IP, 443)]
    ssl.SSLContext.load_default_certs.assert_called_once()
    request, = wire["requests"]
    assert request.startswith(b"GET /import?token=private-fixture HTTP/1.1")
    assert b"Host: feed.example.invalid\r\n" in request and b"clash.meta" in request
    assert b"Authorization" not in request and b"Cookie" not in request
    assert sub._scope.expected is None


@pytest.mark.parametrize("url", [
    "http://feed.example.invalid/", "file:///tmp/example", "https://localhost/",
    "https://proxy.local/", "https://feed.example.invalid:0/", "https://feed.example.invalid:65536/",
    "https://user:private-fixture@feed.example.invalid/", "https://feed.example.invalid\\@host/",
    "https://feed.example.invalid/\r\nY: test", "https://[::1]/", "https://[fe80::1%25en0]/",
    "https://127.0.0.1/", "https://169.254.169.254/", "https://[::ffff:127.0.0.1]/",
    "https://[64:ff9b::7f00:1]/", "https://[2002:7f00:1::]/", "https://[ff02::1]/",
])
def test_invalid_urls_never_resolve_or_connect(wire, url):
    with pytest.raises(sub.SubscriptionError) as exc:
        sub.fetch(url)
    assert "private-fixture" not in str(exc.value)
    assert not wire["lookups"] and not wire["connects"]


@pytest.mark.parametrize("bad", [
    "0.0.0.0", "127.1.2.3", "10.0.0.1", "100.64.0.1", "172.16.1.1", "192.168.1.1",
    "169.254.169.254", "224.0.0.1", "::1", "fe80::1", "fd00::1", "::ffff:192.168.0.1",
])
def test_any_nonpublic_dns_answer_rejects_entire_hop(wire, bad):
    wire["ips"].append(bad)
    with pytest.raises(sub.SubscriptionError, match="公网"):
        sub.fetch(_URL)
    assert not wire["connects"]
    assert sub._scope.expected is None


def test_redirects_resolve_each_host_and_do_not_forward_credentials(wire):
    wire["responses"] = [
        _reply(status=302, headers=b"Location: /next\r\n"),
        _reply(status=307, headers=b"Location: https://cdn.example.invalid:8443/final\r\nSet-Cookie: x=y\r\n"),
        _reply(gzip.compress("订阅内容".encode()), headers=b"Content-Encoding: gzip\r\n"),
    ]
    assert sub.fetch(_URL) == "订阅内容"
    assert wire["lookups"] == wire["tls"] == ["feed.example.invalid"] * 2 + ["cdn.example.invalid"]
    assert wire["connects"][-1] == (_IP, 8443)
    last = wire["requests"][-1]
    assert b"Host: cdn.example.invalid:8443" in last
    assert b"Cookie" not in last and b"private-fixture" not in last


@pytest.mark.parametrize("location", [
    b"http://other.example.invalid/", b"//127.0.0.1/", b"https://[::1]/",
    b"https://name:private-fixture@other.example.invalid/",
])
def test_redirect_cannot_enter_private_network_or_downgrade(wire, location):
    wire["responses"] = [_reply(status=302, headers=b"Location: " + location + b"\r\n")]
    with pytest.raises(sub.SubscriptionError):
        sub.fetch(_URL)
    assert len(wire["connects"]) == 1


def test_redirect_loop_stops(wire):
    wire["responses"] = [_reply(status=301, headers=b"Location: /loop\r\n")] * 10
    with pytest.raises(sub.SubscriptionError, match="重定向"):
        sub.fetch(_URL)
    assert len(wire["connects"]) == 4


@pytest.mark.parametrize("reply", [
    _reply(b"x" * 129), _reply(headers=b"Content-Length: 129\r\n"),
    _reply(gzip.compress(b"x" * 129), headers=b"Content-Encoding: gzip\r\n"),
])
def test_response_limits_apply_before_and_after_decompression(wire, monkeypatch, reply):
    monkeypatch.setattr(sub, "_LIMIT", 128)
    wire["responses"] = [reply]
    with pytest.raises(sub.SubscriptionError, match="超过"):
        sub.fetch(_URL)


def test_tls_failure_never_exposes_url_or_retries_without_verification(wire, monkeypatch):
    monkeypatch.setattr(ssl.SSLContext, "wrap_socket", Mock(side_effect=ssl.SSLCertVerificationError(_URL)))
    with pytest.raises(sub.SubscriptionError, match="证书") as exc:
        sub.fetch(_URL)
    assert exc.value.__context__ is None and "private-fixture" not in str(exc.value)
    assert len(wire["connects"]) == 1 and not wire["requests"]
    assert sub._scope.expected is None


def test_slow_resolver_times_out_before_any_connection(wire, monkeypatch):
    blocked = threading.Event()
    completed = threading.Event()
    resolve = socket.getaddrinfo

    def slow(*args):
        blocked.wait(1.5)
        try:
            return resolve(*args)
        finally:
            completed.set()

    monkeypatch.setattr(socket, "getaddrinfo", slow)
    monkeypatch.setattr(sub, "_DNS_SECONDS", 0.05)
    start = time.monotonic()
    try:
        with pytest.raises(sub.SubscriptionTimeout, match="域名解析超时") as error:
            sub.fetch(_URL)
        assert time.monotonic() - start < 1 and "private" not in str(error.value)
    finally:
        blocked.set()
    assert completed.wait(1) and not wire["connects"]


def test_disconnect_while_resolving_discards_dns_result_without_connecting(wire, monkeypatch):
    entered, release, finished = threading.Event(), threading.Event(), threading.Event()
    cancelled, download_done = threading.Event(), threading.Event()
    resolve, download = socket.getaddrinfo, sub._download

    def stalled_resolve(*args):
        entered.set()
        try:
            release.wait(3)
            return resolve(*args)
        finally:
            finished.set()

    def watch_download(*args):
        try:
            return download(*args)
        finally:
            download_done.set()

    monkeypatch.setattr(socket, "getaddrinfo", stalled_resolve)
    monkeypatch.setattr(sub, "_download", watch_download)
    with ThreadPoolExecutor(1) as worker:
        task = worker.submit(sub.bounded_read, 4, "timeout", sub.fetch, _URL, cancelled=cancelled)
        try:
            assert entered.wait(1)
            cancelled.set()
            with pytest.raises(sub.SubscriptionCancelled):
                task.result(timeout=1)
            assert download_done.wait(1)
            assert not finished.is_set()
        finally:
            release.set()
    assert finished.wait(1)
    assert wire["lookups"] == ["feed.example.invalid"]
    assert not wire["connects"] and not wire["requests"]


def test_stalled_response_headers_do_not_extend_the_download_budget(wire, monkeypatch):
    blocked = threading.Event()
    finished = threading.Event()
    send = socket.socket.makefile

    def delayed_response(self, *args):
        blocked.wait(1.5)
        try:
            return send(self, *args)
        finally:
            finished.set()

    wire["responses"] = [_reply(status=302, headers=b"Location: /later\r\n")]
    monkeypatch.setattr(socket.socket, "makefile", delayed_response)
    monkeypatch.setattr(sub, "DOWNLOAD_SECONDS", 0.10)
    try:
        with pytest.raises(sub.SubscriptionTimeout, match="下载超时"):
            sub.fetch(_URL)
    finally:
        blocked.set()
    assert finished.wait(1)
    assert wire["lookups"] == ["feed.example.invalid"]


def test_unreachable_ipv6_falls_back_without_exhausting_all_records(wire, monkeypatch):
    connect = socket.socket.connect
    wire["ips"] = [f"2606:4700:4700::{n}" for n in range(1, 6)] + [_IP]

    def fail_v6(self, address):
        connect(self, address)
        if ":" in address[0]:
            raise TimeoutError

    monkeypatch.setattr(socket.socket, "connect", fail_v6)
    assert sub.fetch(_URL) == "fixture"
    assert wire["connects"] == [(wire["ips"][0], 443), (_IP, 443)]
    wire["ips"].append("127.0.0.1")
    with pytest.raises(sub.SubscriptionError, match="公网"):
        sub.fetch(_URL)
    assert len(wire["connects"]) == 2


def test_offline_limit_counts_utf8_bytes():
    assert sub._LIMIT == 4 * 1024 * 1024
    content = "字" * (sub._LIMIT // 3)
    assert sub.offline_text(content + "a") == content + "a"
    with pytest.raises(sub.SubscriptionError, match="4 MiB"):
        sub.offline_text(content + "字")
