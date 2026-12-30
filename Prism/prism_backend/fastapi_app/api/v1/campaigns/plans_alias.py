"""The mounted /plans routes use workspace SQLite, separate from /campaigns schedules."""
from fastapi import APIRouter, HTTPException

from fastapi_app.services.matrix_drafts import DraftID, PlanCreateRequest, PlanUpdateRequest, draft_response
from myUtils.campaign_manager import campaign_manager

router = APIRouter(prefix="/plans", tags=["计划管理"])


@router.get("")
def list_plans():
    return draft_response(campaign_manager.get_all_plans, key="items")


@router.post("")
def create_plan(request: PlanCreateRequest):
    return draft_response(request.save)


@router.get("/{plan_id}")
def get_plan_detail(plan_id: DraftID):
    return draft_response(campaign_manager.get_plan, plan_id, key="plan")


@router.put("/{plan_id}")
def update_plan(plan_id: DraftID, request: PlanUpdateRequest):
    return draft_response(campaign_manager.update_plan, plan_id, request.model_dump(exclude_unset=True))


@router.delete("/{plan_id}")
def delete_plan(plan_id: DraftID):
    return draft_response(campaign_manager.delete_plan, plan_id)


@router.post("/{plan_id}/publish")
def publish_plan(plan_id: DraftID):
    raise HTTPException(409, "草稿不会自动发布，请在矩阵发布页核对后手动提交")


@router.get("/{plan_id}/packages")
def get_plan_packages(plan_id: DraftID):
    return draft_response(campaign_manager.get_packages_by_plan, plan_id, key="packages")
