package main

import (
	"context"
	"strconv"
	"strings"
	"time"

	m "github.com/oceanengine/ad_open_sdk_go/models"
)

// Accept trailing decimal zeroes but never round an amount or a counter.
func decimal(s string, scale int) (int64, bool) {
	whole, fraction, dot := strings.Cut(s, ".")
	if whole == "" || (dot && fraction == "") || len(s) > 64 {
		return 0, false
	}
	for _, c := range whole + fraction {
		if c < '0' || c > '9' {
			return 0, false
		}
	}
	fraction = strings.TrimRight(fraction, "0")
	if len(fraction) > scale {
		return 0, false
	}
	n, err := strconv.ParseInt(whole+fraction+strings.Repeat("0", scale-len(fraction)), 10, 64)
	return n, err == nil
}

func (r *request) report(ctx context.Context, out record, now time.Time) (record, *failure) {
	day := now.In(time.FixedZone("UTC+8", 8*60*60)).Format("2006-01-02")
	res, resp, err := r.client.ReportCustomGetV30Api().Get(ctx).AccessToken(r.Token).AdvertiserId(r.advertiser).
		DataTopic("BASIC_DATA").Dimensions([]string{"promotion_id"}).
		Metrics([]string{"stat_cost", "show_cnt", "click_cnt", "convert_cnt"}).
		Filters([]*m.ReportCustomGetV30FiltersInner{{Field: "promotion_id", Type: 1, Values: []string{r.PromotionID}}}).
		OrderBy([]*m.ReportCustomGetV30OrderByInner{{Field: "stat_cost", Type: m.DESC_ReportCustomGetV30OrderByType.Ptr()}}).
		StartTime(day + " 00:00:00").EndTime(day + " 23:59:59").Execute()
	if res == nil {
		res = new(m.ReportCustomGetV30Response)
	}
	if problem := checked(resp, err, res.Code, false, "查询当日报表"); problem != nil {
		return nil, problem
	}
	invalid := fail(502, "报表缺少有效指标或广告编号不匹配。")
	d := res.Data
	if d == nil || len(d.Rows) > 1 {
		return nil, invalid
	}
	if d.Rows == nil && (d.PageInfo == nil || d.PageInfo.TotalNumber == nil || *d.PageInfo.TotalNumber != 0) {
		return nil, invalid
	}
	if p := d.PageInfo; p != nil && ((p.TotalNumber != nil && *p.TotalNumber != int64(len(d.Rows))) || (p.TotalPage != nil && *p.TotalPage > 1)) {
		return nil, invalid
	}
	out["hasData"] = len(d.Rows) > 0
	if len(d.Rows) == 0 {
		return out, nil
	}
	row := d.Rows[0]
	if row == nil || row.Dimensions["promotion_id"] != r.PromotionID {
		return nil, invalid
	}
	for field, label := range map[string]string{
		"stat_cost": "spendFen", "show_cnt": "impressions", "click_cnt": "clicks", "convert_cnt": "conversions",
	} {
		scale := 0
		if field == "stat_cost" {
			scale = 2
		}
		n, ok := decimal(row.Metrics[field], scale)
		if !ok {
			return nil, invalid
		}
		out[label] = n
	}
	return out, nil
}
