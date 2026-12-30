package main

import (
	"errors"
	"net/http"
	"strings"
	"testing"
)

func TestSanitizedFailureAndNoRetry(t *testing.T) {
	c := job("create")
	for _, x := range []struct {
		s         step
		uncertain bool
	}{
		{step{path: createPath}, true},
		{step{path: createPath, status: 200, body: `{"message":"private-message"}`}, true},
		{step{path: createPath, status: 200, body: `{"code":0,broken private-message`}, true},
		{step{path: createPath, status: 200, body: strings.Repeat("x", (2<<20)+1)}, true},
		{step{path: createPath, status: 307, body: "private-message"}, true},
		{step{path: createPath, status: 503, body: "private-message"}, true},
		{step{path: createPath, status: 408, body: "private-message"}, true},
		{step{path: createPath, status: 403, body: "private-message"}, false},
		{step{path: createPath, status: 429, body: "private-message"}, false},
		{step{path: createPath, status: 200, body: `{"code":30001,"message":"https://invalid.test/private-message"}`}, false},
	} {
		fails(t, x.uncertain, c, projectStep(), x.s)
	}
	// A disconnected GET cannot have committed a write.
	fails(t, false, c, step{path: projectPath})
	fails(t, false, job("status"), changed(adStep("ENABLE"), "video_ABC", fakeToken))
	p := fails(t, false, c, step{path: projectPath, status: 200, body: `{"code":40102,"message":"private-message"}`})
	if p.Code != 40102 {
		t.Fatal(p)
	}
}

func TestRouteAllowlistAndClient(t *testing.T) {
	rt := officialTransport()
	if rt.Proxy != nil || !rt.DisableKeepAlives || rt.TLSNextProto == nil || len(rt.TLSNextProto) != 0 || rt.TLSClientConfig.InsecureSkipVerify {
		t.Fatal("transport allows proxies, replay or unsafe TLS")
	}
	cfg := newClient(rt).ApiClient.Cfg
	if cfg.LogEnable || cfg.Debug || cfg.UseLogMw || cfg.GetBasePath() != "https://api.oceanengine.com:443" ||
		cfg.HTTPClient.CheckRedirect(nil, nil) != http.ErrUseLastResponse {
		t.Fatal("unsafe sdk client")
	}
	guard := guard{transportFunc(func(req *http.Request) (*http.Response, error) {
		t.Errorf("unsafe route reached downstream: %s", req.URL)
		return nil, errors.New("rejected")
	})}
	for _, u := range []string{
		"http://" + host + updatePath, "https://api.oceanengine.com:444" + updatePath,
		"https://api.oceanengine.com.invalid:443" + updatePath, "https://user@" + host + updatePath,
		"https://" + host + "/open_api/v3.0/project/status/update/", "https://" + host + adPath,
		"https://" + host + createPath + "?unexpected=1",
	} {
		req, err := http.NewRequest("POST", u, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Access-Token", fakeToken)
		if _, err := guard.RoundTrip(req); err == nil {
			t.Fatal("allowed unsafe route")
		}
	}
}

func TestRejectUnsafeInput(t *testing.T) {
	for _, in := range []string{
		"", `{}`, `{"action":"project"} {}`, `{"unknown":"https://invalid.test"}`,
		`{"action":"project","Action":"enable"}`, `{"advertiserId":9007199254740993}`, `{"budgetFen":12.5}`,
		`{"action":"` + strings.Repeat("x", 33000) + `"}`,
	} {
		out, exit := execute(strings.NewReader(in), transportFunc(func(*http.Request) (*http.Response, error) {
			t.Fatal("invalid command sent to transport")
			return nil, nil
		}))
		if exit == 0 || out.(*failure).Uncertain {
			t.Fatal("invalid command accepted")
		}
	}
	for _, s := range []string{"-2", "0", "+1", "01", "9223372036854775808", " 1", "1.2", "1e2"} {
		c := job("status")
		c.PromotionID = s
		fails(t, false, c)
	}
	c := job("create")
	c.Token = "bad\r\nheader"
	fails(t, false, c)
	c = job("create")
	c.CoverID = "https://invalid.test/private-message"
	fails(t, false, c)
	fails(t, false, job("modifyProject"))
}

func TestEnableRequiresExplicitBudgetBeforeTransport(t *testing.T) {
	c := job("enable")
	c.BudgetFen = 0
	f := fails(t, false, c)
	if f.Code != 400 || f.Error != "请确认项目日预算。" {
		t.Fatalf("unexpected local validation error %+v", f)
	}
}
