// GameOps offline check. This binary has no network transport or credential source.
package main

import (
	"context"
	"crypto/md5" // OceanEngine's upload API requires this file checksum.
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	sdk "github.com/oceanengine/ad_open_sdk_go"
	"github.com/oceanengine/ad_open_sdk_go/config"
	m "github.com/oceanengine/ad_open_sdk_go/models"
)

const (
	advertiser = 10001
	dummyToken = "gameops-local-only"
	maxVideo   = 256 << 20
)

type job struct {
	ID, Title, File, Digest string
	BudgetFen               int64
}

type object = map[string]any

func check(stage string, res *http.Response, err error, code *int64) error {
	if res != nil && res.Body != nil {
		res.Body.Close()
	}
	if err != nil {
		return fmt.Errorf("%s: %w", stage, err)
	}
	if res == nil || res.StatusCode != http.StatusOK || code == nil || *code != 0 {
		return fmt.Errorf("%s: unexpected SDK response", stage)
	}
	return nil
}

func run(j job) (object, error) {
	if j.ID == "" || j.Title == "" || !filepath.IsAbs(j.File) || j.BudgetFen < 1 || j.BudgetFen > 1e12 {
		return nil, errors.New("invalid local job")
	}
	video, err := os.Open(j.File)
	if err != nil {
		return nil, err
	}
	defer video.Close()
	data, err := io.ReadAll(io.LimitReader(video, maxVideo+1))
	if err != nil {
		return nil, err
	}
	if len(data) == 0 || len(data) > maxVideo || fmt.Sprintf("%x", sha256.Sum256(data)) != j.Digest {
		return nil, errors.New("empty, oversized or changed file")
	}

	mock := newMock(j)
	cfg := config.NewConfiguration()
	cfg.Host = mockHost
	cfg.UseLogMw = false
	cfg.HTTPClient = &http.Client{Transport: mock, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	client := sdk.Init(cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	name := filepath.Base(j.File)
	u, res, err := client.FileVideoAdV2Api().Post(ctx).AccessToken(dummyToken).
		AdvertiserId(advertiser).Filename(name).IsAigc(true).UploadType("UPLOAD_BY_FILE").
		VideoFile(&m.FormFileInfo{FileName: name, FileBytes: data}).VideoSignature(fmt.Sprintf("%x", md5.Sum(data))).Execute()
	if u == nil {
		u = new(m.FileVideoAdV2Response)
	}
	if err := check("upload", res, err, u.Code); err != nil {
		return nil, err
	}
	if u.Data == nil || u.Data.VideoId == nil || *u.Data.VideoId == "" {
		return nil, errors.New("missing video ID")
	}

	yuan := float64(j.BudgetFen) / 100
	project := m.ProjectCreateV30Request{
		AdvertiserId: advertiser, AdType: "ALL", Name: j.Title, Operation: m.DISABLE_ProjectCreateV30Operation.Ptr(),
		LandingType: "MICRO_GAME", MicroPromotionType: m.BYTE_GAME_ProjectCreateV30MicroPromotionType.Ptr(), MarketingGoal: "VIDEO_AND_IMAGE",
		DeliveryRange:   m.ProjectCreateV30RequestDeliveryRange{InventoryCatalog: "UNIVERSAL_SMART"},
		DeliverySetting: m.ProjectCreateV30RequestDeliverySetting{BudgetMode: "BUDGET_MODE_DAY", Budget: &yuan, BidType: "NO_BID"},
	}
	p, res, err := client.ProjectCreateV30Api().Post(ctx).AccessToken(dummyToken).ProjectCreateV30Request(project).Execute()
	if p == nil {
		p = new(m.ProjectCreateV30Response)
	}
	if err := check("project", res, err, p.Code); err != nil {
		return nil, err
	}
	if p.Data == nil || p.Data.ProjectId == nil {
		return nil, errors.New("missing project ID")
	}

	promo := m.PromotionCreateV30Request{
		AdvertiserId: advertiser, Name: j.Title, ProjectId: *p.Data.ProjectId, Operation: m.DISABLE_PromotionCreateV30Operation.Ptr(),
		PromotionMaterials: &m.PromotionCreateV30RequestPromotionMaterials{
			TitleMaterialList: []*m.PromotionCreateV30RequestPromotionMaterialsTitleMaterialListInner{{Title: j.Title}},
			VideoMaterialList: []*m.PromotionCreateV30RequestPromotionMaterialsVideoMaterialListInner{{
				VideoId: u.Data.VideoId, ImageMode: "CREATIVE_IMAGE_MODE_VIDEO_VERTICAL",
			}},
		},
	}
	a, res, err := client.PromotionCreateV30Api().Post(ctx).AccessToken(dummyToken).PromotionCreateV30Request(promo).Execute()
	if a == nil {
		a = new(m.PromotionCreateV30Response)
	}
	if err := check("promotion", res, err, a.Code); err != nil {
		return nil, err
	}
	if a.Data == nil || a.Data.PromotionId == nil || len(a.Data.ErrorList) > 0 {
		return nil, errors.New("invalid mocked promotion result")
	}

	pid := strconv.FormatInt(*a.Data.PromotionId, 10)
	rpt, res, err := client.ReportCustomGetV30Api().Get(ctx).AccessToken(dummyToken).AdvertiserId(advertiser).
		DataTopic("BASIC_DATA").Dimensions([]string{"promotion_id"}).Metrics([]string{"stat_cost", "show_cnt", "click_cnt", "convert_cnt"}).
		Filters([]*m.ReportCustomGetV30FiltersInner{{Field: "promotion_id", Type: 1, Values: []string{pid}}}).
		OrderBy([]*m.ReportCustomGetV30OrderByInner{{Field: "stat_cost"}}).
		StartTime("2026-01-01 00:00:00").EndTime("2026-01-01 23:59:59").Execute()
	if rpt == nil {
		rpt = new(m.ReportCustomGetV30Response)
	}
	if err := check("report", res, err, rpt.Code); err != nil {
		return nil, err
	}
	if rpt.Data == nil || len(rpt.Data.Rows) != 1 || rpt.Data.Rows[0] == nil || rpt.Data.Rows[0].Dimensions["promotion_id"] != pid {
		return nil, errors.New("wrong mock report row")
	}

	result := object{
		"id": j.ID, "title": j.Title, "budgetFen": j.BudgetFen, "sha256": j.Digest,
		"mode": "local", "simulated": true, "mock": true, "status": "PAUSED", "actualSpendFen": 0,
		"sdk": "github.com/oceanengine/ad_open_sdk_go", "sdkVersion": config.Version,
		"transport": "in-memory", "requests": mock.calls, "videoId": *u.Data.VideoId,
		"projectId": strconv.FormatInt(*p.Data.ProjectId, 10), "promotionId": pid,
	}
	metrics := rpt.Data.Rows[0].Metrics
	for key, label := range map[string]string{"show_cnt": "impressions", "click_cnt": "clicks", "convert_cnt": "conversions"} {
		n, err := strconv.ParseInt(metrics[key], 10, 64)
		if err != nil || n < 0 {
			return nil, fmt.Errorf("invalid metric %s", key)
		}
		result[label] = n
	}
	var units, cents int64
	if _, err := fmt.Sscanf(metrics["stat_cost"], "%d.%02d", &units, &cents); err != nil {
		return nil, err
	}
	result["spendFen"] = units*100 + cents
	return result, nil
}

func main() {
	var j job
	dec := json.NewDecoder(os.Stdin)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&j); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	value, err := run(j)
	if err == nil {
		err = json.NewEncoder(os.Stdout).Encode(value)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
