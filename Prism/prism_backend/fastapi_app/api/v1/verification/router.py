"""
OTP验证码路由（FastAPI版）
"""
from fastapi import APIRouter, HTTPException, BackgroundTasks, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field
import sys
import asyncio
from pathlib import Path

# 添加platforms模块到路径
sys.path.insert(0, str(Path(__file__).parent.parent.parent.parent.parent))

from platforms.verification import verification_manager

class VerificationRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def protected(request: Request):
            try:
                response = await handle(request)
            except RequestValidationError:
                # Pydantic's validation errors can include the submitted value.
                raise HTTPException(422, "验证请求参数无效") from None
            response.headers["Cache-Control"] = "no-store"
            return response

        return protected


router = APIRouter(prefix="/verification", tags=["验证码"], route_class=VerificationRoute)


def _local():
    return getattr(verification_manager, "local_only", False) is True


@router.post('/callback',summary='Authenticated gateway verification-code forwarding')
async def verification_callback(request: Request):
    if _local():
        raise HTTPException(403, "本地工作台仅支持手动输入验证码")
    from fastapi_app.services.verification_callback import authorize,submit_callback
    authorize(request.headers.get('authorization'))
    try:payload=await request.json()
    except Exception:raise HTTPException(400,'无效的验证码回调')
    return await submit_callback(payload,verification_manager)


class SubmitCodeRequest(BaseModel):
    """提交验证码请求"""
    account_id: str
    code: str = Field(pattern=r"^[0-9]{4,8}$", repr=False)


@router.get("/otp-events")
async def pending_verification_events(background_tasks: BackgroundTasks):
    try:
        events = await asyncio.to_thread(verification_manager.get_pending_events)
        if events and not _local():
            from fastapi_app.services.feishu_project import prism_route_verification_events
            background_tasks.add_task(prism_route_verification_events, send=True)
        return {"events": events}
    except Exception:
        raise HTTPException(status_code=503, detail="验证码回传服务暂不可用")


@router.post("/submit-code")
async def submit_verification_code(request: SubmitCodeRequest):
    """
    提交验证码
    前端用户输入验证码后调用此接口
    """
    try:
        success = await asyncio.to_thread(
            verification_manager.submit_code,
            account_id=request.account_id,
            code=request.code
        )
    except Exception:
        raise HTTPException(status_code=503, detail="验证码回传服务暂不可用")

    if success:
        return {
            "success": True,
            "message": "验证码已提交"
        }
    else:
        raise HTTPException(
            status_code=400,
            detail="提交验证码失败"
        )


class ResendRequest(BaseModel):
    account_id: str


@router.post("/resend-code")
async def resend_verification_code(request: ResendRequest):
    try:
        if not await asyncio.to_thread(verification_manager.request_resend, request.account_id):
            raise HTTPException(status_code=409, detail="验证请求已过期或不支持重新发送")
    except ValueError:
        raise HTTPException(status_code=429, detail="请等待60秒后重新获取验证码")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=503, detail="验证码回传服务暂不可用")
    return {"success": True, "message": "已通知发布浏览器重新获取，请以平台发送结果为准"}


@router.post("/cancel")
async def cancel_verification(request: ResendRequest):
    if not _local():
        raise HTTPException(404, detail="此环境不支持取消验证")
    try:
        cancelled = await asyncio.to_thread(verification_manager.cancel, request.account_id)
    except Exception:
        raise HTTPException(503, detail="验证码回传服务暂不可用")
    if not cancelled:
        raise HTTPException(409, detail="验证请求已处理或已过期")
    return {"success": True, "message": "已取消本次验证"}
