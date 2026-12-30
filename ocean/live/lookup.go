package main

import (
	"context"
	"strconv"

	m "github.com/oceanengine/ad_open_sdk_go/models"
)

const maxBudgetFen int64 = 1_000_000_000_000

type projectInfo struct {
	name, operation, status, landingType, microType string
	budget                                          int64
}

func (p projectInfo) describe(out record) {
	out["projectName"], out["projectOperation"] = p.name, p.operation
	out["landingType"], out["microType"], out["budgetFen"] = p.landingType, p.microType, p.budget
	if p.status != "" {
		out["status"] = p.status
	}
}

func (p projectInfo) check(expected int64, enable bool) *failure {
	if p.landingType != "MICRO_GAME" || (p.microType != "WECHAT_GAME" && p.microType != "BYTE_GAME") {
		return fail(409, "仅支持微信或抖音小游戏项目。")
	}
	if p.status == "PROJECT_STATUS_DELETE" || p.status == "PROJECT_STATUS_DONE" {
		return fail(409, "项目已删除或结束。")
	}
	if p.budget <= 0 || p.budget != expected {
		return fail(409, "项目日预算无效或已变化，请重新核对。")
	}
	if enable && (p.operation != "ENABLE" || (p.status != "" && p.status != "PROJECT_STATUS_ENABLE")) {
		return fail(409, "项目未启用或尚不具备投放条件。")
	}
	return nil
}

func value[T ~string](v *T) string {
	if v == nil {
		return ""
	}
	return string(*v)
}
func enum[T ~string](v *T) string {
	s := value(v)
	if !enumPattern.MatchString(s) {
		return ""
	}
	return s
}

func (r *request) readProject(ctx context.Context) (projectInfo, *failure) {
	var p projectInfo
	res, resp, err := r.client.ProjectListV30Api().Get(ctx).AccessToken(r.Token).AdvertiserId(r.advertiser).
		Filtering(m.ProjectListV30Filtering{Ids: []int64{r.project}}).
		Fields([]string{"advertiser_id", "project_id", "name", "opt_status", "status", "landing_type", "micro_promotion_type", "delivery_setting"}).Execute()
	if res == nil {
		res = new(m.ProjectListV30Response)
	}
	if problem := checked(resp, err, res.Code, false, "查询项目"); problem != nil {
		return p, problem
	}
	if res.Data == nil || len(res.Data.List) != 1 {
		return p, fail(404, "未查到唯一的项目，请核对广告主与项目编号。")
	}
	item := res.Data.List[0]
	if item == nil || item.AdvertiserId == nil || *item.AdvertiserId != r.advertiser ||
		item.ProjectId == nil || *item.ProjectId != r.project {
		return p, fail(409, "项目与广告主不匹配。")
	}
	p.landingType, p.microType = enum(item.LandingType), enum(item.MicroPromotionType)
	p.operation, p.status = enum(item.OptStatus), enum(item.Status)
	if p.operation != "ENABLE" && p.operation != "DISABLE" {
		return p, fail(502, "无法确认项目开关。")
	}
	if validName(value(item.Name), r.Token) {
		p.name = *item.Name
	}
	if d := item.DeliverySetting; d != nil && value(d.BudgetMode) == "BUDGET_MODE_DAY" && d.Budget != nil {
		n, ok := decimal(strconv.FormatFloat(*d.Budget, 'f', -1, 64), 2)
		if ok && n <= maxBudgetFen {
			p.budget = n
		}
	}
	return p, nil
}

type promotionInfo struct {
	operation, status, video string
}

func (p promotionInfo) describe(out record) {
	out["operation"], out["status"], out["videoId"] = p.operation, p.status, p.video
}

func (r *request) readPromotion(ctx context.Context) (promotionInfo, *failure) {
	var p promotionInfo
	res, resp, err := r.client.PromotionListV30Api().Get(ctx).AccessToken(r.Token).AdvertiserId(r.advertiser).
		Filtering(m.PromotionListV30Filtering{Ids: []int64{r.promotion}, ProjectId: &r.project}).
		Fields([]string{"advertiser_id", "project_id", "promotion_id", "opt_status", "status", "promotion_materials"}).Execute()
	if res == nil {
		res = new(m.PromotionListV30Response)
	}
	if problem := checked(resp, err, res.Code, false, "查询广告"); problem != nil {
		return p, problem
	}
	if res.Data == nil || len(res.Data.List) != 1 {
		return p, fail(404, "未查到唯一的广告，请核对广告主、项目与广告编号。")
	}
	item := res.Data.List[0]
	if item == nil || item.AdvertiserId == nil || *item.AdvertiserId != r.advertiser ||
		item.ProjectId == nil || *item.ProjectId != r.project ||
		item.PromotionId == nil || *item.PromotionId != r.promotion {
		return p, fail(409, "广告与指定的广告主或项目不匹配。")
	}
	p.operation, p.status = enum(item.OptStatus), enum(item.Status)
	if p.status == "" || p.operation == "" {
		return p, fail(502, "平台未返回可核实的广告状态。")
	}
	materials := item.PromotionMaterials
	if materials != nil && len(materials.VideoMaterialList) == 1 {
		video := materials.VideoMaterialList[0]
		if video != nil && assetPattern.MatchString(value(video.VideoId)) {
			p.video = *video.VideoId
		}
	}
	return p, nil
}
