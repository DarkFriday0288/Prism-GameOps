package main

import (
	"bytes"
	"crypto/md5"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"

	m "github.com/oceanengine/ad_open_sdk_go/models"
)

const mockHost = "gameops.invalid"

// No socket, proxy or DNS lookup. Validate the bytes serialized by the real SDK.
// Every other HTTP request (including a change of host or call order) fails closed.
type mockTransport struct {
	j                  job
	project, promotion int64
	video              string
	calls              []object
}

func newMock(j job) *mockTransport {
	hash := sha256.Sum256([]byte(j.ID))
	// Deliberately exercise the int64 to decimal-string boundary with large IDs.
	base := int64(binary.BigEndian.Uint64(hash[:8])%400000000000000000) + 100000000000000000
	return &mockTransport{j: j, project: base, promotion: base + 500000000000000000, video: "mock-" + j.Digest[:24]}
}

func (t *mockTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.Body != nil {
		defer r.Body.Close()
	}
	if r.URL.Scheme != "https" || r.URL.Host != mockHost || r.Header.Get("Access-Token") != dummyToken {
		return nil, errors.New("blocked external or unauthenticated request")
	}
	paths := []string{
		"POST /open_api/2/file/video/ad/",
		"POST /open_api/v3.0/project/create/",
		"POST /open_api/v3.0/promotion/create/",
		"GET /open_api/v3.0/report/custom/get/",
	}
	step := len(t.calls)
	if step >= len(paths) || r.Method+" "+r.URL.Path != paths[step] {
		return nil, errors.New("unexpected request order")
	}
	log := object{"method": r.Method, "path": r.URL.Path, "code": 0}
	var data object
	switch step {
	case 0:
		// No temp files. Parse the form only in memory and check both checksums.
		if err := r.ParseMultipartForm(maxVideo + 1<<20); err != nil {
			return nil, err
		}
		defer r.MultipartForm.RemoveAll()
		f, header, err := r.FormFile("video_file")
		if err != nil {
			return nil, err
		}
		defer f.Close()
		md, sha := md5.New(), sha256.New()
		size, err := io.Copy(io.MultiWriter(md, sha), f)
		if err != nil {
			return nil, err
		}
		if r.FormValue("advertiser_id") != strconv.Itoa(advertiser) || r.FormValue("upload_type") != "UPLOAD_BY_FILE" ||
			r.FormValue("video_signature") != fmt.Sprintf("%x", md.Sum(nil)) || fmt.Sprintf("%x", sha.Sum(nil)) != t.j.Digest ||
			r.FormValue("filename") != header.Filename || r.FormValue("is_aigc") != "true" {
			return nil, errors.New("video upload did not match local file")
		}
		log["bytes"] = size
		data = object{"video_id": t.video, "size": size}
	case 1:
		var p m.ProjectCreateV30Request
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil {
			return nil, err
		}
		if p.AdvertiserId != advertiser || p.Name != t.j.Title || p.Operation == nil || *p.Operation != "DISABLE" ||
			p.LandingType != "MICRO_GAME" || p.DeliverySetting.Budget == nil || *p.DeliverySetting.Budget != float64(t.j.BudgetFen)/100 {
			return nil, errors.New("invalid or unpaused project")
		}
		log["operation"] = *p.Operation
		log["budgetYuan"] = *p.DeliverySetting.Budget
		data = object{"project_id": t.project}
	case 2:
		var a m.PromotionCreateV30Request
		if err := json.NewDecoder(r.Body).Decode(&a); err != nil {
			return nil, err
		}
		mat := a.PromotionMaterials
		if a.AdvertiserId != advertiser || a.ProjectId != t.project || a.Operation == nil || *a.Operation != "DISABLE" ||
			mat == nil || len(mat.VideoMaterialList) != 1 || mat.VideoMaterialList[0] == nil || mat.VideoMaterialList[0].VideoId == nil ||
			*mat.VideoMaterialList[0].VideoId != t.video || len(mat.TitleMaterialList) != 1 || mat.TitleMaterialList[0] == nil ||
			mat.TitleMaterialList[0].Title != t.j.Title {
			return nil, errors.New("invalid or unpaused promotion")
		}
		log["operation"] = *a.Operation
		data = object{"promotion_id": t.promotion}
	case 3:
		pid := strconv.FormatInt(t.promotion, 10)
		q := r.URL.Query()
		var filters []m.ReportCustomGetV30FiltersInner
		if err := json.Unmarshal([]byte(q.Get("filters")), &filters); err != nil {
			return nil, err
		}
		if q.Get("advertiser_id") != strconv.Itoa(advertiser) || q.Get("dimensions") != "[\"promotion_id\"]" ||
			len(filters) != 1 || filters[0].Field != "promotion_id" || len(filters[0].Values) != 1 || filters[0].Values[0] != pid {
			return nil, errors.New("report does not target this promotion")
		}
		// Artificial fixture values for dashboard and data-pipeline tests only.
		cost := t.j.BudgetFen * (35 + t.project%51) / 100
		views := cost * 2
		clicks := views * (10 + t.project%31) / 1000
		metrics := map[string]string{
			"stat_cost": fmt.Sprintf("%d.%02d", cost/100, cost%100),
			"show_cnt":  fmt.Sprint(views), "click_cnt": fmt.Sprint(clicks), "convert_cnt": fmt.Sprint(clicks / 14),
		}
		data = object{"rows": []object{{"dimensions": object{"promotion_id": pid}, "metrics": metrics}}}
	}
	t.calls = append(t.calls, log)
	body, err := json.Marshal(object{"code": 0, "message": "local fixture", "request_id": fmt.Sprintf("mock-%d", step), "data": data})
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: 200, Status: "200 OK", Request: r,
		Header: http.Header{"Content-Type": []string{"application/json"}}, Body: io.NopCloser(bytes.NewReader(body))}, nil
}
