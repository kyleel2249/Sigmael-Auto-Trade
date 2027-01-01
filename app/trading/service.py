"""
Trading service: single entry point for orders. Every order passes capital protection and the RiskEngine.
Alpaca and Binance accept live orders only; OANDA also has its practice account.
"""
from __future__ import annotations

import math
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.trading_scope import is_enabled_trading_symbol, trading_scope_error
from app.integrations.alpaca import AlpacaClient
from app.integrations.binance import BinanceClient
from app.integrations.oanda import OandaClient, OandaError
from app.risk.engine import RiskEngine, OrderProposal, RiskDecision
from app.risk.protection import AccountSnapshot, OpenPosition, OrderIntent
from app.risk.protection_service import CapitalProtectionService
from app.trading.executions import normalize_execution
from app.trading.portfolio import PortfolioService

PROTECTION_OFFICER = "ETI CAPITAL PROTECTION SYSTEM"


class TradingService:
    def __init__(self, settings: Optional[Settings] = None, db: Optional[Session] = None):
        self.settings = settings or get_settings()
        self.risk = RiskEngine(self.settings)
        self.alpaca = AlpacaClient(self.settings)
        self.binance = BinanceClient(self.settings)
        self.db = db

    def _client_order_id(self) -> str:
        return f"eti-{uuid.uuid4().hex[:20]}"

    async def place_order(
        self,
        *,
        provider: str,
        environment: str,
        symbol: str,
        side: str,
        qty: float,
        order_type: str = "market",
        limit_price: Optional[float] = None,
        equity: float,
        current_open_positions: int = 0,
        daily_realized_pnl_pct: float = 0.0,
        current_drawdown_pct: float = 0.0,
        data_age_seconds: Optional[float] = None,
        data_status: str = "unknown",
        estimated_risk_amount: Optional[float] = None,
        fill_price_hint: Optional[float] = None,
        reference_price: Optional[float] = None,
        thesis: Optional[str] = None,
        council_action: Optional[str] = None,
        strategy_id: Optional[str] = None,
        stop_loss: Optional[float] = None,
        take_profit: Optional[float] = None,
        atr_pct: Optional[float] = None,
        system_exit: bool = False,
    ) -> dict[str, Any]:
        """Every order passes BOTH the ETI Capital Protection System and the RiskEngine.

        Neither gate can be skipped, and nothing in the arguments can relax them: strategy_id, stop_loss,
        take_profit and atr_pct are inputs the protection system validates, not overrides.
        ``system_exit`` is only honoured when the protection system itself verifies (from server-side
        positions) that the order strictly reduces an existing position.
        """
        provider, environment = provider.strip().lower(), environment.strip().lower()
        side, order_type, symbol = side.strip().lower(), order_type.strip().lower(), symbol.strip().upper()
        if not is_enabled_trading_symbol(symbol) and not system_exit:
            reason = trading_scope_error(symbol)
            return {"status": "rejected", "reason": reason, "reasons": [reason], "risk": {"decision": "REJECTED", "approved": False, "reasons": [reason]}}
        client_order_id = self._client_order_id()
        protection = CapitalProtectionService(self.db, self.settings)
        price_for_risk = limit_price or reference_price or fill_price_hint
        intent = OrderIntent(
            provider=provider.lower(), environment=environment.lower(), symbol=symbol.upper(), side=side.lower(),
            qty=qty, price=price_for_risk, stop_loss=stop_loss, take_profit=take_profit, strategy_id=strategy_id,
            atr_pct=atr_pct, order_type=order_type.lower(), source="system_exit" if system_exit else "api",
        )

        if provider in ("alpaca", "binance") and environment != "live":
            reason = "Paper and testnet order routing was removed. Use the Demo wallet, or environment 'live'."
            return {"status": "rejected", "client_order_id": client_order_id, "reasons": [reason],
                    "risk": {"decision": "REJECTED", "approved": False, "reasons": [reason]}, "provider_response": None}

        fallback = AccountSnapshot(
            equity=equity, peak_equity=equity, daily_pnl_pct=daily_realized_pnl_pct,
            drawdown_pct=current_drawdown_pct, source="caller",
        )
        verdict = protection.check_order(intent, fallback=fallback)

        proposal = OrderProposal(
            provider=provider.lower(),
            environment=environment.lower(),
            symbol=symbol.upper(),
            side=side.lower(),
            qty=qty,
            order_type=order_type.lower(),
            limit_price=limit_price,
            stop_loss=stop_loss,
            take_profit=take_profit,
            client_order_id=client_order_id,
            reference_price=reference_price if reference_price is not None else (fill_price_hint if environment in ("paper", "testnet") else None),
            equity=equity,
            current_open_positions=current_open_positions,
            daily_realized_pnl_pct=daily_realized_pnl_pct,
            current_drawdown_pct=current_drawdown_pct,
            estimated_risk_amount=estimated_risk_amount,
            data_age_seconds=data_age_seconds,
            data_status=data_status,
            reduces_exposure=bool(verdict.approved and verdict.reduces_exposure),
            meta=(
                {"live_confirmed": True, "ref_price": price_for_risk}
                if (system_exit and verdict.approved and verdict.reduces_exposure) else {}
            ),
        )

        decision: RiskDecision = self.risk.evaluate(proposal)
        if not (decision.approved and verdict.approved):
            reasons = ([] if verdict.approved else [f"[Capital Protection] {r}" for r in verdict.reasons]) + (
                [] if decision.approved else list(decision.reasons)
            )
            protection.log_attempt(
                strategy_id=strategy_id, environment=environment.lower(), provider=provider.lower(), symbol=symbol,
                side=side.lower(), qty=qty, reference_price=price_for_risk, fill_price=None,
                outcome="risk_refused", client_order_id=client_order_id,
            )
            result = {
                "status": "rejected",
                "client_order_id": client_order_id,
                "risk": {
                    "decision": "REJECTED",
                    "reasons": reasons,
                    "notes": "; ".join(reasons),
                    "officer": "Helena Frost",
                },
                "capital_protection": {"officer": PROTECTION_OFFICER, **verdict.to_dict()},
                "provider_response": None,
            }
            if self.db is not None and math.isfinite(qty) and qty > 0:
                PortfolioService(self.db).record_order_event(
                    client_order_id=client_order_id,
                    provider=provider,
                    environment=environment,
                    symbol=symbol,
                    side=side,
                    qty=qty,
                    status="rejected",
                    risk_approved=False,
                    risk_notes="; ".join(reasons),
                    thesis=thesis,
                    council_action=council_action,
                )
            return result

        # Persist intent BEFORE a remote side effect. Timeouts and malformed responses remain
        # discoverable by client_order_id during reconciliation.
        if self.db is not None:
            PortfolioService(self.db).record_order_event(
                client_order_id=client_order_id, provider=provider, environment=environment,
                symbol=symbol, side=side, qty=qty, status="pending", risk_approved=True,
                risk_notes=decision.notes, thesis=thesis, council_action=council_action,
            )
        try:
            if provider.lower() == "alpaca":
                resp = await self.alpaca.submit_order(
                    symbol=symbol,
                    qty=qty,
                    side=side,
                    order_type=order_type,
                    limit_price=limit_price,
                    client_order_id=client_order_id,
                )
                execution = normalize_execution("alpaca", resp)
            elif provider.lower() == "binance":
                client = BinanceClient(self.settings, use_testnet=False)
                resp = await client.submit_order(symbol=symbol, side=side, qty=qty, order_type=order_type.upper(),
                                                 client_order_id=client_order_id, limit_price=limit_price)
                execution = normalize_execution("binance", resp)
            elif provider.lower() == "oanda":
                # paper -> OANDA practice account; live host is reachable only for environment="live" (risk-gated)
                client = OandaClient(self.settings, use_practice=environment.lower() != "live")
                resp = await client.submit_order(
                    symbol=symbol, qty=qty, side=side, order_type=order_type,
                    limit_price=limit_price, client_order_id=client_order_id,
                )
                # Only a real fill price counts: a pending limit order must not be journaled as filled at the market price.
                oanda_fill = resp.get("fill_price")
                execution = {"status": "filled" if oanda_fill is not None else "submitted",
                             "filled_qty": qty if oanda_fill is not None else 0.0, "fill_price": oanda_fill,
                             "provider_order_id": str(resp.get("id") or "") or None}
            else:
                return {
                    "status": "rejected",
                    "client_order_id": client_order_id,
                    "risk": {
                        "decision": "REJECTED",
                        "reasons": [f"Unknown provider: {provider}"],
                        "notes": "",
                        "officer": "Helena Frost",
                    },
                    "provider_response": None,
                }

            result = {
                # OANDA answers with a submission acknowledgement; the journal still records the confirmed fill.
                "status": "submitted" if provider == "oanda" and execution["status"] == "filled" else execution["status"],
                "client_order_id": client_order_id,
                "environment": environment,
                "execution_mode": "exchange_testnet" if environment.lower() != "live" else "live",
                "risk": {
                    "decision": decision.decision.value,
                    "reasons": decision.reasons,
                    "notes": decision.notes,
                    "warnings": decision.warnings,
                    "officer": "Helena Frost",
                },
                "provider_response": resp,
                "capital_protection": {"officer": PROTECTION_OFFICER, **verdict.to_dict()},
                "submitted_at": datetime.now(timezone.utc).isoformat(),
            }

            if self.db is not None:
                # Only confirmed cumulative executions are journaled as fills; never a quote hint.
                status = execution["status"]
                PortfolioService(self.db).record_order_event(
                    client_order_id=client_order_id,
                    provider=provider,
                    environment=environment,
                    symbol=symbol,
                    side=side,
                    qty=qty,
                    status=status,
                    fill_price=execution["fill_price"],
                    filled_qty=execution["filled_qty"],
                    risk_approved=True,
                    risk_notes=decision.notes,
                    thesis=thesis,
                    council_action=council_action,
                    provider_order_id=str(resp.get("orderId") or resp.get("id") or "") or None,
                    position_meta=(
                        None if verdict.reduces_exposure else
                        {"stop_loss": stop_loss, "take_profit": take_profit, "strategy_id": strategy_id}
                    ),
                )

            protection.log_attempt(
                strategy_id=strategy_id, environment=environment.lower(), provider=provider.lower(), symbol=symbol,
                side=side.lower(), qty=qty, reference_price=price_for_risk, fill_price=execution.get("fill_price"),
                outcome="filled" if execution.get("fill_price") is not None else "submitted", client_order_id=client_order_id,
            )
            return result
        except Exception as e:
            if self.db is not None:
                self.db.rollback()
            # A definite broker refusal (OandaError) is an error; anything else (timeout, malformed
            # response) may have reached the broker, so the order stays discoverable for reconciliation.
            definite = isinstance(e, OandaError)
            if definite and self.db is not None:
                try:
                    PortfolioService(self.db).record_order_event(
                        client_order_id=client_order_id, provider=provider, environment=environment,
                        symbol=symbol, side=side, qty=qty, status="rejected", risk_approved=False,
                        risk_notes=str(e)[:500], thesis=thesis, council_action=council_action,
                    )
                except Exception:
                    self.db.rollback()
            protection.log_attempt(
                strategy_id=strategy_id, environment=environment.lower(), provider=provider.lower(), symbol=symbol,
                side=side.lower(), qty=qty, reference_price=price_for_risk, fill_price=None,
                outcome="provider_error", client_order_id=client_order_id,
            )
            return {
                "status": "error" if definite else "submission_unknown",
                "client_order_id": client_order_id,
                "risk": {
                    "decision": decision.decision.value,
                    "reasons": decision.reasons,
                    "notes": decision.notes,
                    "officer": "Helena Frost",
                },
                "error": str(e),
                "provider_response": None,
            }
