"""Workspace task-package CRUD. Never enqueue work on draft save."""
import os

from fastapi import APIRouter, HTTPException

from fastapi_app.services.matrix_drafts import (
    DraftID, TaskPackageCreateRequest, TaskPackageUpdateRequest, draft_response,
)
from myUtils.campaign_manager import campaign_manager

router = APIRouter(prefix="/task-packages", tags=["任务包管理"])


@router.post("")
def create_task_package(request: TaskPackageCreateRequest):
    return draft_response(campaign_manager.create_task_package, request.model_dump())


@router.get("")
def list_task_packages(plan_id: DraftID | None = None):
    return draft_response(campaign_manager.get_packages_by_plan, plan_id, key="items")


@router.get("/{package_id}")
def get_task_package(package_id: DraftID):
    return draft_response(campaign_manager.get_task_package, package_id, key="package")


@router.put("/{package_id}")
def update_task_package(package_id: DraftID, request: TaskPackageUpdateRequest):
    return draft_response(campaign_manager.update_task_package, package_id, request.model_dump(exclude_unset=True))


@router.delete("/{package_id}")
def delete_task_package(package_id: DraftID):
    return draft_response(campaign_manager.delete_task_package, package_id)


@router.post("/{package_id}/generate-tasks")
def generate_tasks(package_id: DraftID):
    if os.getenv("PRISM_LOCAL_STUDIO") == "1":
        raise HTTPException(409, "本机草稿只保存任务包，未生成发布任务")
    return draft_response(campaign_manager.generate_tasks_from_package, package_id)
