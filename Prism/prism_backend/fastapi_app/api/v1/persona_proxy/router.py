"""
Persona 代理网关管理 API。

提供订阅 URL 导入、配置生成、热重载、状态查询、取消导入能力。
前端对应页面: /persona-proxy
"""
import asyncio
from contextlib import suppress
import threading
import time
from typing import Any
from fastapi import APIRouter, Body, HTTPException, Request

from fastapi_app.services.studio_subscription import SubscriptionCancelled, SubscriptionError, SubscriptionTimeout
from fastapi_app.services import persona_proxy_gateway as gw

router = APIRouter(prefix="/persona-proxy", tags=["代理网关"])


async def _watch_disconnect(request: Request, cancelled: threading.Event):
    # FastAPI has already read and validated the import body. For POST/DELETE
    # drain any remaining request frames, then sleep until the peer goes away.
    while True:
        if (await request.receive())["type"] == "http.disconnect":
            cancelled.set()
            return


async def _execute(action, *args, request: Request | None = None):
    deadline = time.monotonic() + 0.5
    admission = threading.Lock()
    started = False
    busy = "网关处理繁忙，请稍后重试。"
    cancelled = threading.Event()
    watcher = asyncio.create_task(_watch_disconnect(request, cancelled)) if request else None

    def run():
        nonlocal started
        with admission:
            if cancelled.is_set() or time.monotonic() > deadline:
                raise SubscriptionTimeout(busy)
            started = True
        return action(*args, cancelled=cancelled) if watcher else action(*args)

    try:
        # Only bound time waiting for a free worker. Once admitted, the gateway
        # must have time to finish or roll back a reload before we send a reply.
        worker = asyncio.create_task(asyncio.to_thread(run))
        done, _ = await asyncio.wait({worker}, timeout=max(0, deadline - time.monotonic()))
        if not done:
            with admission:
                if not started:
                    cancelled.set()
                    worker.cancel()
                    raise SubscriptionTimeout(busy)
        return {"status": "success", "result": await worker}
    except asyncio.CancelledError:
        # Cancelling an asyncio waiter does not stop its synchronous worker.
        cancelled.set()
        worker.cancel()
        raise
    except SubscriptionCancelled as e:
        raise HTTPException(status_code=499, detail=str(e)) from None
    except SubscriptionTimeout as e:
        raise HTTPException(status_code=504, detail=str(e)) from None
    except SubscriptionError as e:
        raise HTTPException(status_code=400, detail=str(e)) from None
    except gw.GatewayError as e:
        raise HTTPException(status_code=409, detail=str(e)) from None
    except Exception:
        # Raw parser / HTTP errors may contain subscription links and node secrets.
        raise HTTPException(status_code=502, detail="网关操作失败，请检查订阅格式和本机网关状态。") from None
    finally:
        if watcher:
            watcher.cancel()
            with suppress(asyncio.CancelledError):
                await watcher


@router.get("")
async def status():
    return await _execute(gw.current_status)


@router.get("/meta")
async def meta():
    """返回网关基础信息（端口起点、控制器地址）。"""
    return {
        "status": "success",
        "result": {
            "base_port": gw.BASE_PORT,
            "controller_url": gw.CONTROLLER_URL,
            "config_path": str(gw.CONFIG_PATH),
        },
    }


@router.put("/subscription")
async def set_subscription(request: Request, data: Any = Body(None, json_schema_extra={"oneOf": [
    {"type": "object", "required": [key], "properties": {key: {"type": "string"}}, "additionalProperties": False}
    for key in ("url", "content")
]})):
    """导入订阅地址或本地粘贴的订阅原文。两种方式使用相同的节点校验和热重载。"""
    # FastAPI's default validation detail echoes invalid inputs, including secrets.
    if (not isinstance(data, dict) or set(data) not in ({"url"}, {"content"})
            or not isinstance(next(iter(data.values())), str)):
        raise HTTPException(status_code=400, detail="请仅提交订阅地址或订阅原文中的一项。")
    if "content" in data:
        return await _execute(gw.generate_and_reload, None, data["content"], request=request)
    url = data["url"].strip()
    if not url or not url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="请输入合法的订阅地址。")
    return await _execute(gw.generate_and_reload, url, request=request)


@router.delete("/subscription")
async def clear_subscription(request: Request):
    return await _execute(gw.clear_subscription, request=request)


@router.post("/reload")
async def reload(request: Request):
    return await _execute(gw.reload_existing, request=request)
