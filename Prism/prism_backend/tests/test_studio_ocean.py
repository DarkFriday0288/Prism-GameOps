"""Only synthetic videos, IDs and a fake SDK. No live accounts or external traffic."""
import hashlib
from pathlib import Path
import sys
from unittest.mock import Mock

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi_app.api.v1.gameops import router
from fastapi_app.services import studio_ocean as ads

SECRET = "fixture-only-pass"
AD = "7023456789123456789"
SCOPE = dict(advertiserId="7012345678901234567", projectId="7023456789012345678")
BASE = dict(SCOPE, id="aa123456-1234-1234-1234-123456789abc", name="海岛测试片")
VIDEO = b"\x00\x00\x00\x18ftypisom000000000000"


class SDK:
    def __init__(self):
        self.calls = []
        self.op = "DISABLE"
        self.project = dict(projectName="演示", projectOperation="ENABLE", landingType="MICRO_GAME",
                            microType="BYTE_GAME", budgetFen=12345)
        self.video = "asset-id-1"
        self.failed = None
        self.receipt = {}
        self.report = dict(hasData=True, spendFen=0, impressions=5, clicks=2, conversions=0)

    def __call__(self, action, args):
        assert args["token"] == SECRET
        self.calls.append(action)
        answer = {**SCOPE, "ok": True}
        if self.failed == action:
            raise ads.RemoteFailure("回执超时")
        if action == "project":
            return dict(answer, **self.project)
        if action == "upload":
            assert Path(args["file"]).read_bytes() == VIDEO
            assert args["digest"] == hashlib.sha256(VIDEO).hexdigest()
            return dict(answer, videoId=self.video)
        if action == "create":
            assert args["videoId"] == self.video and args["budgetFen"] == 12345
            return dict(answer, promotionId=AD)
        assert args["promotionId"] == AD
        if action in ("disable", "enable"):
            self.op = action.upper()
        if action == "report":
            return dict(answer, promotionId=AD, **self.report)
        return {**answer, "promotionId": AD, "operation": self.op,
                "videoId": self.video, "status": "TEST", **self.receipt}


@pytest.fixture
def sdk(tmp_path, monkeypatch):
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "1")
    monkeypatch.setenv("PRISM_GAMEOPS_ENABLED", "1")
    video = tmp_path / "video.mp4"
    video.write_bytes(VIDEO)
    media = video, "测试", hashlib.sha256(VIDEO).hexdigest(), len(VIDEO)
    monkeypatch.setattr(ads.gameops, "_completed", lambda _: media)
    monkeypatch.setattr(ads, "_db_file", lambda: tmp_path / "test.sqlite")
    monkeypatch.setattr(ads, "_tickets", {})
    real = SDK()
    monkeypatch.setattr(ads, "_invoke", real)
    return real


def call(action, **fields):
    return ads.execute(ads.Order(action=action, **{**BASE, **fields}), SECRET)


def confirm(info, **extra):
    action = info["allowed"]
    phrase = {"create": "确认创建暂停广告", "enable": "确认启用" + AD, "disable": "确认暂停" + AD}
    return call(action, **{"ticket": info["ticket"], "budgetFen": info["budgetFen"],
                           "confirmation": phrase.get(action, ""), **extra})


def test_scope_preview_create_report_enable_pause(sdk, tmp_path):
    info = call("inspect")
    assert sdk.calls == ["project"] and info["allowed"] == "create"
    result = confirm(info)
    assert result["promotionId"] == AD and result["operation"] == "DISABLE"
    assert sdk.calls == ["project", "project", "upload", "create", "status"]
    assert call("report")["spendFen"] == 0
    assert confirm(call("inspect"))["operation"] == "ENABLE"
    sdk.video = "changed"
    sdk.project["budgetFen"] = 0
    assert confirm(call("inspect"))["operation"] == "DISABLE"
    assert call("inspect")["allowed"] == "none"
    assert SECRET.encode() not in (tmp_path / "test.sqlite").read_bytes()


@pytest.mark.parametrize("change", [{"name": "已变化"}, {"adv": True}, {"budgetFen": 2}, {"confirmation": ""}])
def test_changed_confirmation_blocks_creation(sdk, change):
    info = call("inspect")
    if "adv" in change:
        change = {"advertiserId": "999"}
    with pytest.raises(HTTPException):
        confirm(info, **change)
    with pytest.raises(HTTPException):
        confirm(info)
    assert sdk.calls == ["project"]


def test_expiration_token_and_workspace_binding(sdk, monkeypatch, tmp_path):
    info = call("inspect")
    key = info["ticket"]
    ads._tickets[key] = (0, *ads._tickets[key][1:])
    with pytest.raises(HTTPException):
        confirm(info)
    info = call("inspect")
    order = ads.Order(action="create", ticket=info["ticket"], budgetFen=12345,
                      confirmation="确认创建暂停广告", **BASE)
    with pytest.raises(HTTPException):
        ads.execute(order, "other-synthetic-token")
    info = call("inspect")
    monkeypatch.setattr(ads, "_db_file", lambda: tmp_path / "other.sqlite")
    with pytest.raises(HTTPException):
        confirm(info)
    assert "upload" not in sdk.calls


def test_lost_response_recovery_never_duplicates(sdk):
    sdk.failed = "create"
    with pytest.raises(HTTPException):
        confirm(call("inspect"))
    sdk.failed = None
    info = call("inspect")
    assert info["allowed"] == "recover"
    sdk.video = "other"
    with pytest.raises(HTTPException):
        confirm(info, recoveryId=AD)
    sdk.video = "asset-id-1"
    assert confirm(call("inspect"), recoveryId=AD)["promotionId"] == AD
    assert sdk.calls.count("create") == sdk.calls.count("upload") == 1


def test_metadata_rechecked_before_mutations(sdk, tmp_path):
    info = call("inspect")
    (tmp_path / "video.mp4").write_bytes(b"tampered")
    with pytest.raises(HTTPException):
        confirm(info)
    assert "upload" not in sdk.calls
    (tmp_path / "video.mp4").write_bytes(VIDEO)
    confirm(call("inspect"))
    info = call("inspect")
    sdk.project["budgetFen"] += 10
    with pytest.raises(HTTPException):
        confirm(info)
    assert "enable" not in sdk.calls
    sdk.project["projectOperation"] = "DISABLE"
    assert call("inspect")["allowed"] == "none"


@pytest.mark.parametrize("status", ["PROJECT_STATUS_DONE", "PROJECT_STATUS_DELETE"])
def test_ended_project_never_uploads(sdk, status):
    info = call("inspect")
    sdk.project["status"] = status
    with pytest.raises(HTTPException, match="已结束"):
        confirm(info)
    with pytest.raises(HTTPException, match="已结束"):
        call("inspect")
    assert "upload" not in sdk.calls


def test_project_status_rechecked_before_start_but_pause_still_available(sdk):
    confirm(call("inspect"))
    sdk.project["status"] = "PROJECT_STATUS_AUDIT"
    assert call("inspect")["allowed"] == "none"
    sdk.project["status"] = "PROJECT_STATUS_ENABLE"
    info = call("inspect")
    sdk.project["status"] = "PROJECT_STATUS_AUDIT"
    with pytest.raises(HTTPException, match="已变化"):
        confirm(info)
    assert "enable" not in sdk.calls
    sdk.op = "ENABLE"
    sdk.project["status"] = "PROJECT_STATUS_DONE"
    assert confirm(call("inspect"))["operation"] == "DISABLE"


def test_different_account_never_receives_change(sdk):
    confirm(call("inspect"))
    info = call("inspect")
    sdk.receipt = {"advertiserId": "999"}
    with pytest.raises(HTTPException):
        confirm(info)
    assert "enable" not in sdk.calls


def test_unknown_report_is_not_zero(sdk):
    confirm(call("inspect"))
    sdk.report = {"hasData": False}
    assert "spendFen" not in call("report")
    sdk.report = {"hasData": True}
    with pytest.raises(HTTPException):
        call("report")


def receipts(**fields):
    return ads.execute(ads.ReceiptQuery(action="receipts", **{**SCOPE, **fields}), SECRET)


def test_receipts_page_past_queue_and_filter_current_workspace_project(sdk, tmp_path, monkeypatch):
    confirm(call("inspect"))
    with ads._store() as db:
        stored, = db.execute("SELECT changed FROM receipts").fetchone()
        rows = []
        for i in range(1, 101):
            job_id = f"00000000-0000-0000-0000-{i:012d}"
            rows.append((f"{job_id}/{SCOPE['advertiserId']}/{SCOPE['projectId']}", "e"*64,
                         "created", "uploaded-video", str(i), stored+i))
        for suffix in (f"/42/{SCOPE['projectId']}", f"/{SCOPE['advertiserId']}/42"):
            rows.append((BASE["id"]+suffix, "e"*64, "created", "uploaded-video", "999", stored+101))
        db.executemany("INSERT INTO receipts VALUES (?,?,?,?,?,?)", rows)
    sdk.calls.clear()
    first = receipts()
    assert first["hasMore"] and len(first["rows"]) == ads.PAGE_SIZE
    assert first["rows"][0]["promotionId"] == "100"
    last = receipts(page=6)
    assert not last["hasMore"] and last["page"] == 6
    assert last["rows"] == [dict(id=BASE["id"], promotionId=AD, stage="created", changed=stored)]
    assert sdk.calls == ["project", "project"]
    assert SECRET not in str(first) and sdk.video not in str(last)
    monkeypatch.setattr(ads, "_db_file", lambda: tmp_path / "another.sqlite")
    assert receipts()["rows"] == []
    with pytest.raises(HTTPException, match="回执不存在"):
        call("inspect", useReceipt=True)


def test_receipts_require_local_origin_token_and_matching_platform_scope(sdk, monkeypatch):
    confirm(call("inspect"))
    sdk.calls.clear()
    app = FastAPI()
    app.include_router(router)
    headers = {"Origin": "http://127.0.0.1:17733", "X-Prism-Action": "ocean-console",
               "X-Prism-Ocean-Token": SECRET}
    with TestClient(app, base_url="http://127.0.0.1:17733", client=("127.0.0.1", 45100)) as client:
        def post(**fields):
            return client.post("/gameops/ocean", headers=fields.pop("headers", headers),
                               json={"action": "receipts", **SCOPE, **fields})
        for request in ({"headers": {**headers, "Origin": "https://test.invalid"}},
                        {"headers": {**headers, "X-Prism-Action": ""}},
                        {"headers": {**headers, "X-Prism-Ocean-Token": ""}},
                        {"page": 0}, {"page": "1"}, {"token": SECRET}):
            result = post(**request)
            assert result.status_code in (400, 403) and AD not in result.text and SECRET not in result.text
        assert not sdk.calls
        sdk.failed = "project"
        assert post().status_code == 502
        sdk.failed = None
        result = post(projectId="987")
        assert result.status_code == 502 and AD not in result.text
        result = post()
        assert result.is_success and result.headers["cache-control"] == "no-store"
        assert result.json()["rows"][0]["promotionId"] == AD and SECRET not in result.text
        monkeypatch.setenv("PRISM_LOCAL_STUDIO", "0")
        assert post().status_code == 404
        assert sdk.calls == ["project"] * 3


@pytest.mark.parametrize("loss", ["metadata", "video", "digest", "bytes"])
def test_missing_or_changed_local_media_allows_pause_report_but_never_enable(sdk, tmp_path, monkeypatch, loss):
    confirm(call("inspect"))
    info = call("inspect", useReceipt=True)
    assert info["allowed"] == "enable" and info["mediaMatches"]
    if loss == "metadata":
        monkeypatch.setattr(ads.gameops, "_completed", Mock(side_effect=HTTPException(409, "无本地成片")))
    elif loss == "video":
        monkeypatch.setattr(ads.gameops, "_completed", lambda _: (
            tmp_path / "missing.mp4", "测试", hashlib.sha256(VIDEO).hexdigest(), len(VIDEO)))
    elif loss == "digest":
        monkeypatch.setattr(ads.gameops, "_completed", lambda _: (
            tmp_path / "video.mp4", "测试", "0"*64, len(VIDEO)))
    else:
        (tmp_path / "video.mp4").write_bytes(VIDEO[:-1] + b"1")
    with pytest.raises(HTTPException, match="不能启用"):
        confirm(info, useReceipt=True)
    assert "enable" not in sdk.calls
    assert call("inspect", useReceipt=True)["allowed"] == "none"
    assert call("inspect")["allowed"] == "none"
    sdk.op = "ENABLE"
    info = call("inspect", useReceipt=True)
    assert info["mediaMatches"] is False and info["allowed"] == "disable"
    with pytest.raises(HTTPException):
        confirm(info, useReceipt=True, confirmation="")
    assert "disable" not in sdk.calls
    assert confirm(call("inspect", useReceipt=True), useReceipt=True)["operation"] == "DISABLE"
    assert call("report", useReceipt=True)["impressions"] == 5
    assert sdk.calls.count("disable") == sdk.calls.count("create") == 1
    assert sdk.calls.count("enable") == 0


def test_pending_receipt_can_be_recovered_without_source_but_never_recreated(sdk, monkeypatch):
    sdk.failed = "create"
    with pytest.raises(HTTPException):
        confirm(call("inspect"))
    sdk.failed = None
    monkeypatch.setattr(ads.gameops, "_completed", Mock(side_effect=HTTPException(409, "无本地成片")))
    assert receipts()["rows"][0]["stage"] == "creating"
    with pytest.raises(HTTPException):
        call("create", useReceipt=True)
    sdk.video = "wrong"
    with pytest.raises(HTTPException):
        confirm(call("inspect", useReceipt=True), useReceipt=True, recoveryId=AD)
    assert receipts()["rows"][0]["stage"] == "creating"
    sdk.video = "asset-id-1"
    info = call("inspect", useReceipt=True)
    assert info["allowed"] == "recover"
    assert confirm(info, useReceipt=True, recoveryId=AD)["promotionId"] == AD
    assert receipts()["rows"][0]["stage"] == "created"
    assert call("inspect", useReceipt=True)["allowed"] == "none"
    assert sdk.calls.count("create") == sdk.calls.count("upload") == 1


def test_route_refuses_cross_origin_and_never_echoes_token(sdk):
    app = FastAPI()
    app.include_router(router)
    headers = {"Origin": "http://127.0.0.1:17733", "X-Prism-Action": "ocean-console",
               "X-Prism-Ocean-Token": SECRET}
    with TestClient(app, base_url="http://127.0.0.1:17733", client=("127.0.0.1", 45100)) as client:
        body = dict(BASE, action="inspect")
        for h, form in [({}, body), ({**headers,"Origin":"https://test.invalid"}, body),
                        (headers, dict(body, token=SECRET)), (headers, dict(body, action="unknown"))]:
            res = client.post("/gameops/ocean", headers=h, json=form)
            assert res.status_code in (400,403) and SECRET not in res.text
        assert not sdk.calls
        res = client.post("/gameops/ocean", headers=headers, json=body)
        assert res.is_success and res.headers["cache-control"] == "no-store" and SECRET not in res.text


def test_sdk_bad_error_is_scrubbed(monkeypatch, tmp_path):
    binary = tmp_path / "fake.exe"
    binary.touch()
    monkeypatch.setattr(ads, "PROGRAM", binary)
    bad = Mock(returncode=1, stdout=b'{"ok":false,"error":"fixture-only-pass","code":400}')
    mock = Mock(return_value=bad)
    monkeypatch.setattr(ads.subprocess, "run", mock)
    with pytest.raises(ads.RemoteFailure) as err:
        ads._invoke("project", {"token": SECRET})
    assert SECRET not in err.value.detail and "400" in err.value.detail
    assert SECRET not in str(mock.call_args.args)
    assert SECRET not in str(mock.call_args.kwargs["env"])
