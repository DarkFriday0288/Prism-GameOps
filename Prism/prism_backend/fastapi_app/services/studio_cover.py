"""Local cover workshop. Extract source frames on demand and render the title in Pillow."""
from __future__ import annotations

import asyncio
import base64
import hashlib
from io import BytesIO
import math
import os
from pathlib import Path
import subprocess
from typing import Literal

from fastapi import HTTPException
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps
from pydantic import BaseModel, ConfigDict, Field

from fastapi_app.services.tool_catalog import prism_tool
from utils.subprocesses import hidden_process_kwargs

ROOT = Path(__file__).resolve().parents[4]
RATIOS = {"3:4": (900, 1200), "4:3": (1200, 900)}
POSITIONS = (0.09, 0.34, 0.59, 0.84)


class CoverRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    aspect: Literal["3:4", "4:3"] = "3:4"
    title: str = Field(default="", max_length=32)
    layout: Literal["top", "bottom", "none"] = "bottom"
    platform: str = "all"
    frame: int | None = Field(default=None, ge=0, le=3)
    primary: bool = True


def _read(command, path, options, seek=()):
    binary = ROOT / f"node_modules/@{command}-installer/win32-x64/{command}.exe"
    source = ["-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm,avi,mpeg,mpegts,flv,asf"]
    try:
        return subprocess.run(
            [str(binary), "-v", "error", *source, *seek, "-i", str(path), *options],
            check=True, timeout=6, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, **hidden_process_kwargs(),
        ).stdout
    except subprocess.TimeoutExpired:
        raise HTTPException(504, "视频取帧超时，请检查文件后重试。") from None
    except (subprocess.CalledProcessError, OSError):
        raise HTTPException(422, "无法提取视频画面，请检查文件格式。") from None


def _compose(source, options):
    width, height = size = RATIOS[options.aspect]
    # Keep the entire gameplay area visible when the platform aspect differs.
    image = ImageOps.fit(source, size).filter(ImageFilter.GaussianBlur(24))
    main = ImageOps.contain(source, size, Image.Resampling.LANCZOS)
    image.paste(main, ((width - main.width) // 2, (height - main.height) // 2))
    title = " ".join(options.title.split())
    if not title or options.layout == "none":
        return image

    font_path = Path(os.environ.get("SYSTEMROOT", "C:/Windows")) / "Fonts/msyhbd.ttc"
    if not font_path.is_file():
        raise HTTPException(503, "本机缺少中文标题字体，可选择无标题画面。")
    margin = int(width * 0.068)
    for size_px in range(int(width * 0.085), 31, -3):
        font = ImageFont.truetype(str(font_path), size_px)
        lines = [""]
        for char in title:
            if font.getlength(lines[-1] + char) > width - 2 * margin:
                lines.append("")
            lines[-1] += char
        if len(lines) <= 2:
            break
    line_height = int(size_px * 1.23)
    text_height = line_height * len(lines)
    top = options.layout == "top"
    y = margin + 16 if top else height - margin - text_height
    fade = Image.new("L", (1, height))
    depth = text_height + margin * 2 + 36
    fade.putdata([int(225 * max(0, 1 - (i / depth) ** 2)) for i in range(height)])
    if not top:
        fade = ImageOps.flip(fade)
    image.paste((7, 12, 24), (0, 0, width, height), fade.resize(image.size))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((margin, y - 22, margin + 94, y - 13), radius=4, fill="#FFD258")
    for index, line in enumerate(lines):
        draw.text((margin, y + index * line_height), line.strip(), font=font, anchor="lt",
                  fill="white", stroke_width=2, stroke_fill="#101521")
    return image


def _frames(path, options):
    raw = _read("ffprobe", path, ["-show_entries", "format=duration", "-of", "csv=p=0"])
    try:
        duration = float(raw)
        if not math.isfinite(duration) or duration <= 0:
            raise ValueError
    except ValueError:
        raise HTTPException(422, "无法读取视频时长。") from None
    output = []
    for index in range(len(POSITIONS)) if options.frame is None else (options.frame,):
        seconds = round(duration * POSITIONS[index], 3)
        data = _read("ffmpeg", path, ["-map", "0:v:0", "-frames:v", "1", "-vf",
                     "scale=1200:1200:force_original_aspect_ratio=decrease", "-f", "image2pipe",
                     "-vcodec", "png", "-"], ["-ss", str(seconds)])
        try:
            with Image.open(BytesIO(data)) as source:
                image = _compose(source.convert("RGB"), options)
        except OSError:
            raise HTTPException(422, "该位置没有可用画面，请检查源视频。") from None
        if options.frame is None:
            image.thumbnail((420, 420), Image.Resampling.LANCZOS)
            preview = BytesIO()
            image.save(preview, "JPEG", quality=90)
            output.append({"index": index, "seconds": seconds,
                           "url": "data:image/jpeg;base64," + base64.b64encode(preview.getvalue()).decode()})
        else:
            output.append(image)
    return output


async def store_cover(service, db, file_id, image, platform, primary, source):
    from fastapi_app.api.v1.files.router import COVER_LIBRARY_LOCK, _read_cover_library, _write_cover_library
    from fastapi_app.schemas.file import FileUpdate

    directory = service.covers_dir
    if directory.resolve() != directory or not directory.is_relative_to(ROOT):
        raise HTTPException(403, "本地封面必须保存在工作台目录内。")
    data = BytesIO()
    image.save(data, "JPEG", quality=94, subsampling=0)
    payload = data.getvalue()
    digest = hashlib.sha256(payload).hexdigest()[:24]
    key = f"local_{file_id}_{platform}_{digest}"
    path = directory / (key + ".jpg")
    relative = service._cover_rel_path(path.name)
    orientation = "landscape" if image.width > image.height else "portrait"
    async with COVER_LIBRARY_LOCK:
        library = _read_cover_library(service, file_id)
        if path.resolve() != path:
            raise HTTPException(409, "封面保存位置不可用。")
        if not path.exists():
            with path.open("xb") as stream:
                stream.write(payload)
        if not any(item["id"] == key for item in library["items"]):
            library["items"].append({"id": key, "path": relative, "platform": platform, "source": source,
                                     "orientation": orientation, "width": image.width, "height": image.height})
        library["selected"][f"{platform}:{orientation}"] = key
        _write_cover_library(service, file_id, library)
        if primary and not await service.update_file(db, file_id, FileUpdate(cover_image=relative)):
            raise HTTPException(409, "封面已入库，未能更新主封面。")
    return {"data": library, "cover_image": relative}


async def local_cover(service, db, file_id, options):
    from fastapi_app.api.v1.files.router import COVER_PLATFORMS

    if os.getenv("PRISM_LOCAL_STUDIO") != "1":
        raise HTTPException(404, "本地封面工坊未启用。")
    if options.platform not in COVER_PLATFORMS:
        raise HTTPException(400, "请选择有效的封面平台。")
    row = db.execute("SELECT file_path FROM file_records WHERE id=?", (file_id,)).fetchone()
    if not row or not row[0] or Path(row[0]).anchor.startswith("\\\\"):
        raise HTTPException(404, "没有找到本机视频素材。")
    directory = service.video_dir.resolve()
    path = (directory / row[0]).resolve()
    if not directory.is_relative_to(ROOT) or not path.is_relative_to(directory) or not path.is_file():
        raise HTTPException(404, "视频必须位于本机素材库中。")
    rendered = await asyncio.to_thread(_frames, path, options)
    if options.frame is None:
        return {"frames": rendered}
    return await store_cover(service, db, file_id, rendered[0], options.platform, options.primary, "frame")


@prism_tool(category="files", description="从本机视频生成一张排版封面，按时间先后选择第 0 至 3 个画面。默认仅存入封面库。",
            parameters={"type": "object", "required": ["file_id", "frame"], "additionalProperties": False,
                        "properties": {"file_id": {"type": "integer", "minimum": 1},
                                       "frame": {"type": "integer", "minimum": 0, "maximum": 3},
                                       "title": {"type": "string", "maxLength": 32},
                                       "aspect": {"type": "string", "enum": ["3:4", "4:3"]},
                                       "primary": {"type": "boolean", "default": False}}})
async def studio_video_cover(file_id: int, frame: int, title: str = "", aspect: str = "3:4",
                             primary: bool = False) -> dict:
    """Example: {"file_id": 1, "frame": 1, "title": "海岛挑战", "primary": true}."""
    if os.getenv("PRISM_LOCAL_STUDIO") != "1":
        return {"error": "本地封面工坊未启用。"}
    from fastapi_app.api.v1.files.services import FileService
    from fastapi_app.db.session import main_db_pool
    try:
        request = CoverRequest(frame=frame, title=title, aspect=aspect, primary=primary)
        with main_db_pool.get_connection() as db:
            result = await local_cover(FileService(), db, file_id, request)
        return {"success": True, "cover_image": result["cover_image"]}
    except HTTPException as exc:
        return {"error": exc.detail}
