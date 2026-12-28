"""Symbol lists that need credentials: OANDA (forex, metals, index/commodity CFDs).

Nothing is invented. Without credentials a source reports `not_configured`; if it cannot be reached it reports
`unavailable`, or `stale` when an older successful list is being shown.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from typing import Any, Optional

import httpx

from app.config import Settings, get_settings
from app.integrations.oanda import OandaClient

logger = logging.getLogger("eti.symbols_extra")

CACHE_TTL_SECONDS = 600
MIN_REFRESH_SECONDS = 60
EXTRA_PROVIDERS = ("oanda",)

_cache: dict[str, dict[str, Any]] = {}


def _meta(entry: Optional[dict[str, Any]], status: str, message: Optional[str] = None) -> dict[str, Any]:
    return {"status": status, "count": len(entry["items"]) if entry else 0, "message": message, "host": None,
            "fetched_at": datetime.fromtimestamp(entry["at"], timezone.utc).isoformat() if entry else None}


async def _fetch_oanda(settings: Settings, transport: Optional[httpx.AsyncBaseTransport] = None) -> list[dict[str, Any]]:
    client = OandaClient(settings, transport=transport)
    instruments = await client.instruments(refresh=True)
    out = []
    for name, meta in sorted(instruments.items()):
        kind = str(meta.get("type") or "").upper()
        base, _, quote = name.partition("_")
        out.append({"provider": "oanda", "symbol": name, "base": base or None, "quote": quote or None,
                    "name": meta.get("displayName"),
                    "asset_class": {"CURRENCY": "forex", "METAL": "metal", "CFD": "cfd"}.get(kind, kind.lower() or "other"),
                    "exchange": "OANDA"})
    if not out:
        raise ValueError("OANDA returned no instruments for this account")
    return out


async def get_source(provider: str, settings: Optional[Settings] = None, refresh: bool = False,
                     transport: Optional[httpx.AsyncBaseTransport] = None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Return (items, meta) for oanda. meta.status: ok | stale | unavailable | not_configured."""
    settings = settings or get_settings()
    if provider == "oanda" and not settings.oanda_configured:
        return [], _meta(None, "not_configured", "OANDA_API_TOKEN / OANDA_ACCOUNT_ID are not set, so forex and CFDs cannot be listed")
    if provider not in EXTRA_PROVIDERS:
        return [], _meta(None, "unavailable", f"unknown provider '{provider}'")
    entry = _cache.get(provider)
    age = time.time() - entry["at"] if entry else None
    if entry and age is not None and age < CACHE_TTL_SECONDS and not (refresh and age >= MIN_REFRESH_SECONDS):
        return entry["items"], _meta(entry, "ok", entry.get("message"))
    message: Optional[str] = None
    try:
        items = await _fetch_oanda(settings, transport)
    except Exception as exc:
        logger.warning("symbol list for %s failed: %s", provider, type(exc).__name__, exc_info=True)
        why = f"could not load the {provider} symbol list ({type(exc).__name__}: {str(exc)[:120]})"
        if entry:
            return entry["items"], _meta(entry, "stale", f"refresh failed; showing the last list we successfully fetched. {why}")
        return [], _meta(None, "unavailable", why)
    entry = {"items": items, "at": time.time(), "message": message}
    _cache[provider] = entry
    return items, _meta(entry, "ok", message)


def _reset_for_tests() -> None:
    _cache.clear()
