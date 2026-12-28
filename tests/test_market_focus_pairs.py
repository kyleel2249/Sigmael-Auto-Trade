"""Focus pairs are served from Bitget (conftest turns the setting off, so these turn it back on)."""
import asyncio
import time

import pytest

from app.config import Settings
from app.market import service
from app.trading_scope import ALLOWED_TRADING_SYMBOLS


@pytest.fixture
def market(monkeypatch):
    async def candles(symbol, interval, limit, transport=None, futures=False):
        now = int(time.time() * 1000)
        return [{"open_time": now - 30_000, "open": 1.0, "high": 2.0, "low": 0.5, "close": 1.5,
                 "volume": 10.0, "close_time": now + 29_999}]

    monkeypatch.setattr(service, "fetch_bitget", candles)
    return service.MarketService(Settings(focus_pairs_only=True))


@pytest.mark.parametrize("symbol", sorted(ALLOWED_TRADING_SYMBOLS))
def test_focus_pair_snapshot_is_a_fresh_bitget_quote(market, symbol):
    snap = asyncio.run(market.get_snapshot("bybit", symbol))
    assert snap["provider"] == "bitget" and snap["price"] == 1.5 and snap["data_status"] == "fresh"


@pytest.mark.parametrize("symbol", sorted(ALLOWED_TRADING_SYMBOLS))
def test_focus_pair_history_comes_from_bitget(market, symbol):
    rows = asyncio.run(market.get_history("bybit", symbol, interval="1h", limit=1))
    assert [r["provider"] for r in rows] == ["bitget"] and rows[0]["close"] == 1.5
