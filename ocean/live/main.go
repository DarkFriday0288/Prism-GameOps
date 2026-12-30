// ocean-connect serves one request on stdin. Credentials never go on the
// command line, into environment variables, diagnostic messages or files.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	sdk "github.com/oceanengine/ad_open_sdk_go"
)

type command struct {
	Action       string `json:"action"`
	Token        string `json:"token"`
	AdvertiserID string `json:"advertiserId"`
	ProjectID    string `json:"projectId"`
	PromotionID  string `json:"promotionId"`
	VideoID      string `json:"videoId"`
	File         string `json:"file"`
	Digest       string `json:"digest"`
	Name         string `json:"name"`
	AppID        string `json:"appId"`
	AwemeID      string `json:"awemeId"`
	CoverID      string `json:"coverId"`
	BudgetFen    int64  `json:"budgetFen"`
}

type record map[string]any

type failure struct {
	OK        bool   `json:"ok"`
	Code      int64  `json:"code"`
	Error     string `json:"error"`
	Uncertain bool   `json:"uncertain"`
}

func fail(code int64, message string) *failure {
	return &failure{Code: code, Error: message}
}
func unknown(code int64, message string) *failure {
	return &failure{Code: code, Error: message + "请先在巨量引擎核查，勿重复提交。", Uncertain: true}
}

var (
	tokenPattern = regexp.MustCompile("^[!-~]+$")
	assetPattern = regexp.MustCompile("^[A-Za-z0-9_-][A-Za-z0-9_./+=-]{0,511}$")
	enumPattern  = regexp.MustCompile("^[A-Z][A-Z0-9_]{0,127}$")
)

func parseID(s string) int64 {
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n < 1 || strconv.FormatInt(n, 10) != s {
		return 0
	}
	return n
}
func validName(s, token string) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= 256 &&
		!strings.Contains(s, token) && !strings.Contains(s, "://") && strings.IndexFunc(s, unicode.IsControl) == -1
}

type request struct {
	command
	advertiser, project, promotion int64
	client                         *sdk.Client
}

func (r *request) validate() *failure {
	if r.advertiser == 0 || r.project == 0 || len(r.Token) > 4096 || !tokenPattern.MatchString(r.Token) {
		return fail(400, "请检查广告主、项目编号与授权信息。")
	}
	switch r.Action {
	case "project", "upload", "create":
	case "status", "report", "disable", "enable":
		if r.promotion == 0 {
			return fail(400, "广告编号无效。")
		}
	default:
		return fail(400, "不支持该操作。")
	}
	if r.Action == "upload" || r.Action == "create" || r.Action == "enable" {
		if r.BudgetFen <= 0 || r.BudgetFen > maxBudgetFen {
			return fail(400, "请确认项目日预算。")
		}
	}
	if r.Action == "create" || r.Action == "enable" {
		if !assetPattern.MatchString(r.VideoID) {
			return fail(400, "请确认本广告的视频编号。")
		}
	}
	if r.Action == "create" {
		if !validName(r.Name, r.Token) {
			return fail(400, "请检查广告名称。")
		}
		for _, id := range []string{r.AppID, r.AwemeID, r.CoverID} {
			if id != "" && !assetPattern.MatchString(id) {
				return fail(400, "请检查小游戏、抖音号及封面编号。")
			}
		}
	}
	return nil
}

func run(c command, rt http.RoundTripper) (record, *failure) {
	r := request{command: c, advertiser: parseID(c.AdvertiserID), project: parseID(c.ProjectID), promotion: parseID(c.PromotionID)}
	if problem := r.validate(); problem != nil {
		return nil, problem
	}
	limit := 18 * time.Second
	if r.Action == "upload" {
		limit = 44 * time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	var video []byte
	if r.Action == "upload" {
		var problem *failure
		video, problem = verifiedVideo(r.File, r.Digest)
		if problem != nil {
			return nil, problem
		}
	}
	r.client = newClient(rt)
	result := record{"ok": true, "advertiserId": r.AdvertiserID, "projectId": r.ProjectID}
	if r.Action == "project" || r.Action == "upload" || r.Action == "create" || r.Action == "enable" {
		project, problem := r.readProject(ctx)
		if problem != nil {
			return nil, problem
		}
		if r.Action == "project" {
			project.describe(result)
			return result, nil
		}
		if problem := project.check(r.BudgetFen, r.Action == "enable"); problem != nil {
			return nil, problem
		}
	}
	switch r.Action {
	case "upload":
		return r.upload(ctx, result, video)
	case "create":
		return r.create(ctx, result)
	default:
		result["promotionId"] = r.PromotionID
		ad, problem := r.readPromotion(ctx)
		if problem != nil {
			return nil, problem
		}
		switch r.Action {
		case "status":
			ad.describe(result)
			return result, nil
		case "report":
			return r.report(ctx, result, time.Now())
		case "enable", "disable":
			return r.update(ctx, result, ad)
		}
	}
	return nil, fail(400, "不支持该操作。")
}

// Reject unknown fields, duplicate keys (including case variants), trailing
// commands and overlong input before constructing a request.
func decode(in io.Reader) (command, bool) {
	const limit = 32 << 10
	var c command
	b, err := io.ReadAll(io.LimitReader(in, limit+1))
	if err != nil || len(b) > limit || !utf8.Valid(b) {
		return c, false
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if d.Decode(&c) != nil || d.Decode(new(any)) != io.EOF {
		return c, false
	}
	d = json.NewDecoder(bytes.NewReader(b))
	if tok, err := d.Token(); err != nil || tok != json.Delim('{') {
		return c, false
	}
	seen := make(map[string]bool)
	for d.More() {
		key, err := d.Token()
		name, ok := key.(string)
		name = strings.ToLower(name)
		if err != nil || !ok || seen[name] || d.Decode(new(json.RawMessage)) != nil {
			return c, false
		}
		seen[name] = true
	}
	return c, true
}

func execute(in io.Reader, rt http.RoundTripper) (out any, exit int) {
	defer func() {
		if recover() != nil {
			out, exit = unknown(500, "连接器中断，结果未确认。"), 1
		}
	}()
	c, ok := decode(in)
	if !ok {
		return fail(400, "请求格式无效。"), 1
	}
	result, problem := run(c, rt)
	if problem != nil {
		return problem, 1
	}
	// Never echo an authorization value even in an unexpected successful
	// response field, e.g. an upstream error incorrectly placed in video_id.
	for _, v := range result {
		if s, ok := v.(string); ok && strings.Contains(s, c.Token) {
			if c.Action == "upload" || c.Action == "create" || c.Action == "enable" || c.Action == "disable" {
				return unknown(502, "平台返回异常字段。"), 1
			}
			return fail(502, "平台返回异常字段。"), 1
		}
	}
	return result, 0
}

func main() {
	log.SetOutput(io.Discard)
	out, exit := execute(os.Stdin, officialTransport())
	if json.NewEncoder(os.Stdout).Encode(out) != nil {
		exit = 1
	}
	os.Exit(exit)
}
