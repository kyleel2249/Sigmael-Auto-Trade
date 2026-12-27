"""Refuse market data and scans for anything but the focus pairs. Account and order routes keep their own gates."""
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

from app.config import get_settings
from app.trading_scope import ALLOWED_TRADING_SYMBOLS, is_enabled_trading_symbol

_ACCOUNT_PREFIXES = ("/api/execution", "/api/paper", "/api/futures", "/api/auth", "/api/portfolio", "/api/orders", "/api/trading/")
_ALIASES = {"XAU", "XAUUSD", "GOLD", "XAU_USD", "GBPUSD", "GBP_USD", "EURUSD", "EUR_USD"}


class FocusPairsMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        path = request.url.path
        if path.startswith("/api/") and not path.startswith(_ACCOUNT_PREFIXES) and get_settings().focus_pairs_only:
            for key in ("symbol", "symbols"):
                for value in request.query_params.getlist(key):
                    for part in filter(None, (p.strip().upper() for p in value.split(","))):
                        if not (is_enabled_trading_symbol(part) or part in _ALIASES):
                            return JSONResponse({"detail": "symbol_not_enabled", "allowedSymbols": sorted(ALLOWED_TRADING_SYMBOLS)}, status_code=400)
        return await call_next(request)
