from fastapi.testclient import TestClient

from app.config import get_settings
from app.main import app


def test_only_focus_pairs_are_served(monkeypatch):
    monkeypatch.setattr(get_settings(), "focus_pairs_only", True)
    client = TestClient(app)
    for path in ("/api/market/history?symbol=BTCUSDT", "/api/analytics/scan?symbols=XAUUSDT,ETHUSDT"):
        response = client.get(path)
        assert response.status_code == 400, path
        assert response.json()["detail"] == "symbol_not_enabled"
