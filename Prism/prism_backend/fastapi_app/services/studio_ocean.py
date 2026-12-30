"""Explicit Ocean Engine actions for completed GameOps media.

The automatic GameOps pipeline stays offline. Only this handler can launch
the dedicated official SDK helper. Tokens travel through RAM and stdin.
"""
from __future__ import annotations

from contextlib import closing, contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import subprocess
import threading
import time
from typing import Literal

from fastapi import HTTPException
from pydantic import Field

from . import gameops

PROGRAM = gameops.ROOT / "ocean/ocean-connect.exe"
MAX_ID = (1 << 63) - 1
ID = r"^[1-9][0-9]{0,18}$"
OPTION = r"^(?:[a-zA-Z0-9_-][a-zA-Z0-9_./+=-]{0,179})?$"
_lock = threading.Lock()
_tickets = {}
PAGE_SIZE = 20


class ReceiptQuery(gameops.LocalModel):
    action: Literal["receipts"]
    advertiserId: str = Field(pattern=ID)
    projectId: str = Field(pattern=ID)
    page: int = Field(default=1, ge=1, le=1_000_000)


class Order(gameops.JobRef):
    action: Literal["inspect", "create", "enable", "disable", "report", "recover"]
    advertiserId: str = Field(pattern=ID)
    projectId: str = Field(pattern=ID)
    name: str = Field(min_length=1, max_length=60)
    appId: str = Field(default="", pattern=r"^[a-zA-Z0-9_-]{0,80}$")
    awemeId: str = Field(default="", pattern=r"^[a-zA-Z0-9_-]{0,80}$")
    coverId: str = Field(default="", pattern=OPTION)
    ticket: str = Field(default="", pattern=r"^[a-f0-9]{0,64}$")
    budgetFen: int = Field(default=0, ge=0, le=10**12)
    confirmation: str = Field(default="", max_length=100)
    recoveryId: str = Field(default="", pattern=r"^(?:[1-9][0-9]{0,18})?$")
    useReceipt: bool = False


class RemoteFailure(Exception):
    def __init__(self, detail, uncertain=True):
        self.uncertain = uncertain
        self.detail = detail


def _invoke(action, payload):
    if not PROGRAM.is_file() or PROGRAM.resolve() != PROGRAM:
        raise RemoteFailure("未找到巨量引擎连接程序，请运行 ocean/build.ps1 -Live。", False)
    data = json.dumps(dict(payload, action=action), ensure_ascii=False).encode("utf-8")
    env = {k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR", "TEMP", "TMP", "USERPROFILE", "HOME")
           if k in os.environ}
    try:
        run = subprocess.run([str(PROGRAM)], input=data, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, timeout=65, env=env,
                             cwd=gameops.ROOT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        response = json.loads(run.stdout) if len(run.stdout) < 65536 else None
        if not isinstance(response, dict):
            raise ValueError
        if response.get("ok") is not True or run.returncode:
            code = response.get("code")
            suffix = f"（平台代码 {code}）" if type(code) is int and code else ""
            reason = response.get("error")
            if not isinstance(reason, str) or not re.fullmatch(r"[\u3400-\u9fff，。 、（）]+", reason):
                reason = "平台请求未成功，请检查网络、授权范围和项目设置。"
            raise RemoteFailure(reason + suffix, response.get("uncertain") is not False)
        return response
    except (OSError, subprocess.SubprocessError, ValueError):
        raise RemoteFailure("未收到有效平台回执。") from None


def _db_file():
    from fastapi_app.core.config import settings
    db = Path(settings.DATA_DIR) / "db" / "ocean-receipts.sqlite"
    if db.resolve() != db or not db.is_relative_to(gameops.ROOT):
        raise HTTPException(503, "请使用项目内的工作区。")
    db.parent.mkdir(parents=True, exist_ok=True)
    return db


@contextmanager
def _store():
    if not _lock.acquire(blocking=False):
        raise HTTPException(409, "正在处理巨量引擎请求，请稍后再试。")
    try:
        with closing(sqlite3.connect(_db_file(), timeout=2, isolation_level=None)) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS receipts(
                binding TEXT PRIMARY KEY, digest TEXT NOT NULL, stage TEXT NOT NULL,
                video TEXT NOT NULL, promotion TEXT NOT NULL, changed INTEGER NOT NULL)""")
            yield db
    finally:
        _lock.release()


def _key(job):
    return f"{job.id}/{job.advertiserId}/{job.projectId}"


def _bind(job, token, digest):
    selection = job.model_dump(exclude={"ticket", "confirmation", "action", "budgetFen", "recoveryId"})
    return hashlib.sha256(json.dumps([selection, str(_db_file()), token, digest],
                                     sort_keys=True).encode()).digest()


def _read_id(response, name):
    value = response.get(name)
    if not isinstance(value, str) or not re.fullmatch(ID, value) or int(value) > MAX_ID:
        raise RemoteFailure("平台未返回有效的广告编号。")
    return value


def _scope(payload, response):
    for name in ("advertiserId", "projectId"):
        if response.get(name) != payload[name]:
            raise RemoteFailure("平台返回的广告主或项目不匹配，已停止。")


def _project(payload, *, existing=False):
    info = _invoke("project", payload)
    _scope(payload, info)
    budget = info.get("budgetFen")
    status = info.get("status") or ""
    ended = status in {"PROJECT_STATUS_DELETE", "PROJECT_STATUS_DONE"}
    if ended and not existing:
        raise RemoteFailure("项目已结束或已删除，无法创建广告。", False)
    eligible = (not ended and info.get("landingType") == "MICRO_GAME" and type(budget) is int and
                0 < budget <= 10**12 and info.get("projectOperation") in {"DISABLE", "ENABLE"} and
                info.get("microType") in {"BYTE_GAME", "WECHAT_GAME"})
    if not eligible and not existing:
        raise RemoteFailure("仅支持能够核对项目日预算与开关的小游戏项目。", False)
    return {**{k: info.get(k) for k in ("projectName", "projectOperation", "microType")},
            "projectStatus": status, "budgetFen": budget if eligible else 0}


def _status(payload, *, require_video=True):
    info = _invoke("status", payload)
    _scope(payload, info)
    if (_read_id(info, "promotionId") != payload["promotionId"] or
            (require_video and info.get("videoId") != payload["videoId"]) or
            info.get("operation") not in {"ENABLE", "DISABLE", "DISABLE_BY_QUOTA", "FROZEN"}):
        raise RemoteFailure("广告或成片与工作区回执不匹配，已停止。")
    return {"operation": info["operation"], "status": info.get("status") or "",
            "videoMatches": info.get("videoId") == payload["videoId"]}


def _issue(binding, stage, remote, allowed):
    now = time.monotonic()
    for key in list(_tickets):
        if _tickets[key][0] <= now or _tickets[key][1] == binding:
            _tickets.pop(key)
    if len(_tickets) >= 128:
        raise HTTPException(429, "确认请求过多，请稍后再试。")
    key = secrets.token_hex(32)
    _tickets[key] = (now + 300, binding, stage, remote, allowed)
    return key


def execute(order: Order | ReceiptQuery, token: str):
    if os.getenv("PRISM_LOCAL_STUDIO") != "1":
        raise HTTPException(404, "请从本机游戏投放工作台打开。")
    if not re.fullmatch(r"[!-~]{8,2048}", token):
        raise HTTPException(400, "请提供本次请求的有效访问令牌。")
    if (any(int(i) > MAX_ID for i in (order.advertiserId, order.projectId))
            or isinstance(order, Order) and (int(order.recoveryId or "0") > MAX_ID
                or not order.name.strip() or re.search(r"[\x00-\x1f]", order.name))):
        raise HTTPException(400, "请检查项目编号或广告名称。")
    with _store() as db:
        try:
            if isinstance(order, ReceiptQuery):
                return _list_receipts(order, token, db)
            return _execute(order, token, db)
        except RemoteFailure as exc:
            raise HTTPException(502, exc.detail) from None


def _list_receipts(order, token, db):
    scope = dict(advertiserId=order.advertiserId, projectId=order.projectId)
    # Authenticate the exact advertiser/project before revealing even the
    # presence of local receipts. Never rely on a remembered session token.
    _project(dict(scope, token=token), existing=True)
    suffix = f"/{order.advertiserId}/{order.projectId}"
    records = db.execute("""
        SELECT binding, stage, promotion, changed FROM receipts
        WHERE substr(binding, 37) = ?
          AND ((stage = 'created' AND promotion <> '') OR (stage = 'creating' AND video <> ''))
        ORDER BY changed DESC, binding ASC LIMIT ? OFFSET ?
    """, (suffix, PAGE_SIZE + 1, (order.page - 1) * PAGE_SIZE)).fetchall()
    rows = []
    for key, stage, promo, changed in records[:PAGE_SIZE]:
        job_id = key[:36]
        if not re.fullmatch(gameops.JOB_ID, job_id) or (promo and not re.fullmatch(ID, promo)):
            raise HTTPException(409, "本机广告回执格式异常，请核对工作区。")
        rows.append(dict(id=job_id, stage=stage, promotionId=promo, changed=changed))
    return dict(scope, rows=rows, page=order.page, hasMore=len(records) > PAGE_SIZE)


def _media_matches(job_id, expected):
    try:
        source, _, digest, size = gameops._completed(job_id)
        if digest != expected or size > 256 * 1024 * 1024:
            return False
        gameops._check_media(source, digest, size)
        return True
    except (HTTPException, OSError):
        return False


def _execute(order, token, db):
    key = _key(order)
    row = db.execute("SELECT digest,stage,video,promotion FROM receipts WHERE binding=?", (key,)).fetchone()
    old, stage, video, promo = row or ("", "new", "", "")
    existing = bool(promo) or stage == "creating"
    if order.useReceipt and (not existing or order.action == "create"):
        raise HTTPException(409, "该回执不存在或不支持创建，请重新查询广告回执。")
    if existing:
        # A local file cleanup cannot take away the ability to stop an ad.
        digest = old
    else:
        source, _, digest, size = gameops._completed(order.id)
        if row and old != digest:
            raise HTTPException(409, "成片内容已变化，不能沿用原有广告回执。")
    binding = _bind(order, token, digest)

    def save(value):
        nonlocal stage
        db.execute("INSERT OR REPLACE INTO receipts VALUES (?,?,?,?,?,?)",
                   (key, digest, value, video, promo, int(time.time())))
        stage = value

    def receipt():
        return dict(stage=stage, promotionId=promo, videoId=video, projectId=order.projectId,
                    advertiserId=order.advertiserId)

    payload = {k: getattr(order, k) for k in ("advertiserId", "projectId", "name", "appId", "awemeId", "coverId")}
    payload.update(token=token, videoId=video, promotionId=promo)
    if order.action == "inspect":
        remote = _project(payload, existing=existing)
        allowed = "create"
        if promo:
            remote.update(_status(payload, require_video=False))
            remote["mediaMatches"] = _media_matches(order.id, digest)
            allowed = "disable" if remote["operation"] == "ENABLE" else "enable"
            if allowed == "enable" and (remote["projectOperation"] != "ENABLE" or
                    remote["projectStatus"] not in {"", "PROJECT_STATUS_ENABLE"} or
                    not remote["mediaMatches"] or not remote["videoMatches"] or
                    not remote["budgetFen"] or remote["operation"] != "DISABLE"):
                allowed = "none"
        elif stage == "creating":
            allowed = "recover"
        elif stage == "uploading":
            allowed = "create"  # Explicit re-upload only. No ad could have been created at this stage.
        ticket = _issue(binding, stage, remote, allowed)
        return {**receipt(), **remote, "ticket": ticket, "allowed": allowed}
    if order.action == "report":
        if not promo:
            raise HTTPException(409, "还没有已确认的广告。")
        data = _invoke("report", payload)
        _scope(payload, data)
        if _read_id(data, "promotionId") != promo or type(data.get("hasData")) is not bool:
            raise RemoteFailure("未能核对报表归属。")
        metrics = {}
        if data["hasData"]:
            for field in ("spendFen", "impressions", "clicks", "conversions"):
                value = data.get(field)
                if type(value) is not int or not 0 <= value < 2**53:
                    raise RemoteFailure("报表指标不完整。")
                metrics[field] = value
        return {**receipt(), "hasData": data["hasData"], **metrics}

    record = _tickets.pop(order.ticket, None)
    if (not record or record[0] <= time.monotonic() or record[1] != binding
            or record[2] != stage or record[4] != order.action):
        raise HTTPException(409, "确认已过期或广告信息发生变化，请重新核对项目。")
    prior = record[3]
    if order.action == "recover":
        if not order.recoveryId or not video or promo:
            raise HTTPException(409, "请填写在平台核实的广告编号。")
        payload["promotionId"] = order.recoveryId
        status = _status(payload)
        promo = order.recoveryId
        save("created")
        return {**receipt(), **status}
    phrases = {"create": "确认创建暂停广告", "enable": "确认启用" + promo, "disable": "确认暂停" + promo}
    if order.confirmation != phrases.get(order.action) or order.budgetFen != prior["budgetFen"]:
        raise HTTPException(409, "请重新核对广告操作与项目日预算。")
    if order.action != "disable" and _project(payload) != {k: prior[k] for k in
            ("projectName", "projectOperation", "projectStatus", "microType", "budgetFen")}:
        raise HTTPException(409, "项目名称、状态、开关或预算已变化，请重新核对。")
    payload["budgetFen"] = order.budgetFen
    if order.action in {"enable", "disable"}:
        previous = _status(payload, require_video=order.action == "enable")
        if previous["operation"] != prior["operation"]:
            raise HTTPException(409, "该广告开关已变化，请重新核对。")
        if order.action == "enable" and not _media_matches(order.id, digest):
            raise HTTPException(409, "本地成片缺失或已变动，不能启用广告。")
        try:
            result = _invoke(order.action, payload)
            _scope(payload, result)
            if _read_id(result, "promotionId") != promo:
                raise RemoteFailure("广告编号不一致。")
            current = _status(payload, require_video=order.action == "enable")
            if current["operation"] != ("ENABLE" if order.action == "enable" else "DISABLE"):
                raise RemoteFailure("平台暂未回读到预期开关。")
        except RemoteFailure as exc:
            raise HTTPException(502, exc.detail + "请先在平台核对广告状态，不要重复操作。") from None
        return {**receipt(), **current}

    if promo or stage == "creating":
        raise HTTPException(409, "广告已创建或结果待核对，不能重复创建。")
    if size > 256 * 1024 * 1024:
        raise HTTPException(413, "成片超过上传限制。")
    gameops._check_media(source, digest, size)
    if not video:
        save("uploading")
        try:
            upload = _invoke("upload", dict(payload, file=str(source), digest=digest))
            _scope(payload, upload)
            if not isinstance(upload.get("videoId"), str) or not re.fullmatch(
                    r"[a-zA-Z0-9_-][a-zA-Z0-9_./+=-]{0,511}", upload["videoId"]):
                raise RemoteFailure("视频上传结果未确认，请在平台核对。")
            video = payload["videoId"] = upload["videoId"]
            save("uploaded")
        except RemoteFailure as exc:
            if not exc.uncertain:
                save("new")
            raise
    save("creating")
    try:
        result = _invoke("create", payload)
        _scope(payload, result)
        promo = _read_id(result, "promotionId")
    except RemoteFailure as exc:
        if not exc.uncertain:
            save("uploaded")
        raise HTTPException(502, exc.detail + ("请在巨量引擎核对广告编号后恢复回执。" if exc.uncertain else "")) from None
    save("created")
    current = _status(dict(payload, promotionId=promo))
    if current["operation"] != "DISABLE":
        raise HTTPException(502, "平台未确认暂停，请立即在投放平台核对广告开关。")
    return {**receipt(), **current}
