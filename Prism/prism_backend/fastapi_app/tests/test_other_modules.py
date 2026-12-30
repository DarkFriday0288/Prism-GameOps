"""
Test other module endpoints
"""
from fastapi_app.models.campaign_new import Campaign
from fastapi_app.services import campaign_service


def test_recovery_health(client):
    """Test recovery module health"""
    response = client.get("/api/v1/recovery/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["module"] == "recovery"


def test_scripts_list(client):
    """Test listing available scripts"""
    response = client.get("/api/v1/scripts/list")
    assert response.status_code == 200
    data = response.json()
    assert "status" in data
    assert data["status"] == "success"
    assert "scripts" in data
    assert isinstance(data["scripts"], list)


def test_campaigns_list(client, monkeypatch, tmp_path):
    """Check the campaigns page's list response without loading saved plans."""
    monkeypatch.setattr(campaign_service, "CAMPAIGNS_FILE", tmp_path / "campaigns.json")
    monkeypatch.setattr(campaign_service, "get_matrix_scheduler", lambda: None)
    monkeypatch.setattr(campaign_service, "_campaign_service", None)
    service = campaign_service.get_campaign_service()
    service.campaigns["example"] = Campaign(
        id="example", name="Draft", platforms=["douyin"],
        account_ids=[], material_ids=[], schedule_type="immediate",
    )
    response = client.get("/api/v1/campaigns/list")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "success"
    assert data["result"]["success"] is True
    items = data["result"]["items"]
    assert isinstance(items, list) and len(items) == 1
    assert items[0]["id"] == "example"
    assert items[0]["status"] == "draft"
    assert client.get("/api/v1/campaigns/missing").status_code == 404


def test_tasks_health(client):
    """Test tasks health endpoint"""
    response = client.get("/api/v1/tasks/health")
    assert response.status_code == 200
    data = response.json()
    assert "status" in data
    assert "enabled" in data


def test_ai_status(client):
    """Test AI status endpoint"""
    response = client.get("/api/v1/ai/status")
    # May return 400 if AI not configured, or 200 if it is
    assert response.status_code in [200, 400]
