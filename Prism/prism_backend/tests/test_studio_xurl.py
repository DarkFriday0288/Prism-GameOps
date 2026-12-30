"""Offline X client contracts. No CLI, credentials, subprocesses or network."""
import asyncio
from unittest.mock import AsyncMock, Mock

import pytest

from platforms.twitter import xurl_client as xurl


@pytest.fixture
def run(monkeypatch):
    mock = AsyncMock()
    monkeypatch.setattr(xurl, "_run", mock)
    return mock


@pytest.mark.parametrize("key", ["username", "handle", "user_name"])
@pytest.mark.parametrize("wrapped", [False, True])
def test_identity_requires_a_named_handle(run, key, wrapped):
    identity = {"id": "12345", "name": "Sample display name", key: "@demo_user"}
    run.return_value = {"data": identity} if wrapped else identity
    assert asyncio.run(xurl.whoami(app="demo", username="demo_user")) == "demo_user"
    assert run.await_args.args[0] == ["whoami"]
    assert run.await_args.kwargs["account_ref"] == "demo@demo_user"


@pytest.mark.parametrize("response", [
    {"id": "12345"},
    {"data": {"id": "12345", "name": "Display name"}},
    {"error": "not_authorized", "message": "Login failed"},
    {"errors": [{"id": "403", "username": "wrong_user"}]},
    {"_raw": "Error: unauthorized", "text": "Error: unauthorized"},
    {"text": "wrong_user"},
    {"data": {"username": "", "id": "12345"}},
])
def test_identity_does_not_treat_unrelated_output_as_a_handle(run, response):
    run.return_value = response
    try:
        identity = asyncio.run(xurl.whoami())
    except xurl.XurlError:
        return
    assert not identity


@pytest.mark.parametrize("response", [
    {"data": {"id": "123456", "text": "demo"}},
    {"id": 123456},
    {"tweet_id": "123456"},
])
def test_post_accepts_only_the_supported_receipt_shapes(run, response):
    async def reply(args, **kwargs):
        if args[0] == "post":
            return response
        assert args == ["whoami"]
        return {"data": {"username": "demo_user"}}

    run.side_effect = reply
    result = asyncio.run(xurl.post("demo", account_ref="demo@demo_user"))
    assert result["id"] == "123456"
    assert result["url"] == "https://x.com/demo_user/status/123456"


@pytest.mark.parametrize("response", [
    {},
    {"text": "123456"},
    {"data": {"text": "123456", "author_id": "123456"}},
    {"data": {"user": {"id": "123456"}}},
    {"errors": [{"id": "403"}]},
    {"_raw": "123456"},
    {"id": ""},
    {"tweet_id": "not-a-number"},
    {"data": {"id": "123abc"}},
    {"data": {"id": True}},
    {"id": 1.25},
    {"id": -1},
])
def test_post_rejects_missing_or_invalid_receipt(run, response):
    run.return_value = response
    with pytest.raises(xurl.XurlError):
        asyncio.run(xurl.post("demo"))
    assert sum(call.args[0][0] == "post" for call in run.await_args_list) == 1


def test_successful_post_survives_failed_identity_lookup_without_resubmission(run):
    async def reply(args, **kwargs):
        if args[0] == "post":
            return {"data": {"id": "123456", "text": "demo"}}
        assert args == ["whoami"]
        raise xurl.XurlError("identity unavailable")

    run.side_effect = reply
    receipt = asyncio.run(xurl.post("demo"))
    assert receipt["id"] == "123456"
    assert receipt["text"] == "demo"
    assert sum(call.args[0][0] == "post" for call in run.await_args_list) == 1


def test_leading_hyphens_are_literal_text_after_the_option_terminator(run):
    text = "--help 原文\n第二行  "
    run.return_value = {"data": {"id": "123456", "username": "demo_user"}}
    asyncio.run(xurl.post(text, media_ids=["456", "789"], account_ref="demo@demo_user"))
    posts = [call for call in run.await_args_list if call.args[0][0] == "post"]
    assert len(posts) == 1
    assert posts[0].args[0] == ["post", "--media-id", "456", "--media-id", "789", "--", text]
    assert posts[0].kwargs["account_ref"] == "demo@demo_user"


def test_wrong_account_rejected(run):
    run.return_value = {"data": {"username": "someone_else"}}
    with pytest.raises(xurl.XurlError):
        asyncio.run(xurl.whoami(app="gameops@demo"))


def test_cli_failure_does_not_expose_cli_diagnostics(monkeypatch, tmp_path):
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "1")
    monkeypatch.setenv("X_BEARER_TOKEN", "never-forward-marker")
    monkeypatch.setattr(xurl, "_ROOT", tmp_path)
    monkeypatch.setattr(xurl, "_xurl_bin", lambda: "fake.exe")
    fake = Mock(return_value=Mock(returncode=1, stdout="", stderr="private-marker"))
    monkeypatch.setattr(xurl.subprocess, "run", fake)
    with pytest.raises(xurl.XurlError) as error:
        asyncio.run(xurl._run(["whoami"], "sample@demo"))
    assert "private-marker" not in str(error.value)
    assert fake.call_args.args[0] == ["fake.exe", "--app", "sample", "-u", "demo", "whoami"]
    env = fake.call_args.kwargs["env"]
    assert "X_BEARER_TOKEN" not in env and env["HOME"] == env["USERPROFILE"]
    assert env["HOME"] == str(tmp_path / "data" / "prism" / "x-auth")


def test_missing_app_prevents_browser_start(monkeypatch, tmp_path):
    monkeypatch.setenv("PRISM_LOCAL_STUDIO", "1")
    monkeypatch.setattr(xurl, "_ROOT", tmp_path)
    monkeypatch.setattr(xurl, "_xurl_bin", lambda: "fake.exe")
    fake = Mock(return_value=Mock(returncode=0, stdout="  sample (client_id: dummy…) redirect_uri: localhost"))
    launch = Mock()
    monkeypatch.setattr(xurl.subprocess, "run", fake)
    monkeypatch.setattr(xurl.subprocess, "Popen", launch)
    with pytest.raises(xurl.XurlError, match="prism-xurl.cmd"):
        xurl.start_oauth_browser("unregistered")
    launch.assert_not_called()
    xurl.start_oauth_browser("sample")
    assert launch.call_args.args[0] == ["fake.exe", "--app", "sample", "auth", "oauth2"]


def test_binding_checks_previous_handle_and_stores_explicit_account(monkeypatch):
    from fastapi import HTTPException
    from fastapi_app.api.v1.accounts.router import bind_twitter_account, cookie_manager

    monkeypatch.setattr(xurl, "xurl_available", lambda: True)
    monkeypatch.setattr(xurl, "auth_status", AsyncMock(return_value={}))
    monkeypatch.setattr(xurl, "whoami", AsyncMock(return_value="demo"))
    add = Mock()
    monkeypatch.setattr(cookie_manager, "add_account", add)
    with pytest.raises(HTTPException) as error:
        asyncio.run(bind_twitter_account({"app": "sample", "handle": "different"}))
    assert error.value.status_code == 400
    add.assert_not_called()
    asyncio.run(bind_twitter_account({"app": "sample", "handle": "demo"}))
    assert add.call_args.args[1]["cookie_file"] == "sample@demo"


def test_pick_uses_only_named_media_fields():
    keys = ["media_id_string", "media_id", "id", "media_key"]
    assert xurl._pick({"data": {"media_id_string": "98765"}}, keys) == "98765"
    for response in (
        {"progress": 100, "status": "succeeded"},
        {"data": [{"message": "98765", "size": 1234}]},
        {"media_id": {"message": "98765"}},
        {"media_id": "", "_raw": "98765"},
    ):
        assert not xurl._pick(response, keys)
