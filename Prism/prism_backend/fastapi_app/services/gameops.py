"""Local GameOps bridge. No arbitrary URL, input path, or publishing operation."""
from __future__ import annotations

import asyncio
from contextlib import closing, contextmanager
import hashlib
import json
import os
import re
import sqlite3
import tempfile
from pathlib import Path
from typing import Annotated, Literal

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from .tool_catalog import prism_tool

ROOT = Path(__file__).resolve().parents[4]  # GameOps/Prism/prism_backend/fastapi_app/services
ORIGIN = "http://127.0.0.1:17731"
FILES = {"video.mp4": "video/mp4", "poster.jpg": "image/jpeg",
         "story.json": "application/json", "result.json": "application/json"}
JOB_ID = r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
_import_lock = asyncio.Lock()


def enabled() -> None:
    if os.getenv("PRISM_GAMEOPS_ENABLED") != "1":
        raise HTTPException(404, "本地成片工作台未启用")


class LocalModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class JobRef(LocalModel):
    id: str = Field(pattern=JOB_ID)


class Target(LocalModel):
    platform: Literal["dy", "ks", "sph"]
    account: str = Field(min_length=1, max_length=30)


class Job(LocalModel):
    title: str = Field(min_length=1, max_length=30)
    targets: list[Target] = Field(min_length=1, max_length=12)
    budgetFen: int = Field(ge=1, le=100_000_000)
    variant: int = Field(default=0, ge=0, le=2)
    source: str = Field(default="", max_length=255)
    lines: list[Annotated[str, Field(min_length=1, max_length=22)]] | None = Field(
        default=None, min_length=4, max_length=4
    )
    scheduled: int = Field(default=0, ge=0, le=8_640_000_000_000_000)
    mode: Literal["local"] = "local"

    @field_validator("source")
    @classmethod
    def inbox_only(cls, value: str) -> str:
        if value:
            if re.search(r"[\\/:|\x00-\x1f]", value) or Path(value).suffix.lower() not in {".mp4", ".mov", ".mkv", ".webm"}:
                raise ValueError("只能选择收件箱内的录屏文件名")
            src = ROOT / "inbox" / value
            if src.resolve() != src or not src.is_file():
                raise ValueError("找不到可用的录屏")
        return value


_RETRY_DETAILS = {
    "找不到原录屏，请将原文件放回收件箱后再重试",
    "已有收件、广告或完成记录，不能重建成片，请恢复原成片或新建任务",
    "成片路径异常，请先核对任务目录",
}


def _check_live_binding(job_id: str) -> None:
    # Live Ocean orders are bound to an immutable job ID and digest. Only look
    # for the binding in this workspace, never read credentials or order details.
    from fastapi_app.core.config import settings
    path = Path(settings.DATA_DIR) / "db" / "ocean-receipts.sqlite"
    try:
        if path.resolve() != path or not path.is_relative_to(ROOT):
            raise ValueError
        if not path.exists():
            return
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
            if db.execute("SELECT 1 FROM receipts WHERE binding GLOB ? LIMIT 1", (job_id + "/*",)).fetchone():
                raise HTTPException(409, "任务已关联在线广告记录，不能原地重试，请核对广告状态或新建任务")
    except (sqlite3.Error, OSError, ValueError):
        raise HTTPException(409, "无法核实广告回执，已停止重试，请检查工作区") from None


async def request_gameops(action: Literal["state", "jobs", "retry"], body: dict | None = None) -> dict:
    enabled()
    if action == "retry" and os.getenv("PRISM_LOCAL_STUDIO") == "1":
        await asyncio.to_thread(_check_live_binding, JobRef.model_validate(body).id)
    url = ORIGIN + {"state": "/api/state", "jobs": "/api/jobs", "retry": "/api/retry"}[action]
    try:
        async with httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=10) as client:
            if action == "state":
                response = await client.get(url)
            else:
                response = await client.post(url, json=body, headers={"X-GameOps": "local", "Content-Type": "application/json"})
    except httpx.HTTPError:
        raise HTTPException(503, "本机 GameOps 暂不可用，请检查本地服务") from None
    if response.status_code in (400, 404, 413, 422):
        if action == "retry" and response.status_code == 400:
            try:
                message = response.json().get("error")
                if isinstance(message, str) and message in _RETRY_DETAILS:
                    raise HTTPException(409, message)
            except (ValueError, AttributeError):
                pass
        raise HTTPException(response.status_code, "任务参数无效，或该任务当前不允许重试")
    if response.status_code not in (200, 202):
        raise HTTPException(502, "本机 GameOps 未成功处理请求")
    try:
        data = response.json()
    except ValueError:
        raise HTTPException(502, "本机 GameOps 响应格式错误") from None
    if not isinstance(data, dict):
        raise HTTPException(502, "本机 GameOps 响应格式错误")
    local = data.get("local") is True if action == "state" else data.get("mode") == "local"
    if not local:
        raise HTTPException(502, "未收到本地模式回执")
    return data


def run_file(job_id: str, name: str) -> Path:
    enabled()
    if name not in FILES or not re.fullmatch(JOB_ID, job_id):
        raise HTTPException(404, "无效的任务文件")
    path = ROOT / "data" / "runs" / job_id / name
    if path.resolve() != path or not path.is_file():
        raise HTTPException(404, "任务文件尚不可用")
    return path


def _completed(job_id: str) -> tuple[Path, str, str, int]:
    try:
        result = json.loads(run_file(job_id, "result.json").read_text(encoding="utf-8"))
        if result["id"] != job_id or result["mode"] != "local" or result["state"] != "done":
            raise ValueError
        title = result["config"]["title"]
        digest, size = result["media"]["sha256"], result["media"]["bytes"]
        if (not isinstance(title, str) or not title.strip() or len(title) > 30 or
                not re.fullmatch("[0-9a-f]{64}", digest) or type(size) is not int or size < 12):
            raise ValueError
        return run_file(job_id, "video.mp4"), title, digest, size
    except (KeyError, ValueError, TypeError, OSError, HTTPException):
        raise HTTPException(409, "请等待本地任务完成并生成有效回执") from None


def _check_media(source: Path, expected: str, size: int, *, destination=None) -> None:
    sha = hashlib.sha256()
    with source.open("rb") as stream:
        if source.stat().st_size != size or stream.read(8)[4:8] != b"ftyp":
            raise HTTPException(409, "成片大小或 MP4 文件头错误")
        stream.seek(0)
        for part in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(part)
            if destination is not None:
                destination.write(part)
    if sha.hexdigest() != expected:
        raise HTTPException(409, "成片摘要与回执不一致，已停止入库")


def _stage(source: Path, destination: Path, expected: str, size: int) -> None:
    # Do not expose a partial .mp4 to the Prism media library's directory scanner.
    with tempfile.NamedTemporaryFile(dir=destination.parent, suffix=".part", delete=False) as tmp:
        staged = Path(tmp.name)
    try:
        with staged.open("wb") as handle:
            _check_media(source, expected, size, destination=handle)
        # Atomic create without overwriting a user-owned file.
        try:
            # Windows rename already refuses overwrites, including in an isolated workspace.
            if os.name == "nt":
                staged.rename(destination)
            else:
                os.link(staged, destination)
        except FileExistsError:
            if destination.resolve() != destination or not destination.is_file():
                raise HTTPException(409, "素材目标不可用")
            _check_media(destination, expected, size)
    finally:
        staged.unlink(missing_ok=True)


async def _save_media(job_id: str, service, db) -> dict:
    source, title, digest, size = _completed(job_id)
    disk_name = f"gameops_{digest}.mp4"
    target = Path(service.video_dir) / disk_name
    note = "GameOps SHA256 " + digest
    if not target.resolve().is_relative_to(ROOT) or target.resolve() != target:
        raise HTTPException(409, "素材目录必须位于 GameOps 内")
    with _exclusive_import(target):
        return await _register_media(job_id, service, db, source, title, digest, size, target, note)


@contextmanager
def _exclusive_import(target: Path):
    # The CLI/MCP server and FastAPI may be running in separate processes.
    lock = target.with_suffix(".lock")
    temporary = getattr(os, "O_TEMPORARY", 0)
    try:
        fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL | temporary, 0o600)
    except FileExistsError:
        raise HTTPException(409, "相同素材正在入库，请稍后核对") from None
    try:
        yield
    finally:
        os.close(fd)
        if not temporary:
            lock.unlink(missing_ok=True)


def _ensure_media_index(db):
    # Attach the digest to the workspace's record, independent of editable
    # names, paths and notes. Deleting a record also removes its index entry.
    def has_digest():
        return any(col[1] == "gameops_sha256" for col in db.execute("PRAGMA table_info(file_records)"))

    if not has_digest():
        try:
            db.execute("ALTER TABLE file_records ADD COLUMN gameops_sha256 TEXT")
        except sqlite3.OperationalError:
            if not has_digest():  # Another process may have added it first.
                raise
    db.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_gameops_media_digest ON file_records(gameops_sha256) "
               "WHERE gameops_sha256 IS NOT NULL")


def _bind_media(db, file_id, disk_name, digest):
    with db:
        changed = db.execute(
            "UPDATE file_records SET gameops_sha256=? WHERE id=? AND file_path=? AND gameops_sha256 IS NULL",
            (digest, file_id, disk_name),
        ).rowcount
        if changed != 1:
            raise HTTPException(409, "素材登记发生变化，请刷新素材库后核对")


def _legacy_match(directory, candidates, digest, size):
    # Pre-index imports can already have both the filename and note edited.
    # Only consider same-sized GameOps entries from this workspace.
    for row in candidates:
        name = row[2]
        if not isinstance(name, str) or not name or Path(name).name != name or ":" in name:
            continue
        path = directory / name
        try:
            if path.resolve() != path or not path.is_file():
                continue
            _check_media(path, digest, size)
            return row
        except (OSError, HTTPException):
            continue
    return None


async def _register_media(job_id, service, db, source, title, digest, size, target, note) -> dict:
    disk_name = target.name
    service._ensure_file_record_columns(db.cursor(), db)
    _ensure_media_index(db)
    row = db.execute(
        "SELECT id, filename, file_path, gameops_sha256 FROM file_records WHERE gameops_sha256=?", (digest,),
    ).fetchone()
    if not row:
        # Older imports had just the original disk name and/or generated note.
        row = db.execute(
            "SELECT id, filename, file_path, gameops_sha256 FROM file_records WHERE file_path=? OR note=? "
            "ORDER BY (file_path=?) DESC, id LIMIT 1", (disk_name, note, disk_name),
        ).fetchone()
    if not row and {"group_name", "filesize"} <= {col[1] for col in db.execute("PRAGMA table_info(file_records)")}:
        candidates = db.execute(
            "SELECT id, filename, file_path, gameops_sha256 FROM file_records "
            "WHERE gameops_sha256 IS NULL AND group_name='GameOps' AND filesize=? ORDER BY id",
            (size / (1024 * 1024),),
        ).fetchall()
        if candidates:
            row = await asyncio.to_thread(_legacy_match, target.parent, candidates, digest, size)
    if row:
        if not row[2] or row[3] not in (None, digest):
            raise HTTPException(409, "素材索引与已登记文件不一致，请先核对素材库")
        existing = target.parent / row[2]
        if existing.resolve() != existing or existing.parent != target.parent or not existing.is_file():
            raise HTTPException(409, "已登记的素材副本丢失或位置异常，请先核对素材库")
        await asyncio.to_thread(_check_media, source, digest, size)
        await asyncio.to_thread(_check_media, existing, digest, size)
        file_id, display = row[0], row[1]
        if row[3] is None:
            _bind_media(db, file_id, row[2], digest)
    else:
        await asyncio.to_thread(_stage, source, target, digest, size)
        # Only the display name reaches Prism metadata. Filesystem paths are always content-addressed.
        display = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", title) + ".mp4"
        file_id = await service.save_file_record(db, filename=display, file_path=disk_name,
                                                 filesize_mb=size / (1024 * 1024), group_name="GameOps", note=note)
        if not file_id:
            raise HTTPException(500, "素材登记失败")
        _bind_media(db, file_id, disk_name, digest)
        if display[:-4] != title:
            db.execute("UPDATE file_records SET title=? WHERE id=?", (title, file_id))
            db.commit()
        # Only new entries inherit the rendered poster. Reimporting a clip must
        # never undo a manually selected (or deliberately cleared) cover.
        poster = source.with_name("poster.jpg")
        if poster.is_file() and poster.resolve() == poster and poster.stat().st_size <= 4 * 1024 * 1024:
            from PIL import Image
            from fastapi_app.services.studio_cover import store_cover
            try:
                with Image.open(poster, formats=["JPEG"]) as picture:
                    if picture.width <= 4096 and picture.height <= 4096:
                        await store_cover(service, db, file_id, picture.convert("RGB"), "all", True, "gameops")
            except (OSError, Image.DecompressionBombError):
                # A missing or malformed optional thumbnail cannot invalidate a verified MP4.
                pass
    return {"success": True, "id": job_id, "fileId": int(file_id), "fileName": display, "duplicate": bool(row),
            "storageKey": existing.name if row else disk_name, "sha256": digest, "bytes": size}


async def import_media(ref: JobRef) -> dict:
    enabled()
    from fastapi_app.api.v1.files.services import FileService
    from fastapi_app.core.config import settings
    from fastapi_app.db.runtime import mysql_enabled
    from fastapi_app.services import storage_locations

    paths = [settings.DATABASE_PATH, *storage_locations.resolve_roots().values()]
    if mysql_enabled() or any(not Path(p).resolve().is_relative_to(ROOT) for p in paths):
        raise HTTPException(409, "本地入库仅支持 GameOps 目录下的 SQLite 工作区及素材库")
    from fastapi_app.db.session import main_db_pool
    try:
        async with _import_lock:
            with main_db_pool.get_connection() as db:
                return await _save_media(ref.id, FileService(), db)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(500, "本地素材入库失败，请检查媒体目录和数据库") from None


@prism_tool(category="gameops", description="仅查看本机离线成片任务进度，不返回账号、文件路径或投放明细。",
            parameters={"type": "object", "properties": {}, "additionalProperties": False})
async def gameops_state() -> dict:
    state = await request_gameops("state")
    return {"success": True, "local": True, "jobs": [
        {key: job.get(key) for key in ("id", "state", "stage", "created", "updated")}
        for job in state["jobs"]
    ]}


@prism_tool(
    category="gameops", description="创建本机离线游戏短视频任务。账号仅作模拟收件，预算为模拟分值，不上传或付费。",
    parameters={
        "type": "object", "additionalProperties": False, "required": ["title", "targets", "budgetFen"],
        "properties": {
            "title": {"type": "string", "minLength": 1, "maxLength": 30},
            "variant": {"type": "integer", "minimum": 0, "maximum": 2, "default": 0},
            "budgetFen": {"type": "integer", "minimum": 1, "maximum": 100000000},
            "source": {"type": "string", "description": "收件箱录屏文件名，空值使用离线模板"},
            "lines": {"type": "array", "items": {"type": "string", "minLength": 1, "maxLength": 22},
                      "minItems": 4, "maxItems": 4},
            "scheduled": {"type": "integer", "minimum": 0, "maximum": 8640000000000000,
                          "description": "本地模拟分发时间，Unix 毫秒时间戳"},
            "targets": {"type": "array", "minItems": 1, "maxItems": 12, "items": {
                "type": "object", "required": ["platform", "account"], "additionalProperties": False,
                "properties": {"platform": {"type": "string", "enum": ["dy", "ks", "sph"]},
                               "account": {"type": "string", "minLength": 1, "maxLength": 30}},
            }},
        },
    },
)
async def gameops_create_job(**kwargs) -> dict:
    enabled()
    try:
        job = Job.model_validate(kwargs)
    except ValidationError:
        raise ValueError("请按参数说明填写本机任务，禁止传入外部地址或发布模式") from None
    result = await request_gameops("jobs", job.model_dump())
    return {"success": True, "id": result["id"], "state": result["state"], "mode": "local"}


@prism_tool(category="gameops", description="按本地任务 UUID 校验已完成的 MP4 并导入当前 Prism 素材库，按内容去重，不发布。",
            parameters={"type": "object", "properties": {"id": {"type": "string", "format": "uuid"}},
                        "required": ["id"], "additionalProperties": False})
async def gameops_import(id: str) -> dict:
    enabled()
    if not isinstance(id, str) or not re.fullmatch(JOB_ID, id):
        raise ValueError("无效的本地任务 ID")
    return await import_media(JobRef(id=id))
