"""Exercise the real project-local gateway against two synthetic loopback nodes."""
import asyncio
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import secrets
from pathlib import Path
import socket
import subprocess
import threading
import time
from types import SimpleNamespace
from unittest.mock import Mock

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import pytest
import requests
import uvicorn
import yaml

from fastapi_app.api.v1.persona_proxy.router import _execute, router
from fastapi_app.services import persona_proxy_gateway as gw

ROOT = Path(__file__).resolve().parents[3]
API = "/persona-proxy"
FEED = "https://example.invalid/test-only/?fixture=private"
CONTENT = ("# private-text-marker\nallow-lan: true\nproxies:\n"
           "- {name: 测试, type: http, server: node.invalid, port: 12345}\n")


def free_port():
    with socket.socket() as handle:
        handle.bind(("127.0.0.1", 0))
        return handle.getsockname()[1]


def free_mixed_range():
    # Windows can reserve a UDP range independently of ephemeral TCP ports.
    for _ in range(100):
        base = 18000 + secrets.randbelow(28000)
        try:
            with ExitStack() as stack:
                for port in range(base, base + 3):
                    for kind in (socket.SOCK_STREAM, socket.SOCK_DGRAM):
                        stack.enter_context(socket.socket(socket.AF_INET, kind)).bind(("127.0.0.1", port))
                return base
        except OSError:
            continue
    pytest.fail("No contiguous TCP+UDP test ports available")


@pytest.fixture
def studio(tmp_path, monkeypatch):
    monkeypatch.setattr(gw, "_LOCAL", True)
    monkeypatch.delenv("PRISM_GATEWAY_PROCESS_FILE", raising=False)
    monkeypatch.setattr(gw, "PROXIES_DIR", tmp_path)
    for key, name in [("STATE_PATH", "gateway.json"), ("CONFIG_PATH", "config.yaml"), ("NODES_PATH", "nodes.yaml")]:
        monkeypatch.setattr(gw, key, tmp_path / name)
    monkeypatch.setattr(gw, "CONTROLLER_URL", f"http://127.0.0.1:{free_port()}")
    monkeypatch.setattr(gw, "BASE_PORT", free_mixed_range())
    gw.initialize()
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        yield client


def test_worker_saturation_does_not_queue_a_late_import():
    action = Mock()
    release = threading.Event()

    async def run():
        loop = asyncio.get_running_loop()
        loop.set_default_executor(ThreadPoolExecutor(max_workers=1))
        occupied = loop.run_in_executor(None, release.wait, 4)
        try:
            with pytest.raises(HTTPException) as failure:
                await asyncio.wait_for(_execute(action), timeout=2)
            assert failure.value.status_code == 504
        finally:
            release.set()
            await occupied
        await asyncio.to_thread(lambda: None)

    asyncio.run(run())
    action.assert_not_called()


def test_admitted_operation_gets_time_to_complete():
    def apply():
        time.sleep(0.65)
        return "ready"

    assert asyncio.run(_execute(apply))["result"] == "ready"


def test_hide_failed_subscription(studio, monkeypatch):
    def fail(url):
        raise OSError("network error: " + url)
    monkeypatch.setattr(gw, "fetch_subscription", fail)
    result = studio.put(API + "/subscription", json={"url": FEED})
    assert result.status_code == 502 and "private" not in result.text
    assert not gw.STATE_PATH.exists()


def test_base64_and_structured_nodes():
    link = "ss://" + base64.urlsafe_b64encode(b"aes-256-gcm:001234").decode() + "@node.invalid:12345#test"
    text = base64.b64encode(link.encode()).decode()
    node, = gw.parse_subscription(text)
    assert node["password"] == "001234" and node["port"] == 12345
    with pytest.raises(gw.GatewayError):
        gw._normalize_nodes([dict(node, port=-1)])


def test_pasted_text_skips_download_validates_and_never_stores_source(studio, monkeypatch):
    fetch = Mock(side_effect=AssertionError("unexpected download"))
    monkeypatch.setattr(gw, "fetch_subscription", fetch)
    monkeypatch.setattr(gw, "_online", lambda: True)
    reload = Mock(return_value={"ok": True, "http": 204})
    monkeypatch.setattr(gw, "_reload", reload)
    response = studio.put(API + "/subscription", json={"content": "\ufeff" + CONTENT})
    assert response.status_code == 200
    assert response.json()["result"]["port_map"] == {"测试": gw.BASE_PORT}
    assert not yaml.safe_load(gw.CONFIG_PATH.read_bytes())["allow-lan"]
    before = {p: p.read_bytes() for p in gw.PROXIES_DIR.iterdir()}
    assert all(b"private-text-marker" not in payload for payload in before.values())
    for payload in ({"url": FEED, "content": CONTENT}, {"url": None, "content": CONTENT},
                    {"url": [FEED]}, {}, {"content": "  "}, {"content": {"secret": CONTENT}},
                    {"content": FEED}, {"content": CONTENT.replace("12345", "-1")}):
        error = studio.put(API + "/subscription", json=payload)
        assert error.status_code in (400, 409) and "private" not in error.text
    monkeypatch.setattr(gw.studio_subscription, "_LIMIT", 80)
    error = studio.put(API + "/subscription", json={"content": CONTENT})
    assert error.status_code == 400 and "4 MiB" in error.text
    monkeypatch.setattr(gw, "_LOCAL", False)
    assert studio.put(API + "/subscription", json={"content": CONTENT}).status_code == 400
    fetch.assert_not_called()
    reload.assert_called_once()
    assert before == {p: p.read_bytes() for p in gw.PROXIES_DIR.iterdir()}


def test_late_parser_result_cannot_commit(studio, monkeypatch):
    blocked = threading.Event()
    finished = threading.Event()
    apply = Mock()
    parse = gw.parse_subscription

    def slow(text):
        blocked.wait(1.5)
        try:
            return parse(text)
        finally:
            finished.set()

    monkeypatch.setattr(gw, "_PREPARE_SECONDS", 0.06)
    monkeypatch.setattr(gw, "parse_subscription", slow)
    monkeypatch.setattr(gw, "_apply", apply)
    previous = gw.CONFIG_PATH.read_bytes()
    try:
        result = studio.put(API + "/subscription", json={"content": CONTENT})
        assert result.status_code == 504 and "解析超时" in result.text and "private" not in result.text
    finally:
        blocked.set()
    assert finished.wait(1)
    apply.assert_not_called()
    assert gw.CONFIG_PATH.read_bytes() == previous and not gw.STATE_PATH.exists()


def test_timeout_rolls_back_before_responding(studio, monkeypatch):
    monkeypatch.setattr(gw, "_online", lambda: True)
    previous = gw.CONFIG_PATH.read_bytes()
    controller = Mock(side_effect=[requests.Timeout(FEED), SimpleNamespace(status_code=204)])
    monkeypatch.setattr(gw, "_request", controller)
    result = studio.put(API + "/subscription", json={"content": CONTENT})
    assert result.status_code == 504 and "private" not in result.text
    assert controller.call_count == 2
    assert controller.call_args.kwargs["json"]["payload"].encode() == previous
    assert gw.CONFIG_PATH.read_bytes() == previous and not gw.STATE_PATH.exists()


def test_no_mutations_queued_behind_an_active_import(studio, monkeypatch):
    monkeypatch.setattr(gw, "_online", lambda: False)
    with gw._mutation():
        assert studio.put(API + "/subscription", json={"content": CONTENT}).status_code == 409
        assert studio.delete(API + "/subscription").status_code == 409
        assert studio.post(API + "/reload").status_code == 409
        assert studio.get(API).status_code == 200
    assert not gw.STATE_PATH.exists()


def test_port_checks_share_a_deadline_and_only_retry_failed_nodes(monkeypatch):
    release = threading.Event()
    monkeypatch.setattr(gw, "_check_one_port", lambda port: release.wait(2))
    start = time.monotonic()
    try:
        result = gw._ports({str(idx): idx for idx in range(100)}, 0.04)
        assert time.monotonic() - start < 1 and len(result) == 100 and not any(result.values())
    finally:
        release.set()
    monkeypatch.setattr(gw, "_request", Mock(return_value=SimpleNamespace(status_code=204)))
    ports = Mock(side_effect=[{"one": True, "two": False}, {"two": True}])
    monkeypatch.setattr(gw, "_ports", ports)
    assert gw._reload("synthetic", {"one": 1, "two": 2})["ok"]
    assert ports.call_args.args[0] == {"two": 2}


def test_managed_gateway_counts_only_complete_pairs_and_rejects_partial_retirement(monkeypatch):
    probe = Mock(return_value=True)
    monkeypatch.setattr(gw, "_check_one_port", probe)
    monkeypatch.setattr(gw, "_managed_listeners", lambda: ({8001, 8002}, {8001, 8003}))
    assert gw._ports({"a": 8001, "b": 8002, "c": 8003, "d": 8004}) == {
        "a": True, "b": False, "c": False, "d": False,
    }
    probe.assert_called_once_with(8001)
    with pytest.raises(gw.GatewayError, match="旧节点端口"):
        gw._wait_retired({"udp": 8003}, {}, time.monotonic() + 2)


def test_retired_listener_is_rechecked_without_touching_retained_port(monkeypatch):
    probe = Mock(side_effect=[True, True, False])
    monkeypatch.setattr(gw, "_check_one_port", probe)
    gw._wait_retired({"first": 8001, "second": 8002}, {"new": 8001}, time.monotonic() + 3)
    assert [c.args for c in probe.call_args_list] == [(8002,)] * 3


def test_stuck_old_listener_does_not_commit_a_clear(studio, monkeypatch):
    previous = gw.CONFIG_PATH.read_bytes()
    existing = {"original": gw.BASE_PORT}
    state = json.dumps({"port_map": existing})
    gw.STATE_PATH.write_text(state, encoding="utf8")
    monkeypatch.setattr(gw, "_online", lambda: True)
    monkeypatch.setattr(gw, "_check_one_port", lambda port: True)
    reload = Mock(return_value={"ok": True, "http": 204})
    monkeypatch.setattr(gw, "_reload", reload)
    reply = studio.delete(API + "/subscription")
    assert reply.status_code == 409 and "旧节点端口" in reply.text
    assert reload.call_count == 2 and reload.call_args.args[1] == existing
    assert gw.CONFIG_PATH.read_bytes() == previous and gw.STATE_PATH.read_text(encoding="utf8") == state


def test_queued_probe_is_not_a_closed_port(monkeypatch):
    import concurrent.futures
    future = concurrent.futures.Future()
    monkeypatch.setattr(gw, "_PORT_POOL", Mock(submit=Mock(return_value=future)))
    with pytest.raises(gw.studio_subscription.SubscriptionTimeout):
        gw._wait_retired({"old": 8002}, {}, time.monotonic() + 0.12)
    assert future.cancelled()


def _traffic(port):
    with requests.Session() as client:
        client.trust_env = False
        response = client.get("http://127.0.0.1:1/fixture", timeout=2,
                              proxies={"http": f"http://127.0.0.1:{port}"})
        response.raise_for_status()
        return response.text


@pytest.fixture
def live_gateway(studio, monkeypatch):
    exe = ROOT / "tools/mihomo/mihomo.exe"
    assert exe.exists()
    with ExitStack() as stack:
        nodes = []
        for label in ("first", "second"):
            class Node(BaseHTTPRequestHandler):
                def do_CONNECT(self):
                    # The gateway opens an HTTP CONNECT tunnel even for plain
                    # HTTP. Terminate it here, without ever dialing a target.
                    self.send_response(200)
                    self.end_headers()
                    self.handle_one_request()

                def do_GET(self):
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(self.server.label.encode())
                def log_message(self, *args):
                    pass
            node = ThreadingHTTPServer(("127.0.0.1", 0), Node)
            node.label = label
            stack.callback(node.server_close)
            threading.Thread(target=node.serve_forever, daemon=True).start()
            stack.callback(node.shutdown)
            nodes.append({"type": "http", "name": '测试: "模拟" #1', "server": "127.0.0.1", "port": node.server_port})
        text = yaml.safe_dump({"proxies": nodes, "allow-lan": True, "tun": {"enable": True}})
        monkeypatch.setattr(gw, "fetch_subscription", lambda url: text)
        proc = subprocess.Popen([str(exe), "-d", ".", "-f", "config.yaml"], cwd=gw.PROXIES_DIR,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                creationflags=subprocess.CREATE_NO_WINDOW)
        stack.callback(proc.wait, 6)
        stack.callback(proc.terminate)
        marker = gw.PROXIES_DIR / "gateway.process.json"
        marker.write_text(json.dumps({"id": proc.pid, "path": str(exe)}), encoding="utf-8-sig")
        monkeypatch.setenv("PRISM_GATEWAY_PROCESS_FILE", str(marker))
        for _ in range(35):
            if gw._online():
                break
            assert proc.poll() is None
            time.sleep(0.15)
        assert gw._online()
        sent = studio.put(API + "/subscription", json={"url": FEED})
        assert sent.status_code == 200, sent.text
        res = sent.json()["result"]
        assert res["total_nodes"] == 2 and res["reload"]["ok"]
        ports = list(res["port_map"].values())
        cfg = yaml.safe_load(gw.CONFIG_PATH.read_bytes())
        assert not cfg["allow-lan"] and "tun" not in cfg
        assert all(item["listen"] == "127.0.0.1" for item in cfg["listeners"])
        current = studio.get(API)
        assert all(current.json()["result"]["ports"].values())
        assert "private" not in current.text + sent.text + gw.STATE_PATH.read_text()
        assert [_traffic(p) for p in ports] == ["first", "second"]
        yield SimpleNamespace(ports=ports, nodes=nodes, mapping=res["port_map"])


@pytest.mark.parametrize("kind", [socket.SOCK_DGRAM, socket.SOCK_STREAM])
def test_occupied_mixed_port_refuses_entire_update(studio, live_gateway, monkeypatch, kind):
    old = {p: p.read_bytes() for p in (gw.CONFIG_PATH, gw.NODES_PATH, gw.STATE_PATH)}
    new_port = gw.BASE_PORT + 2
    extra = dict(live_gateway.nodes[0], name="third")
    content = yaml.safe_dump({"proxies": [*live_gateway.nodes, extra]})
    reload = Mock(wraps=gw._reload)
    monkeypatch.setattr(gw, "_reload", reload)
    with socket.socket(socket.AF_INET, kind) as busy:
        busy.bind(("127.0.0.1", new_port))
        reply = studio.put(API + "/subscription", json={"content": content})
        assert reply.status_code == 409 and str(new_port) in reply.text
        reload.assert_not_called()
        assert all(p.read_bytes() == value for p, value in old.items())
        assert not gw._check_one_port(new_port)
        assert [_traffic(p) for p in live_gateway.ports] == ["first", "second"]
    assert studio.put(API + "/subscription", json={"content": content}).status_code == 200
    assert _traffic(new_port) == "first"
    assert studio.delete(API + "/subscription").status_code == 200
    assert not any(gw._check_one_port(p) for p in [*live_gateway.ports, new_port])
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as freed:
        freed.bind(("127.0.0.1", new_port))


def test_gateway_real_import_reload_rollback_clear(studio, live_gateway, monkeypatch):
    ports = live_gateway.ports
    assert studio.post(API + "/reload").json()["result"]["reload"]["ok"]
    previous = gw.CONFIG_PATH.read_bytes()
    original_reload = gw._reload

    def fail_once(config, mapping):
        if len(mapping) == 1:
            raise gw.GatewayError("fixture")
        return original_reload(config, mapping)

    monkeypatch.setattr(gw, "_reload", fail_once)
    text = yaml.safe_dump({"proxies": live_gateway.nodes[:1]})
    assert studio.put(API + "/subscription", json={"content": text}).status_code == 409
    assert gw.CONFIG_PATH.read_bytes() == previous and all(gw.current_status()["ports"].values())
    cleared = studio.delete(API + "/subscription")
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["result"]["cleared"]
    assert not gw.current_status()["port_map"]
    assert not any(gw._check_one_port(p) for p in ports)
    assert studio.post(API + "/reload").status_code == 409


@pytest.fixture
def upstream(studio):
    """Real loopback path: closing a client socket must produce http.disconnect."""
    observed = threading.Event()
    finished = threading.Event()

    async def app(scope, receive, send):
        async def watched():
            message = await receive()
            if message["type"] == "http.disconnect":
                observed.set()
            return message

        try:
            await studio.app(scope, watched, send)
        finally:
            finished.set()

    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    address = listener.getsockname()
    server = uvicorn.Server(uvicorn.Config(
        app, loop="asyncio", lifespan="off", ws="none", log_config=None,
        proxy_headers=False, access_log=False, timeout_graceful_shutdown=2,
    ))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()

    def submit(text):
        body = json.dumps({"content": text}).encode()
        stream = socket.create_connection(address, timeout=2)
        stream.sendall((f"PUT {API}/subscription HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                        f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n").encode() + body)
        return stream

    try:
        for _ in range(100):
            if server.started:
                break
            time.sleep(0.02)
        assert server.started
        yield SimpleNamespace(submit=submit, observed=observed, finished=finished)
    finally:
        server.should_exit = True
        thread.join(5)
        listener.close()
        assert not thread.is_alive()


def test_disconnect_during_preparation_releases_lock_before_parser_finishes(upstream, monkeypatch):
    started, release, finished = threading.Event(), threading.Event(), threading.Event()
    parse = gw.parse_subscription
    previous = gw.CONFIG_PATH.read_bytes()

    def paused(text):
        started.set()
        try:
            release.wait(5)
            return parse(text)
        finally:
            finished.set()

    monkeypatch.setattr(gw, "parse_subscription", paused)
    apply = Mock()
    monkeypatch.setattr(gw, "_apply", apply)
    try:
        with upstream.submit(CONTENT):
            assert started.wait(2)
        assert upstream.observed.wait(1)
        assert upstream.finished.wait(1)
        assert not finished.is_set() and not gw._LOCK.locked()
    finally:
        release.set()
    assert finished.wait(1)
    apply.assert_not_called()
    assert gw.CONFIG_PATH.read_bytes() == previous and not gw.STATE_PATH.exists()


@pytest.fixture
def delayed_ack(live_gateway, monkeypatch):
    """Forward real PUTs to Mihomo, delaying only the first acknowledgement."""
    applied, release, restored = threading.Event(), threading.Event(), threading.Event()
    target = gw.CONTROLLER_URL
    controller_port = int(target.rsplit(":", 1)[1])
    statuses = []

    class Relay(BaseHTTPRequestHandler):
        def do_PUT(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            controller = HTTPConnection("127.0.0.1", controller_port, timeout=3)
            try:
                controller.request("PUT", self.path, body, {
                    "Content-Type": "application/json",
                    "Authorization": self.headers["Authorization"],
                })
                response = controller.getresponse()
                status = response.status
                response.read()
            finally:
                controller.close()
            statuses.append(status)
            if status in (200, 204):
                if len(statuses) == 1:
                    applied.set()
                    release.wait(8)
                else:
                    restored.set()
            try:
                self.send_response(status)
                self.send_header("Content-Length", "0")
                self.end_headers()
            except OSError:
                # The upstream client has already timed out on the first PUT.
                pass

        def log_message(self, *args):
            pass

    relay = ThreadingHTTPServer(("127.0.0.1", 0), Relay)
    thread = threading.Thread(target=relay.serve_forever, daemon=True)
    thread.start()
    send = requests.adapters.HTTPAdapter.send

    def route_put(adapter, request, **options):
        # The config itself must still name the isolated Mihomo instance.
        if request.method == "PUT" and request.url == target + "/configs?force=true":
            request.url = f"http://127.0.0.1:{relay.server_port}/configs?force=true"
        return send(adapter, request, **options)

    monkeypatch.setattr(requests.adapters.HTTPAdapter, "send", route_put)
    try:
        yield SimpleNamespace(applied=applied, release=release, restored=restored, statuses=statuses)
    finally:
        release.set()
        relay.shutdown()
        relay.server_close()
        thread.join(2)


@pytest.mark.parametrize("disconnect", [False, True], ids=["controller-timeout", "client-disconnect"])
def test_real_gateway_restores_applied_config_after_lost_ack(
        studio, live_gateway, delayed_ack, upstream, disconnect):
    old = {p: p.read_bytes() for p in (gw.CONFIG_PATH, gw.NODES_PATH, gw.STATE_PATH)}
    first, second = live_gateway.ports
    # The new config routes the first port to the second node and drops the second port.
    candidate = yaml.safe_dump({"proxies": live_gateway.nodes[1:]})
    with ExitStack() as stack:
        stack.callback(delayed_ack.release.set)
        if disconnect:
            stream = stack.enter_context(upstream.submit(candidate))
        else:
            pool = stack.enter_context(ThreadPoolExecutor(1))
            result = pool.submit(studio.put, API + "/subscription", json={"content": candidate})

        assert delayed_ack.applied.wait(3)
        # Prove that this is compensating a live change, not merely a refused PUT.
        assert _traffic(first) == "second"
        # The relay is holding the controller's HTTP reply. The normal
        # post-ack verification cannot run yet, so observe the live removal
        # independently while the changed configuration is still active.
        until = time.monotonic() + 0.85
        while gw._check_one_port(second) and time.monotonic() < until:
            time.sleep(0.04)
        assert not gw._check_one_port(second)
        assert all(p.read_bytes() == payload for p, payload in old.items())
        if disconnect:
            stream.close()
            assert upstream.observed.wait(1)
            delayed_ack.release.set()
            assert upstream.finished.wait(4)
        else:
            response = result.result(timeout=6)
            assert response.status_code == 504 and "超时" in response.text
        assert delayed_ack.restored.is_set()
        assert len(delayed_ack.statuses) == 2
    assert not gw._LOCK.locked()
    assert all(p.read_bytes() == payload for p, payload in old.items())
    state = studio.get(API).json()["result"]
    assert state["port_map"] == live_gateway.mapping and all(state["ports"].values())
    assert [_traffic(first), _traffic(second)] == ["first", "second"]


def test_disconnect_between_file_replacements_rolls_back_disk_and_controller(studio, monkeypatch):
    cancelled = threading.Event()
    monkeypatch.setattr(gw, "_online", lambda: True)
    reload = Mock(return_value={"ok": True, "http": 204})
    monkeypatch.setattr(gw, "_reload", reload)
    assert studio.put(API + "/subscription", json={"content": CONTENT}).status_code == 200
    old = {p: p.read_bytes() for p in (gw.CONFIG_PATH, gw.NODES_PATH, gw.STATE_PATH)}
    atomic = gw._atomic

    def replace(path, payload):
        atomic(path, payload)
        if path == gw.NODES_PATH:
            cancelled.set()

    monkeypatch.setattr(gw, "_atomic", replace)
    with pytest.raises(gw.studio_subscription.SubscriptionCancelled):
        gw.clear_subscription(cancelled=cancelled)
    assert all(p.read_bytes() == payload for p, payload in old.items())
    assert reload.call_count == 3 and reload.call_args.args[0].encode() == old[gw.CONFIG_PATH]


def test_disconnect_after_state_marker_keeps_the_fully_committed_configuration(studio, monkeypatch):
    cancelled = threading.Event()
    monkeypatch.setattr(gw, "_online", lambda: True)
    reload = Mock(return_value={"ok": True, "http": 204})
    monkeypatch.setattr(gw, "_reload", reload)
    atomic = gw._atomic

    def replace(path, payload):
        atomic(path, payload)
        if path == gw.STATE_PATH:
            cancelled.set()

    monkeypatch.setattr(gw, "_atomic", replace)
    result = gw.generate_and_reload(content=CONTENT, cancelled=cancelled)
    assert cancelled.is_set() and result["reload"]["ok"]
    reload.assert_called_once()
    config, mapping = reload.call_args.args
    assert json.loads(gw.STATE_PATH.read_bytes())["port_map"] == result["port_map"] == mapping
    assert gw.CONFIG_PATH.read_bytes() == config.encode()
    assert yaml.safe_load(gw.NODES_PATH.read_bytes())["proxies"] == yaml.safe_load(config)["proxies"]


def test_disk_rollback_failure_still_restores_live_controller(studio, monkeypatch):
    monkeypatch.setattr(gw, "_online", lambda: True)
    reload = Mock(return_value={"ok": True, "http": 204})
    monkeypatch.setattr(gw, "_reload", reload)
    original = gw.CONFIG_PATH.read_bytes()
    atomic = gw._atomic

    def faulty_disk(path, payload):
        if path == gw.NODES_PATH or (path == gw.CONFIG_PATH and payload == original):
            raise OSError("synthetic disk failure")
        atomic(path, payload)

    monkeypatch.setattr(gw, "_atomic", faulty_disk)
    result = studio.put(API + "/subscription", json={"content": CONTENT})
    assert result.status_code == 409 and "文件恢复失败" in result.text
    assert reload.call_count == 2 and reload.call_args.args[0].encode() == original
