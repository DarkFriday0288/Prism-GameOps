package main

import (
	"bytes"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"time"

	sdk "github.com/oceanengine/ad_open_sdk_go"
	"github.com/oceanengine/ad_open_sdk_go/config"
)

const host = "api.oceanengine.com:443"

func officialTransport() *http.Transport {
	// Fresh HTTP/1.1 connection for every call. No environment proxies, stale
	// keep-alive replay, HTTP/2 stream retries, or alternative destinations.
	return &http.Transport{
		Proxy:                  nil,
		DialContext:            (&net.Dialer{Timeout: 6 * time.Second}).DialContext,
		DisableKeepAlives:      true,
		TLSClientConfig:        &tls.Config{MinVersion: tls.VersionTLS12},
		TLSNextProto:           map[string]func(string, *tls.Conn) http.RoundTripper{},
		TLSHandshakeTimeout:    6 * time.Second,
		MaxResponseHeaderBytes: 64 << 10,
	}
}

func newClient(rt http.RoundTripper) *sdk.Client {
	cfg := config.NewConfiguration()
	cfg.Host, cfg.Scheme = host, "https"
	cfg.UseLogMw, cfg.LogEnable, cfg.Debug = false, false, false
	cfg.HTTPClient = &http.Client{
		Transport:     guard{rt},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return sdk.Init(cfg)
}

type guard struct{ next http.RoundTripper }

func allowed(req *http.Request) bool {
	u := req.URL
	if u.Scheme != "https" || u.Host != host || (req.Host != "" && req.Host != host) ||
		u.User != nil || u.Opaque != "" || u.Fragment != "" || u.RawPath != "" || req.Header.Get("Access-Token") == "" {
		return false
	}
	switch u.Path {
	case "/open_api/v3.0/project/list/", "/open_api/v3.0/promotion/list/", "/open_api/v3.0/report/custom/get/":
		return req.Method == http.MethodGet
	case "/open_api/2/file/video/ad/", "/open_api/v3.0/promotion/create/", "/open_api/v3.0/promotion/status/update/":
		return req.Method == http.MethodPost && u.RawQuery == ""
	}
	return false
}

func (g guard) RoundTrip(req *http.Request) (*http.Response, error) {
	if !allowed(req) {
		if req.Body != nil {
			req.Body.Close()
		}
		return nil, errors.New("blocked destination")
	}
	resp, err := g.next.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	// The SDK buffers the entire response. Bound the payload before its decoder.
	const limit = 2 << 20
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(body) > limit {
		return nil, errors.New("invalid response body")
	}
	copy := *resp
	copy.Body = io.NopCloser(bytes.NewReader(body))
	return &copy, nil
}

// Never propagate raw SDK errors, request metadata, rejected values or server
// messages. An interrupted POST may already have been committed at the platform.
func checked(res *http.Response, err error, code *int64, write bool, stage string) *failure {
	if res != nil && res.Body != nil {
		defer res.Body.Close()
	}
	if res == nil || err != nil || res.StatusCode != http.StatusOK || code == nil {
		var status int64 = 502
		if res != nil && res.StatusCode >= 300 && res.StatusCode <= 599 {
			status = int64(res.StatusCode)
			if status == 401 || status == 403 {
				return fail(status, "授权失效或无权访问此广告主，请检查授权。")
			}
			if status >= 400 && status < 500 && status != 408 {
				return fail(status, stage+"请求被拒绝，请检查权限与参数。")
			}
		}
		if write {
			return unknown(status, stage+"未获得有效回执。")
		}
		return fail(status, stage+"未获得有效响应，请检查网络和授权。")
	}
	if *code != 0 {
		return fail(*code, stage+"未通过平台校验，请核对授权、参数与项目要求。")
	}
	return nil
}
