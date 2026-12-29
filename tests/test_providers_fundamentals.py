"""FMP fundamentals and base-client verification: unit tests with a FAKE transport (no network)."""
import asyncio
import unittest
from types import SimpleNamespace

from app.providers.base import ProviderError
from app.providers.fmp import FMPClient
from app.providers.health import FeedStats, build_health_center, verify_all
from app.providers.tokenomist import TokenomistClient


def run(c):
    return asyncio.run(c)


async def nosleep(_):
    return None


class Routes:
    """Fake HTTP: URL-substring -> (status, body[, headers]) or a callable(params)."""

    def __init__(self, routes):
        self.routes, self.calls = routes, []

    async def __call__(self, method, url, params, headers, timeout):
        self.calls.append((url, dict(params), dict(headers)))
        for suffix, resp in sorted(self.routes.items(), key=lambda kv: -len(kv[0])):  # most specific route wins
            if suffix in url:
                r = resp(params) if callable(resp) else resp
                return (r[0], r[1], r[2] if len(r) > 2 else {})
        return 404, None, {}




class Fundamentals(unittest.TestCase):
    def test_profile_quote_statements_and_validation(self):
        t = Routes({"/profile": (200, [{"symbol": "AAPL", "companyName": "Apple Inc.", "marketCap": 3.0e12, "price": 200.5, "sector": "Technology"}]),
                    "/quote": (200, [{"symbol": "AAPL", "price": 201.0, "changePercentage": 1.2, "volume": 100}]),
                    "/income-statement": (200, [{"date": "2025-09-27", "fiscalYear": "2025", "period": "FY", "revenue": 400e9, "netIncome": 100e9, "epsDiluted": 6.5}]),
                    "/key-metrics": (200, [{"symbol": "AAPL", "date": "2025-09-27", "marketCap": 3e12, "evToEBITDA": 22.1}])})
        c = FMPClient("K", transport=t, sleep=nosleep)
        self.assertEqual(run(c.company_profile("aapl")).data["name"], "Apple Inc.")
        self.assertEqual(run(c.quote("AAPL")).data["change_pct"], 1.2)
        self.assertEqual(run(c.income_statements("AAPL", "FY", 1)).data[0]["net_income"], 100e9)
        self.assertEqual(run(c.key_metrics("AAPL")).data[0]["evToEBITDA"], 22.1)
        self.assertEqual(t.calls[0][1], {"symbol": "AAPL", "apikey": "K"})
        for bad in (lambda: c.company_profile("A;B"), lambda: c.income_statements("AAPL", "XX", 1), lambda: c.key_metrics("AAPL", "FY", 99)):
            with self.assertRaises(ProviderError) as cm:
                run(bad())
            self.assertEqual(cm.exception.kind, "bad_request")

    def test_empty_profile_is_none_not_fabricated(self):
        c = FMPClient("K", transport=Routes({"/profile": (200, [])}), sleep=nosleep)
        self.assertIsNone(run(c.company_profile("ZZZZ")).data)


class StatusHonesty(unittest.TestCase):
    def test_present_key_is_unverified_until_a_real_request_succeeds(self):
        c = FMPClient("K", transport=Routes({"/quote": (401, None)}), sleep=nosleep)
        self.assertEqual(c.health_snapshot()["status"], "unverified")
        with self.assertRaises(ProviderError):
            run(c.quote("AAPL"))
        self.assertEqual(c.health_snapshot()["status"], "unauthorized")
        c2 = FMPClient("K", transport=Routes({"/quote": (200, [{"symbol": "AAPL", "price": 1}])}), sleep=nosleep)
        run(c2.quote("AAPL"))
        self.assertEqual(c2.health_snapshot()["status"], "ok")
        self.assertEqual(FMPClient(None).health_snapshot()["status"], "unconfigured")

    def test_rejected_key_across_many_endpoints_stays_unauthorized_not_down(self):
        c = FMPClient("K", transport=Routes({"/": (401, None)}), sleep=nosleep)
        run(c.verify())                      # six endpoints, all rejected
        snap = c.health_snapshot()
        self.assertEqual(snap["status"], "unauthorized")
        self.assertFalse(snap["circuit_open"])
        self.assertEqual(snap["verification"]["endpoints"]["quote"]["status"], "auth")

    def test_key_revoked_after_success_is_unauthorized(self):
        ok = Routes({"/quote": (200, [{"symbol": "AAPL", "price": 1}])})
        c = FMPClient("K", transport=ok, sleep=nosleep)
        run(c.quote("AAPL"))
        c._cache.clear()
        ok.routes = {"/quote": (401, None)}
        with self.assertRaises(ProviderError):
            run(c.quote("AAPL"))
        self.assertEqual(c.health_snapshot()["status"], "unauthorized")

    def test_plan_restricted_and_verification_ttl(self):
        c = FMPClient("K", transport=Routes({"/economic-calendar": (402, None)}), sleep=nosleep)
        with self.assertRaises(ProviderError):
            run(c.economic_calendar(__import__("datetime").date(2026, 11, 1), __import__("datetime").date(2026, 11, 2)))
        self.assertEqual(c.health_snapshot()["status"], "plan_restricted")
        self.assertTrue(c.needs_verification())
        run(c.verify())
        self.assertFalse(c.needs_verification())
        self.assertFalse(FMPClient(None).needs_verification())


class HealthCenter(unittest.TestCase):
    def reg(self, fmp_routes=None, tk_routes=None, token=None):
        r = SimpleNamespace(fmp=FMPClient("K" if fmp_routes is not None else None, transport=Routes(fmp_routes or {}), sleep=nosleep),
                            tokenomist=TokenomistClient("T" if tk_routes is not None else None, transport=Routes(tk_routes or {}), sleep=nosleep), feed=FeedStats(), event_feed_token=token)
        return r

    def test_nothing_configured(self):
        hc = build_health_center(self.reg())
        self.assertEqual({i["id"]: i["status"] for i in hc["integrations"]},
                         {"fmp": "unconfigured", "tokenomist": "unconfigured", "event_feed": "unconfigured"})
        self.assertFalse(hc["summary"]["all_configured_operational"])
        self.assertEqual([m["required"] for m in hc["summary"]["missing_credentials"]], [True, True, True])

    def test_verified_integrations_and_access_levels(self):
        fmp = {"/economic-calendar": (200, []), "/earnings-calendar": (200, []), "/profile": (200, [{"symbol": "AAPL"}]),
               "/quote": (200, [{"symbol": "AAPL"}]), "/income-statement": (402, None), "/key-metrics": (402, None)}
        tk = {"/v5/token/list": (200, {"status": True, "metadata": {"credit": {"used": 20, "limit": 1000, "resetAt": "2026-12-01"}}, "data": [{"id": "arbitrum"}]}),
              "/v5/unlock/events/arbitrum": (200, {"status": True, "metadata": {"totalPages": 1, "credit": {"used": 21, "limit": 1000}}, "data": []})}
        r = self.reg(fmp, tk, token="tok")
        out = run(verify_all(r))
        self.assertEqual(set(out), {"fmp", "tokenomist"})                       # unconfigured providers are not probed
        hc = {i["id"]: i for i in build_health_center(r)["integrations"]}
        self.assertEqual(hc["fmp"]["subscription_access"]["level"], "partial")
        self.assertEqual(hc["fmp"]["subscription_access"]["endpoints"]["income_statement"], "plan_restricted")
        self.assertEqual(hc["tokenomist"]["subscription_access"]["level"], "full")
        self.assertEqual((hc["tokenomist"]["quota"]["remaining"], hc["tokenomist"]["quota"]["limit"]), (979, 1000))
        self.assertEqual(hc["tokenomist"]["status"], "ok")
        self.assertEqual(hc["event_feed"]["status"], "not_verified_by_worker")   # token alone proves nothing
        r.feed.record_ok(12)
        hc = {i["id"]: i for i in build_health_center(r)["integrations"]}
        self.assertEqual((hc["event_feed"]["status"], hc["event_feed"]["last_event_count"]), ("ok", 12))
        r.feed.record_rejected()
        self.assertEqual({i["id"]: i for i in build_health_center(r)["integrations"]}["event_feed"]["status"], "degraded")

    def test_no_secret_in_payload(self):
        r = self.reg({"/profile": (401, None)}, {"/v5/token/list": (401, None)}, token="FEED-TOKEN-VALUE")
        run(verify_all(r))
        self.assertNotIn("FEED-TOKEN-VALUE", str(build_health_center(r)))
        self.assertNotIn('"K"', str(build_health_center(r)))

    def test_one_provider_failure_does_not_affect_others(self):
        r = self.reg({"/economic-calendar": (500, None)}, {"/v5/token/list": (200, {"status": True, "data": []}), "/v5/unlock/events/arbitrum": (200, {"status": True, "data": []})})
        r.fmp.max_attempts = 1
        run(verify_all(r))
        hc = {i["id"]: i for i in build_health_center(r)["integrations"]}
        self.assertEqual(hc["tokenomist"]["status"], "ok")
        self.assertNotEqual(hc["fmp"]["status"], "ok")


if __name__ == "__main__":
    unittest.main()
