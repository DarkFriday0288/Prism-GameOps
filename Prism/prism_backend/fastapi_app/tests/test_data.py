"""
Test data center endpoints
"""
from pathlib import Path

import pytest

from fastapi_app.api.v1.analytics.router import cookie_manager
from fastapi_app.api.v1.files.router import get_db
from fastapi_app.core.config import settings
from myUtils.analytics_db import ensure_analytics_schema, insert_video_analytics


@pytest.fixture
def analytics_db(test_db, monkeypatch):
    """Give the analytics routes a private workspace database and no live accounts."""
    monkeypatch.setattr(settings, "DATABASE_PATH", test_db)
    monkeypatch.setattr(cookie_manager, "list_flat_accounts", lambda: [])
    db = Path(test_db)
    ensure_analytics_schema(db)
    for day, views in [(1, 30), (1, 20), (2, 70)]:
        insert_video_analytics(db, {
            "platform": "douyin", "video_id": f"video-{views}",
            "publish_date": f"2026-01-{day:02d}", "play_count": views,
        })


def test_data_health(client):
    """Test data center health"""
    response = client.get("/api/v1/data/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "success"


def test_data_center_summary(client, analytics_db):
    """The analytics page reads summary, videos and charts from one endpoint."""
    response = client.get("/api/v1/analytics/")
    assert response.status_code == 200
    data = response.json()
    assert data["code"] == 200
    assert data["summary"]["totalVideos"] == 3
    assert data["summary"]["totalPlays"] == 120
    assert data["summary"]["avgPlayCount"] == 40


def test_data_videos(client, analytics_db):
    """The detail drawer requests paginated video rows without extra aggregates."""
    response = client.get("/api/v1/analytics/", params={
        "platform": "douyin", "videos_only": "true", "offset": 1, "limit": 1,
    })
    assert response.status_code == 200
    data = response.json()
    assert data["code"] == 200
    assert data["summary"] is None and data["chartData"] is None
    assert [row["videoId"] for row in data["videos"]] == ["video-20"]


def test_data_trends(client, analytics_db):
    """Aggregate plays per date and return oldest first."""
    response = client.get("/api/v1/analytics/")
    assert response.status_code == 200
    data = response.json()
    assert data["code"] == 200
    assert isinstance(data["chartData"], list)
    assert [(row["date"], row["playCount"]) for row in data["chartData"]] == [
        ("2026-01-01", 50), ("2026-01-02", 70),
    ]


def test_publish_status(client, test_db_pool, monkeypatch):
    """File statistics distinguish published and pending materials."""
    def isolated_db():
        with test_db_pool.get_connection() as conn:
            yield conn

    monkeypatch.setattr(settings, "DATABASE_URL", "")
    monkeypatch.setitem(client.app.dependency_overrides, get_db, isolated_db)
    response = client.get("/api/v1/files/stats/summary")
    assert response.status_code == 200
    stats = response.json()
    assert stats["total_files"] == 2
    assert stats["published_files"] == 1
    assert stats["pending_files"] == 1
