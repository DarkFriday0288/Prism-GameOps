package main

import (
	"context"
	"crypto/md5" // The SDK upload endpoint requires video_signature.
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	m "github.com/oceanengine/ad_open_sdk_go/models"
)

func verifiedVideo(path, digest string) ([]byte, *failure) {
	const limit = 256 << 20
	invalid := fail(400, "请提供已确认的本地 MP4 成片与校验值。")
	if !filepath.IsAbs(path) || len(filepath.VolumeName(path)) > 2 || !strings.EqualFold(filepath.Ext(path), ".mp4") ||
		len(digest) != sha256.Size*2 {
		return nil, invalid
	}
	if _, err := hex.DecodeString(digest); err != nil {
		return nil, invalid
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > limit {
		return nil, fail(400, "成片不可读、为空或超过 256 MiB。")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, invalid
	}
	defer f.Close()
	// Upload exactly the bytes that passed the digest check, never reopen the path.
	b := make([]byte, info.Size())
	if _, err := io.ReadFull(f, b); err != nil {
		return nil, invalid
	}
	var extra [1]byte
	n, err := f.Read(extra[:])
	sum := sha256.Sum256(b)
	if n != 0 || err != io.EOF || !strings.EqualFold(digest, hex.EncodeToString(sum[:])) {
		return nil, fail(409, "成片内容已变化，请重新确认。")
	}
	return b, nil
}

func (r *request) upload(ctx context.Context, out record, data []byte) (record, *failure) {
	name := "gameops-" + strings.ToLower(r.Digest[:16]) + ".mp4"
	signature := md5.Sum(data)
	res, resp, err := r.client.FileVideoAdV2Api().Post(ctx).AccessToken(r.Token).
		AdvertiserId(r.advertiser).Filename(name).IsAigc(true).UploadType("UPLOAD_BY_FILE").
		VideoFile(&m.FormFileInfo{FileName: name, FileBytes: data}).
		VideoSignature(hex.EncodeToString(signature[:])).Execute()
	if res == nil {
		res = new(m.FileVideoAdV2Response)
	}
	if problem := checked(resp, err, res.Code, true, "上传成片"); problem != nil {
		return nil, problem
	}
	if res.Data == nil || !assetPattern.MatchString(value(res.Data.VideoId)) {
		return nil, unknown(502, "平台未返回有效的视频编号。")
	}
	out["videoId"] = *res.Data.VideoId
	return out, nil
}

func (r *request) create(ctx context.Context, out record) (record, *failure) {
	video := &m.PromotionCreateV30RequestPromotionMaterialsVideoMaterialListInner{
		ImageMode: "CREATIVE_IMAGE_MODE_VIDEO_VERTICAL", VideoId: &r.VideoID,
	}
	if r.CoverID != "" {
		video.VideoCoverId = &r.CoverID
	}
	materials := &m.PromotionCreateV30RequestPromotionMaterials{
		VideoMaterialList: []*m.PromotionCreateV30RequestPromotionMaterialsVideoMaterialListInner{video},
		TitleMaterialList: []*m.PromotionCreateV30RequestPromotionMaterialsTitleMaterialListInner{{Title: r.Name}},
	}
	if r.AppID != "" {
		materials.MiniProgramInfo = &m.PromotionCreateV30RequestPromotionMaterialsMiniProgramInfo{AppId: &r.AppID}
	}
	body := m.PromotionCreateV30Request{
		AdvertiserId: r.advertiser, ProjectId: r.project, Name: r.Name,
		Operation: m.DISABLE_PromotionCreateV30Operation.Ptr(), PromotionMaterials: materials,
	}
	if r.AwemeID != "" {
		body.NativeSetting = &m.PromotionCreateV30RequestNativeSetting{
			AwemeId: &r.AwemeID, AwemeSettingType: m.SINGLE_PromotionCreateV30NativeSettingAwemeSettingType.Ptr(),
		}
	}
	res, resp, err := r.client.PromotionCreateV30Api().Post(ctx).AccessToken(r.Token).PromotionCreateV30Request(body).Execute()
	if res == nil {
		res = new(m.PromotionCreateV30Response)
	}
	d := res.Data
	hasID := d != nil && d.PromotionId != nil && *d.PromotionId > 0
	if problem := checked(resp, err, res.Code, true, "创建广告"); problem != nil {
		if hasID {
			return nil, unknown(problem.Code, "广告创建回执不一致。")
		}
		return nil, problem
	}
	if d != nil && (len(d.ErrorList) > 0 || (!hasID && len(d.ErrorKeywordsList) > 0)) {
		if hasID {
			return nil, unknown(409, "广告可能仅部分创建成功。")
		}
		return nil, fail(409, "广告或素材未通过平台校验，请核对项目的创意要求。")
	}
	if !hasID {
		return nil, unknown(502, "未收到有效的广告编号。")
	}
	// The caller persists this ID before checking DISABLE via action=status.
	out["promotionId"], out["videoId"] = strconv.FormatInt(*d.PromotionId, 10), r.VideoID
	return out, nil
}

func (r *request) update(ctx context.Context, out record, ad promotionInfo) (record, *failure) {
	operation := "DISABLE"
	if r.Action == "enable" {
		operation = "ENABLE"
		if ad.video != r.VideoID {
			return nil, fail(409, "广告未能匹配唯一的已确认视频，已阻止启用。")
		}
		if (ad.operation != "DISABLE" && ad.operation != "ENABLE") || ad.status == "DELETED" {
			return nil, fail(409, "当前广告状态不支持启用。")
		}
	}
	if ad.operation == operation {
		ad.describe(out)
		return out, nil
	}
	body := m.PromotionStatusUpdateV30Request{
		AdvertiserId: r.advertiser,
		Data: []*m.PromotionStatusUpdateV30RequestDataInner{{
			PromotionId: r.promotion, OptStatus: m.PromotionStatusUpdateV30DataOptStatus(operation),
		}},
	}
	res, resp, err := r.client.PromotionStatusUpdateV30Api().Post(ctx).AccessToken(r.Token).
		PromotionStatusUpdateV30Request(body).Execute()
	if res == nil {
		res = new(m.PromotionStatusUpdateV30Response)
	}
	d := res.Data
	if problem := checked(resp, err, res.Code, true, "修改广告开关"); problem != nil {
		if d != nil && len(d.PromotionIds) > 0 {
			return nil, unknown(problem.Code, "广告开关回执不一致。")
		}
		return nil, problem
	}
	if d != nil && len(d.PromotionIds) == 0 && len(d.Errors) == 1 && d.Errors[0] != nil &&
		d.Errors[0].PromotionId != nil && *d.Errors[0].PromotionId == r.promotion {
		return nil, fail(409, "平台拒绝修改此广告的开关，请检查广告状态与权限。")
	}
	if d == nil || len(d.Errors) != 0 || len(d.PromotionIds) != 1 || d.PromotionIds[0] != r.promotion {
		return nil, unknown(502, "广告开关回执不完整。")
	}
	current, problem := r.readPromotion(ctx)
	if problem != nil || current.operation != operation || (operation == "ENABLE" && current.video != r.VideoID) {
		return nil, unknown(502, "已提交广告开关，但回读未能确认结果。")
	}
	current.describe(out)
	return out, nil
}
