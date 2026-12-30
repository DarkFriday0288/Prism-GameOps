"""FastAPI entry points for the local GameOps worker."""
import re

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from fastapi_app.services import gameops as service


def local_request(request: Request) -> None:
    service.enabled()
    loopback = r"(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?"
    origin = request.headers.get("origin")
    if (request is None or not request.client or request.client.host not in {"127.0.0.1", "::1"}
            or not re.fullmatch(loopback, request.headers.get("host", ""))
            or (origin is not None and not re.fullmatch("https?://" + loopback, origin))):
        raise HTTPException(403, "仅允许本机工作台请求")
    if request.method == "POST" and request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "请使用 JSON 请求")


router = APIRouter(prefix="/gameops", tags=["GameOps 离线成片"], dependencies=[Depends(local_request)])


@router.get("/runtime")
async def runtime():
    import os
    if os.getenv("PRISM_LOCAL_STUDIO") != "1":
        raise HTTPException(404, detail="未启用本机工作台")
    from fastapi_app.services.studio_health import runtime_status
    return await runtime_status()


@router.get("/state")
async def state():
    return await service.request_gameops("state")


@router.post("/ocean")
async def ocean(request: Request):
    # Parse locally so a validation error never echoes the form or a credential.
    from starlette.concurrency import run_in_threadpool
    from fastapi.responses import JSONResponse
    from pydantic import TypeAdapter
    from fastapi_app.services import studio_ocean
    if (request.headers.get("origin") != "http://127.0.0.1:17733" or
            request.headers.get("x-prism-action") != "ocean-console"):
        raise HTTPException(403, "请从本机游戏投放页打开广告管理。")
    try:
        raw = await request.body()
        if len(raw) > 8192:
            raise ValueError
        order = TypeAdapter(studio_ocean.Order | studio_ocean.ReceiptQuery).validate_json(raw)
    except ValueError:
        raise HTTPException(400, "请检查广告主、项目编号与广告参数。") from None
    try:
        result = await run_in_threadpool(studio_ocean.execute, order,
                                         request.headers.get("x-prism-ocean-token", ""))
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(503, "广告连接或回执存储异常，请先核对平台记录，避免重复操作。") from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@router.post("/jobs", status_code=202)
async def create(job: service.Job):
    return await service.request_gameops("jobs", job.model_dump())


@router.post("/retry", status_code=202)
async def retry(ref: service.JobRef):
    return await service.request_gameops("retry", ref.model_dump())


@router.post("/import")
async def add_material(ref: service.JobRef):
    return await service.import_media(ref)


@router.get("/runs/{id}/{file}")
@router.head("/runs/{id}/{file}", include_in_schema=False)
async def artifact(id: str, file: str):
    target = service.run_file(id, file)
    return FileResponse(target, media_type=service.FILES[file],
                        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                                 "Cross-Origin-Resource-Policy": "same-site"})
