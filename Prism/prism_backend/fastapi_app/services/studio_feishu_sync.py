"""User-confirmed single-table export from the local studio, never a background job."""
from __future__ import annotations

import asyncio
import hashlib
import http.client
import json
import re
import secrets
import threading
import time
from contextlib import closing
from datetime import datetime

import httpx

from fastapi_app.services import feishu_table_sync as tables, studio_subscription as https

# Deliberately do not use configured bots, sync state, webhooks or document permissions.
_HOST = "open.feishu.cn"
_API = "https://open.feishu.cn/open-apis"
_ID = r"[A-Za-z0-9_-]{1,128}"
_LINK = re.compile(r"https://(?:[a-zA-Z0-9-]{1,63}\.)?feishu\.cn/(base|sheets)/([a-zA-Z0-9]{8,128})/?")
_PATH = re.compile(
    r"/auth/v3/tenant_access_token/internal"
    rf"|/bitable/v1/apps/{_ID}/tables(?:/{_ID}/records/batch_create)?"
    rf"|/sheets/v2/spreadsheets/{_ID}/(?:sheets_batch_update|values_batch_update)"
)
_SELECTION = {"workspace_id", "dataset", "target", "destination", "rows"}
_TTL = 300
_tickets: dict[str, tuple[float, str, str]] = {}
_lock = threading.Lock()
_slot = threading.BoundedSemaphore(1)


class SyncError(Exception):
    """Only non-sensitive codes are allowed across the HTTP boundary."""

    def __init__(self, reason: str, status: int = 400):
        super().__init__(reason)
        self.reason = reason
        self.status = status


def _snapshot(selection: dict):
    dataset = selection["dataset"]
    target = selection["target"]
    dest = selection["destination"]
    if not isinstance(dataset, str) or dataset not in tables._LOCAL_EXPORTS or target not in ("bitable", "sheet"):
        raise SyncError("invalid")
    link = _LINK.fullmatch(dest) if isinstance(dest, str) else None
    if not link or link[1] != ("base" if target == "bitable" else "sheets"):
        raise SyncError("destination")
    if selection["workspace_id"] != (tables.settings.WORKSPACE_ID or "default"):
        raise SyncError("stale", 409)
    schema, rows = tables.local_feishu_rows(dataset)
    if not rows or type(selection["rows"]) is not int or selection["rows"] != len(rows):
        raise SyncError("stale", 409)
    raw = json.dumps([selection, schema, rows], ensure_ascii=False, sort_keys=True, allow_nan=False).encode()
    if len(raw) > 8 * 1024 * 1024 or any(not any(cell != "" for cell in row) for row in rows):
        raise SyncError("unsupported", 422)
    return link[2], schema, rows, hashlib.sha256(raw).hexdigest()


def _preview(selection, schema, digest):
    # Store a hash only, never the destination, data, application ID or secret.
    title = tables._LOCAL_EXPORTS[selection["dataset"]][0] + datetime.now().strftime(" %m%d %H%M-") + secrets.token_hex(3)
    ticket = secrets.token_urlsafe(24)
    now = time.monotonic()
    with _lock:
        for key in list(_tickets):
            if _tickets[key][0] <= now:
                del _tickets[key]
        if len(_tickets) >= 128:
            raise SyncError("busy", 429)
        _tickets[ticket] = now + _TTL, digest, title
    return {"ticket": ticket, "sheet_name": title, "rows": selection["rows"],
            "columns": [field[0] for field in schema], "expires_in": _TTL}


def _post(path, headers, body, deadline):
    # Use only the existing per-socket audit scope, public IP pinning and CA checks.
    # No URL supplied by a user, a redirect or a Feishu response is ever requested.
    with closing(http.client.HTTPConnection(_HOST, 443)) as conn:
        conn.auto_open = False
        conn.sock = https._connect(_HOST, 443, deadline)
        conn.sock.settimeout(https._timeout(deadline))
        conn.request("POST", "/open-apis" + path, body=body, headers={
            **headers, "Host": _HOST, "Connection": "close", "Accept-Encoding": "identity",
        })
        with conn.getresponse() as response:
            if response.status != 200:
                raise ValueError("http")
            parsed = json.loads(https._body(response, deadline))
            if not isinstance(parsed, dict) or type(parsed.get("code")) is not int or parsed["code"] != 0:
                raise ValueError("api")
            return httpx.Response(200, json=parsed)


class _FeishuOnly:
    """Narrow adapter for the shared Feishu request and token helpers."""

    def __init__(self):
        self.deadline = time.monotonic() + 65
        self.write_started = False

    async def request(self, method, url, *, headers, **kwargs):
        path = url.removeprefix(_API)
        if (method != "POST" or not url.startswith(_API) or not _PATH.fullmatch(path)
                or kwargs.get("params") is not None or not tables.local_studio()):
            raise ValueError("request")
        if time.monotonic() >= self.deadline:
            raise TimeoutError
        body = json.dumps(kwargs["json"], ensure_ascii=False, allow_nan=False).encode()
        if not path.startswith("/auth/"):
            self.write_started = True
        return await asyncio.to_thread(_post, path, headers, body, self.deadline)


def _valid_id(value):
    if not isinstance(value, str) or not re.fullmatch(_ID, value):
        raise ValueError("identifier")
    return value


async def _write_bitable(client, token, doc, name, schema, rows):
    # The empty lookup always takes the create-only branch, never clears a table.
    table = _valid_id(await tables._ensure_bitable_table(client, token, doc, name, schema, {}))
    ids = set()
    for start in range(0, len(rows), 500):
        records = [{"fields": {col[0]: val for col, val in zip(schema, row) if val != ""}}
                   for row in rows[start:start + 500]]
        res = await tables._feishu_request(
            client, "POST", f"/bitable/v1/apps/{doc}/tables/{table}/records/batch_create",
            token=token, payload={"records": records})
        receipts = res["data"]["records"]
        if not isinstance(receipts, list) or len(receipts) != len(records):
            raise ValueError("count")
        ids.update(_valid_id(item["record_id"]) for item in receipts)
    if len(ids) != len(rows):
        raise ValueError("duplicate")


async def _write_sheet(client, token, doc, name, schema, rows):
    base = f"/sheets/v2/spreadsheets/{doc}"
    res = await tables._feishu_request(
        client, "POST", base + "/sheets_batch_update", token=token,
        payload={"requests": [{"addSheet": {"properties": {"title": name, "index": 0}}}]})
    sheet = _valid_id(res["data"]["replies"][0]["addSheet"]["properties"]["sheetId"])
    matrix = [[col[0] for col in schema], *rows]
    for start in range(0, len(matrix), 500):
        batch = matrix[start:start + 500]
        span = f"{sheet}!A{start + 1}:{tables._col_letter(len(schema))}{start + len(batch)}"
        res = await tables._feishu_request(
            client, "POST", base + "/values_batch_update", token=token,
            payload={"valueRanges": [{"range": span, "values": batch}]})
        result = res["data"]
        if result.get("spreadsheetToken", doc) != doc:
            raise ValueError("target")
        if result.get("responses"):
            receipt, = result["responses"]
            if receipt.get("updatedRange", span) != span:
                raise ValueError("range")
            counts = receipt.get("updatedRows"), receipt.get("updatedColumns")
        else:
            counts = result.get("totalUpdatedRows"), result.get("totalUpdatedColumns")
        if not all(type(n) is int for n in counts) or counts != (len(batch), len(schema)):
            raise ValueError("count")


async def execute(action: str, payload: dict):
    """Preview locally, then consume a matching single-use ticket before authentication."""
    if not tables.local_studio() or action not in ("preview", "send"):
        raise SyncError("disabled", 404)
    keys = _SELECTION if action == "preview" else _SELECTION | {"confirmed", "ticket", "app_id", "app_secret"}
    if not isinstance(payload, dict) or set(payload) != keys:
        raise SyncError("invalid")
    selection = {key: payload[key] for key in _SELECTION}
    if action == "preview":
        _, schema, _, digest = await asyncio.to_thread(_snapshot, selection)
        return _preview(selection, schema, digest)
    if payload["confirmed"] is not True or not isinstance(payload["ticket"], str):
        raise SyncError("confirmation", 403)
    if (not isinstance(payload["app_id"], str) or not re.fullmatch(r"cli_[a-zA-Z0-9]{4,96}", payload["app_id"])
            or not isinstance(payload["app_secret"], str) or not re.fullmatch(r"[!-~]{8,256}", payload["app_secret"])):
        raise SyncError("credentials")
    with _lock:
        ticket = _tickets.pop(payload["ticket"], None)
    if not ticket or ticket[0] <= time.monotonic():
        raise SyncError("stale", 409)
    if not _slot.acquire(blocking=False):
        raise SyncError("busy", 429)
    try:
        doc, schema, rows, digest = await asyncio.to_thread(_snapshot, selection)
        if digest != ticket[1] or ticket[0] <= time.monotonic():
            raise SyncError("stale", 409)
        client = _FeishuOnly()
        try:
            token = await tables._get_tenant_token(client, {
                "bot_id": "manual", "app_id": payload["app_id"], "app_secret": payload["app_secret"]})
            if not re.fullmatch(r"[!-~]{8,4096}", token):
                raise ValueError("token")
            write = _write_bitable if selection["target"] == "bitable" else _write_sheet
            await write(client, token, doc, ticket[2], schema, rows)
        except Exception:
            raise SyncError("unverified" if client.write_started else "authentication", 502) from None
        return {"sheet_name": ticket[2], "rows": len(rows), "target": selection["target"],
                "dataset": selection["dataset"], "verified": True}
    finally:
        _slot.release()
