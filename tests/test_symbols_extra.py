"""OANDA symbol lists and the Bitget candle fetcher (all network-free)."""
from __future__ import annotations

import asyncio

import httpx
import pytest

from app.config import Settings
from app.market import history_extra as hx
from app.market import symbols_extra as ex

def run(coro):
    return asyncio.run(coro)


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    ex._reset_for_tests()
    yield
    ex._reset_for_tests()


def oanda_settings(**kw):
    return Settings(_env_file=None, oanda_api_token="tok", oanda_account_id="101-001-1-001", **kw)


OANDA = {"instruments": [
    {"name": "XAU_USD", "type": "METAL", "displayName": "Gold"},
    {"name": "EUR_USD", "type": "CURRENCY", "displayName": "EUR/USD"},
    {"name": "DE30_EUR", "type": "CFD", "displayName": "Germany 30"}]}


def test_oanda_is_not_configured_without_credentials():
    items, meta = run(ex.get_source("oanda", Settings(_env_file=None, oanda_api_token=None, oanda_account_id=None)))
    assert items == [] and meta["status"] == "not_configured"


def test_oanda_lists_forex_metals_and_cfds():
    def handler(req):
        assert req.url.path.endswith("/instruments") and req.headers["authorization"] == "Bearer tok"
        return httpx.Response(200, json=OANDA)
    items, meta = run(ex.get_source("oanda", oanda_settings(), transport=httpx.MockTransport(handler)))
    assert meta["status"] == "ok" and [i["symbol"] for i in items] == ["DE30_EUR", "EUR_USD", "XAU_USD"]
    by = {i["symbol"]: i for i in items}
    assert by["EUR_USD"]["asset_class"] == "forex" and by["EUR_USD"]["base"] == "EUR" and by["EUR_USD"]["quote"] == "USD"
    assert by["XAU_USD"]["asset_class"] == "metal" and by["DE30_EUR"]["asset_class"] == "cfd"


def test_oanda_failure_is_unavailable_then_stale_when_a_list_was_cached():
    bad = httpx.MockTransport(lambda r: httpx.Response(401, json={"errorMessage": "Insufficient authorization"}))
    items, meta = run(ex.get_source("oanda", oanda_settings(), transport=bad))
    assert items == [] and meta["status"] == "unavailable"
    ex._cache["oanda"] = {"items": [{"provider": "oanda", "symbol": "EUR_USD"}], "at": 0.0, "message": None}
    items, meta = run(ex.get_source("oanda", oanda_settings(), transport=bad))
    assert len(items) == 1 and meta["status"] == "stale"


# ------------------------------------------------------------------------------------------------ candles

def test_bitget_candles_are_sorted_oldest_first_with_close_times():
    data = [["1700003600000", "2", "3", "1", "2.5", "10", "0", "0"], ["1700000000000", "1", "2", "0.5", "1.5", "9", "0", "0"]]

    def handler(req):
        assert req.url.path == "/api/v2/spot/market/candles"
        assert req.url.params["symbol"] == "BTCUSDT" and req.url.params["granularity"] == "1h"
        return httpx.Response(200, json={"code": "00000", "data": data})
    rows = run(hx.fetch_bitget("btcusdt", "1h", 2, transport=httpx.MockTransport(handler)))
    assert [r["open_time"] for r in rows] == [1700000000000, 1700003600000]
    assert rows[0]["close_time"] == 1700000000000 + 3_600_000 - 1 and rows[1]["close"] == 2.5


@pytest.mark.parametrize("resp,status", [
    (httpx.Response(400, json={}), 404), (httpx.Response(500), 502),
    (httpx.Response(200, json={"code": "40001", "data": []}), 502), (httpx.Response(200, json={"code": "00000", "data": []}), 404),
    (httpx.Response(200, json={"code": "00000", "data": [["x"]]}), 502)])
def test_bitget_errors_map_to_honest_statuses(resp, status):
    with pytest.raises(hx.HistoryError) as e:
        run(hx.fetch_bitget("BTCUSDT", "1h", 5, transport=httpx.MockTransport(lambda r: resp)))
    assert e.value.status == status


def test_unsupported_interval_is_rejected_not_guessed():
    with pytest.raises(hx.HistoryError) as e:
        run(hx.fetch_bitget("BTCUSDT", "1M", 5))
    assert e.value.status == 422
