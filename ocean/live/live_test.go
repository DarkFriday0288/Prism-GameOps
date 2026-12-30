package main

import (
	"bytes"
	"crypto/md5"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	adv         = "9223372036854775701"
	proj        = "9007199254740993"
	promo       = "9223372036854775807"
	fakeToken   = "fake-private-secret"
	projectPath = "/open_api/v3.0/project/list/"
	uploadPath  = "/open_api/2/file/video/ad/"
	createPath  = "/open_api/v3.0/promotion/create/"
	adPath      = "/open_api/v3.0/promotion/list/"
	updatePath  = "/open_api/v3.0/promotion/status/update/"
	reportPath  = "/open_api/v3.0/report/custom/get/"
)

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

type step struct {
	path, body string
	status     int
	inspect    func(*http.Request)
}

func reply(path, data string) step {
	return step{path: path, status: 200, body: `{"code":0,"data":` + data + `}`}
}

func projectStep() step {
	return reply(projectPath, `{"list":[{"advertiser_id":`+adv+`,"project_id":`+proj+`,"name":"小游戏日预算","opt_status":"ENABLE","status":"PROJECT_STATUS_ENABLE","landing_type":"MICRO_GAME","micro_promotion_type":"WECHAT_GAME","delivery_setting":{"budget_mode":"BUDGET_MODE_DAY","budget":123.45}}]}`)
}
func adStep(operation string) step {
	return reply(adPath, `{"list":[{"advertiser_id":`+adv+`,"project_id":`+proj+`,"promotion_id":`+promo+`,"opt_status":"`+operation+`","status":"AUDIT","promotion_materials":{"video_material_list":[{"video_id":"video_ABC"}]}}]}`)
}
func changed(s step, from, to string) step { s.body = strings.ReplaceAll(s.body, from, to); return s }

func job(action string) command {
	return command{Action: action, Token: fakeToken, AdvertiserID: adv, ProjectID: proj, PromotionID: promo, VideoID: "video_ABC", BudgetFen: 12345, Name: "小游戏测试"}
}

func invoke(t *testing.T, c command, steps ...step) (record, *failure) {
	t.Helper()
	b, err := json.Marshal(c)
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	rt := transportFunc(func(req *http.Request) (*http.Response, error) {
		if calls >= len(steps) {
			t.Fatalf("unexpected call %d %s", calls+1, req.URL.Path)
		}
		s := steps[calls]
		calls++
		if req.Body != nil {
			defer req.Body.Close()
		}
		if req.URL.Path != s.path || req.URL.Scheme != "https" || req.URL.Host != "api.oceanengine.com:443" ||
			req.Header.Get("Access-Token") != fakeToken || strings.Contains(req.URL.String(), fakeToken) {
			t.Fatalf("invalid route at call %d", calls)
		}
		if _, ok := req.Context().Deadline(); !ok {
			t.Fatal("missing deadline")
		}
		q := req.URL.Query()
		if req.Method == "GET" && q.Get("advertiser_id") != adv {
			t.Fatal("incorrect advertiser")
		}
		if s.path == projectPath && !strings.Contains(q.Get("filtering"), `"ids":[`+proj+`]`) {
			t.Fatal("incorrect project filter")
		}
		if s.path == adPath && (!strings.Contains(q.Get("filtering"), `"ids":[`+promo+`]`) ||
			!strings.Contains(q.Get("filtering"), `"project_id":`+proj)) {
			t.Fatal("incorrect promotion filter")
		}
		if s.inspect != nil {
			s.inspect(req)
		}
		if s.status == 0 {
			return nil, errors.New("https://invalid.test/" + fakeToken)
		}
		hdr := http.Header{"Content-Type": {"application/json"}}
		if s.status == 307 {
			hdr.Set("Location", "https://invalid.test/"+fakeToken)
		}
		return &http.Response{StatusCode: s.status, Header: hdr, Body: io.NopCloser(strings.NewReader(s.body)), Request: req}, nil
	})
	out, exit := execute(bytes.NewReader(b), rt)
	if calls != len(steps) {
		t.Fatalf("%s expected %d calls, got %d, output %+v", c.Action, len(steps), calls, out)
	}
	data, err := json.Marshal(out)
	if err != nil || bytes.Contains(data, []byte(fakeToken)) || bytes.Contains(data, []byte("https://")) ||
		bytes.Contains(data, []byte("private-message")) {
		t.Fatal("unsafe output")
	}
	if exit != 0 {
		f, ok := out.(*failure)
		if !ok || f.OK || f.Code == 0 || f.Error == "" {
			t.Fatalf("bad failure %+v", out)
		}
		return nil, f
	}
	v, ok := out.(record)
	if !ok || v["ok"] != true || v["advertiserId"] != adv || v["projectId"] != proj {
		t.Fatalf("bad success %+v", out)
	}
	return v, nil
}

func succeeds(t *testing.T, c command, steps ...step) record {
	t.Helper()
	out, f := invoke(t, c, steps...)
	if f != nil {
		t.Fatalf("%s failed %+v", c.Action, f)
	}
	return out
}

func fails(t *testing.T, uncertain bool, c command, steps ...step) *failure {
	t.Helper()
	out, f := invoke(t, c, steps...)
	if f == nil || f.Uncertain != uncertain {
		t.Fatalf("%s expected failure uncertain=%v, got %+v %+v", c.Action, uncertain, out, f)
	}
	return f
}

func TestProject(t *testing.T) {
	c := job("project")
	c.BudgetFen = 0
	p := succeeds(t, c, projectStep())
	if p["projectName"] != "小游戏日预算" || p["projectOperation"] != "ENABLE" || p["landingType"] != "MICRO_GAME" ||
		p["microType"] != "WECHAT_GAME" || p["budgetFen"] != int64(12345) {
		t.Fatal(p)
	}
	p = succeeds(t, c, changed(changed(projectStep(), "BUDGET_MODE_DAY", "BUDGET_MODE_INFINITE"), "MICRO_GAME", "APP"))
	if p["budgetFen"] != int64(0) || p["landingType"] != "APP" {
		t.Fatal(p)
	}
	for _, s := range []step{changed(projectStep(), adv, proj), changed(projectStep(), proj, adv), reply(projectPath, `{"list":[]}`)} {
		fails(t, false, c, s)
	}
}

func TestBlockWritesOnProjectMismatch(t *testing.T) {
	for _, action := range []string{"upload", "create", "enable"} {
		c := job(action)
		if action == "upload" {
			c, _ = sampleVideo(t)
		}
		for _, s := range []step{
			changed(projectStep(), adv, "1"), changed(projectStep(), proj, "1"),
			changed(projectStep(), "WECHAT_GAME", "WECHAT_APP"), changed(projectStep(), "MICRO_GAME", "APP"),
			changed(projectStep(), "123.45", "123.46"), changed(projectStep(), "123.45", "123.451"),
			changed(projectStep(), "BUDGET_MODE_DAY", "BUDGET_MODE_TOTAL"),
		} {
			fails(t, false, c, s)
		}
		c.BudgetFen = 0
		fails(t, false, c)
	}
	fails(t, false, job("enable"), changed(projectStep(), `"ENABLE"`, `"DISABLE"`))
}

func sampleVideo(t *testing.T) (command, []byte) {
	t.Helper()
	c := job("upload")
	c.File = filepath.Join(t.TempDir(), "movie.mp4")
	data := []byte("synthetic-test-data")
	if err := os.WriteFile(c.File, data, 0600); err != nil {
		t.Fatal(err)
	}
	c.Digest = fmt.Sprintf("%x", sha256.Sum256(data))
	return c, data
}

func TestUploadVerifiedBytes(t *testing.T) {
	c, data := sampleVideo(t)
	upload := reply(uploadPath, `{"video_id":"video_ABC","video_url":"https://invalid.test/private-message"}`)
	upload.inspect = func(req *http.Request) {
		if err := req.ParseMultipartForm(1024); err != nil {
			t.Fatal(err)
		}
		if req.FormValue("upload_type") != "UPLOAD_BY_FILE" || req.FormValue("advertiser_id") != adv ||
			req.FormValue("video_signature") != fmt.Sprintf("%x", md5.Sum(data)) || req.FormValue("is_aigc") != "true" {
			t.Fatal("upload parameters")
		}
		f, _, err := req.FormFile("video_file")
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		sent, err := io.ReadAll(f)
		if err != nil || !bytes.Equal(data, sent) {
			t.Fatal("wrong uploaded bytes")
		}
	}
	out := succeeds(t, c, projectStep(), upload)
	if out["videoId"] != "video_ABC" {
		t.Fatal(out)
	}
	fails(t, true, c, projectStep(), reply(uploadPath, `{}`))
	c.Digest = strings.Repeat("0", 64)
	fails(t, false, c)
	c.File = "relative.mp4"
	fails(t, false, c)
}

func TestCreateOnlyPaused(t *testing.T) {
	c := job("create")
	c.AppID, c.AwemeID, c.CoverID = "wxAB12", "123456", "tos/ABC"
	create := reply(createPath, `{"promotion_id":`+promo+`}`)
	create.inspect = func(req *http.Request) {
		b, err := io.ReadAll(req.Body)
		if err != nil {
			t.Fatal(err)
		}
		for _, part := range []string{`"operation":"DISABLE"`, `"advertiser_id":` + adv, `"project_id":` + proj, `"video_id":"video_ABC"`,
			`"video_cover_id":"tos/ABC"`, `"aweme_id":"123456"`, `"app_id":"wxAB12"`, `"title":"小游戏测试"`} {
			if !bytes.Contains(b, []byte(part)) {
				t.Errorf("missing %s in %s", part, b)
			}
		}
		if bytes.Contains(b, []byte("budget")) || bytes.Contains(b, []byte("ENABLE")) {
			t.Fatal("unsafe creation")
		}
	}
	out := succeeds(t, c, changed(projectStep(), "WECHAT_GAME", "BYTE_GAME"), create)
	if out["promotionId"] != promo || out["videoId"] != c.VideoID {
		t.Fatal(out)
	}
	fails(t, true, c, projectStep(), reply(createPath, `{"promotion_id":`+promo+`,"error_list":[{"error_message":"private-message"}]}`))
	fails(t, false, c, projectStep(), reply(createPath, `{"error_list":[{"error_message":"private-message"}]}`))
	fails(t, true, c, projectStep(), reply(createPath, `{}`))
}

func TestReadAndUpdate(t *testing.T) {
	for _, op := range []string{"ENABLE", "DISABLE", "DISABLE_BY_QUOTA", "FROZEN"} {
		out := succeeds(t, job("status"), adStep(op))
		if out["operation"] != op || out["status"] != "AUDIT" || out["promotionId"] != promo || out["videoId"] != "video_ABC" {
			t.Fatal(out)
		}
	}
	for _, action := range []string{"enable", "disable"} {
		c := job(action)
		target, before := "ENABLE", "DISABLE"
		var steps []step
		if action == "enable" {
			steps = append(steps, projectStep())
		} else {
			target, before = "DISABLE", "ENABLE"
			c.VideoID = "old-video"
			c.BudgetFen = 0
		}
		change := reply(updatePath, `{"promotion_ids":[`+promo+`]}`)
		change.inspect = func(req *http.Request) {
			b, err := io.ReadAll(req.Body)
			want := `{"advertiser_id":` + adv + `,"data":[{"opt_status":"` + target + `","promotion_id":` + promo + `}]}`
			if err != nil || strings.TrimSpace(string(b)) != want {
				t.Fatalf("wrong mutation %s", b)
			}
		}
		out := succeeds(t, c, append(steps, adStep(before), change, adStep(target))...)
		if out["operation"] != target || out["promotionId"] != promo {
			t.Fatal(out)
		}
		// Already in requested state: no redundant write.
		succeeds(t, c, append(steps, adStep(target))...)
		fails(t, true, c, append(steps, adStep(before), change, adStep(before))...)
		fails(t, true, c, append(steps, adStep(before), change, step{path: adPath})...)
		fails(t, true, c, append(steps, adStep(before), reply(updatePath, `{"promotion_ids":[1]}`))...)
		fails(t, true, c, append(steps, adStep(before), reply(updatePath, `{"promotion_ids":[`+promo+`],"errors":[{}]}`))...)
		fails(t, false, c, append(steps, adStep(before), reply(updatePath, `{"errors":[{"promotion_id":`+promo+`}]}`))...)
	}
}

func TestAdOwnershipAndMaterial(t *testing.T) {
	for _, s := range []step{
		changed(adStep("DISABLE"), adv, "1"), changed(adStep("DISABLE"), proj, "1"), changed(adStep("DISABLE"), promo, "1"),
	} {
		fails(t, false, job("disable"), s)
		fails(t, false, job("status"), s)
		fails(t, false, job("report"), s)
		fails(t, false, job("enable"), projectStep(), s)
	}
	for _, s := range []step{adStep("FROZEN"), changed(adStep("DISABLE"), "video_ABC", "different"),
		changed(adStep("DISABLE"), `[{"video_id":"video_ABC"}]`, `[{"video_id":"video_ABC"},{"video_id":"other"}]`)} {
		fails(t, false, job("enable"), projectStep(), s)
	}
}

func TestReport(t *testing.T) {
	c := job("report")
	row := reply(reportPath, `{"rows":[{"dimensions":{"promotion_id":"`+promo+`"},"metrics":{"stat_cost":"12.30","show_cnt":"9007199254740993","click_cnt":"0","convert_cnt":"0.00"}}]}`)
	row.inspect = func(req *http.Request) {
		q := req.URL.Query()
		today := time.Now().In(time.FixedZone("CST", 8*3600)).Format("2006-01-02")
		if q.Get("start_time") != today+" 00:00:00" || q.Get("end_time") != today+" 23:59:59" ||
			!strings.Contains(q.Get("filters"), `"values":["`+promo+`"]`) || q.Get("data_topic") != "BASIC_DATA" {
			t.Fatal("report date or scope")
		}
	}
	out := succeeds(t, c, adStep("ENABLE"), row)
	if out["hasData"] != true || out["spendFen"] != int64(1230) || out["impressions"] != int64(9007199254740993) ||
		out["clicks"] != int64(0) || out["conversions"] != int64(0) || out["promotionId"] != promo {
		t.Fatal(out)
	}
	out = succeeds(t, c, adStep("ENABLE"), reply(reportPath, `{"rows":[]}`))
	if out["hasData"] != false {
		t.Fatal(out)
	}
	for _, s := range []step{changed(row, promo, "1"), changed(row, "12.30", "1.229"), changed(row, "12.30", "-4"),
		changed(row, "12.30", "9223372036854775808"), reply(reportPath, `{}`)} {
		fails(t, false, c, adStep("ENABLE"), s)
	}
}
