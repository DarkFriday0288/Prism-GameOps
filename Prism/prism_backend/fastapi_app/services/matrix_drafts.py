"""Save a matrix plan plus its package rows without creating publish tasks."""
from typing import Annotated, Any, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator

from fastapi_app.services.tool_catalog import prism_tool
from myUtils.campaign_manager import DraftError, campaign_manager

DraftID = Annotated[int, Field(gt=0, le=2**53 - 1)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=512)]
Selection = Annotated[list[Label], Field(min_length=1, max_length=5000)]
Mode = Literal["random", "fixed", "round_robin"]


class DraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="after")
    def unique_selections(self):
        for field in ("account_ids", "material_ids", "platforms"):
            ids = getattr(self, field, None)
            if ids and (len(set(ids)) != len(ids) or any(key in {"0", "undefined", "null"} for key in ids)):
                raise ValueError("请检查所选平台、账号和素材，不能包含无效或重复的 ID")
        return self


class PackageDraft(DraftRequest):
    name: Label
    platform: Label
    account_ids: Selection
    material_ids: Selection
    dispatch_mode: Mode = "random"
    time_strategy: dict[str, Any] | None = None
    created_by: Label = "api"


class TaskPackageCreateRequest(PackageDraft):
    plan_id: DraftID


class TaskPackageUpdateRequest(DraftRequest):
    name: Label | None = None
    account_ids: Selection | None = None
    material_ids: Selection | None = None
    dispatch_mode: Mode | None = None
    time_strategy: dict[str, Any] | None = None


class PlanCreateRequest(DraftRequest):
    name: Label
    platform: Label | None = None
    platforms: Selection | None = None
    start_date: str | None = None
    end_date: str | None = None
    goal_type: Label = "other"
    remark: str = ""
    created_by: Label = "api"
    packages: list[PackageDraft] = Field(default_factory=list, max_length=100)

    def save(self):
        data = self.model_dump()
        platforms = data["platforms"] or []
        if self.platform and self.platform not in platforms:
            platforms.append(self.platform)
        data["platforms"] = platforms
        return campaign_manager.create_plan(data)


class PlanUpdateRequest(DraftRequest):
    name: Label | None = None
    platforms: Selection | None = None
    start_date: str | None = None
    end_date: str | None = None
    goal_type: Label | None = None
    remark: str | None = None


def draft_response(operation, *args, key=None):
    try:
        result = operation(*args)
    except DraftError as exc:
        raise HTTPException(exc.status, str(exc)) from None
    if key:
        result = {"success": True, key: result}
    if not isinstance(result, dict) or result.get("success") is not True:
        raise HTTPException(503, "未能确认草稿操作结果，请刷新列表")
    return {"status": "success", "result": result}


@prism_tool(category="campaigns", description="查询工作区矩阵草稿，传入 plan_id 可查看任务包。不会生成任务或发布。",
            parameters={"type": "object", "properties": {"plan_id": {"type": "integer", "minimum": 1}},
                        "additionalProperties": False})
def list_matrix_drafts(plan_id=None):
    try:
        if plan_id is None:
            return {"items": [row for row in campaign_manager.get_all_plans()
                              if row["goal_type"] == "matrix_publish" and row["status"] == "draft"]}
        if type(plan_id) is not int or not 0 < plan_id < 2**53:
            return {"error": "草稿 ID 无效"}
        plan = campaign_manager.get_plan(plan_id)
        if plan["goal_type"] != "matrix_publish" or plan["status"] != "draft":
            return {"error": "找不到矩阵草稿"}
        return {"plan": plan}
    except DraftError as exc:
        return {"error": str(exc)}


@prism_tool(category="campaigns", description="在工作区同时保存矩阵草稿和每个平台的任务包。只保存，不生成发布任务。",
            parameters=PlanCreateRequest.model_json_schema())
def save_matrix_draft(**kwargs):
    try:
        return PlanCreateRequest.model_validate({**kwargs, "goal_type": "matrix_publish"}).save()
    except ValidationError:
        return {"error": "请检查草稿内容，并选择平台、账号和素材"}
    except DraftError as exc:
        return {"error": str(exc)}
