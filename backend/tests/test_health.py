from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health_returns_ok():
    response = client.get("/api/health")

    assert response.status_code == 200
    # 手元やテストはデモ環境ではない（app/demo_reset.py）
    assert response.json() == {"status": "ok", "demo": False}
