"""Tables for security governance. Registered in app.database.init_db and created by Alembic revision 0013_governance.

gov_audit is append-only: ORM guards plus database triggers (SQLite and PostgreSQL) reject UPDATE and DELETE, and every row
carries an HMAC that chains it to its predecessor, so tampering is detectable even by someone who bypasses the triggers.
Secrets (TOTP seeds) are stored only as Fernet ciphertext; principal API keys only as a keyed hash.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import DDL, Boolean, DateTime, Integer, String, Text, event
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


class GovPrincipal(Base):
    __tablename__ = "gov_principals"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    role: Mapped[str] = mapped_column(String(24), index=True)
    key_hash: Mapped[Optional[str]] = mapped_column(String(64), unique=True, nullable=True)   # keyed HMAC of the API key
    key_hint: Mapped[Optional[str]] = mapped_column(String(12), nullable=True)
    totp_sealed: Mapped[Optional[str]] = mapped_column(Text, nullable=True)                   # Fernet ciphertext of the TOTP seed
    totp_enrolled: Mapped[bool] = mapped_column(Boolean, default=False)
    totp_last_step: Mapped[int] = mapped_column(Integer, default=0)
    recovery_hashes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)               # JSON list of keyed hashes
    failed_mfa: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_by: Mapped[str] = mapped_column(String(64), default="system")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now)


class GovAudit(Base):
    __tablename__ = "gov_audit"
    seq: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    ts: Mapped[str] = mapped_column(String(32))
    actor: Mapped[str] = mapped_column(String(64), index=True)
    action: Mapped[str] = mapped_column(String(64), index=True)
    subject: Mapped[str] = mapped_column(String(128), default="")
    detail: Mapped[str] = mapped_column(Text, default="{}")
    prev_hash: Mapped[str] = mapped_column(String(64))
    hash: Mapped[str] = mapped_column(String(64), unique=True)
    kid: Mapped[str] = mapped_column(String(8))


# --------------------------------------------------------------------------- immutability
class ImmutableAuditError(RuntimeError):
    pass


def _orm_block(mapper, connection, target):
    raise ImmutableAuditError("gov_audit is append-only: rows cannot be updated or deleted")


event.listen(GovAudit, "before_update", _orm_block)
event.listen(GovAudit, "before_delete", _orm_block)

SQLITE_TRIGGERS = [
    "CREATE TRIGGER IF NOT EXISTS gov_audit_no_update BEFORE UPDATE ON gov_audit BEGIN SELECT RAISE(ABORT, 'gov_audit is append-only'); END",
    "CREATE TRIGGER IF NOT EXISTS gov_audit_no_delete BEFORE DELETE ON gov_audit BEGIN SELECT RAISE(ABORT, 'gov_audit is append-only'); END",
]
PG_TRIGGERS = [
    "CREATE OR REPLACE FUNCTION gov_audit_immutable() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'gov_audit is append-only'; END; $$ LANGUAGE plpgsql",
    "DROP TRIGGER IF EXISTS gov_audit_no_mutation ON gov_audit",
    "CREATE TRIGGER gov_audit_no_mutation BEFORE UPDATE OR DELETE ON gov_audit FOR EACH ROW EXECUTE FUNCTION gov_audit_immutable()",
    "DROP TRIGGER IF EXISTS gov_audit_no_truncate ON gov_audit",
    "CREATE TRIGGER gov_audit_no_truncate BEFORE TRUNCATE ON gov_audit FOR EACH STATEMENT EXECUTE FUNCTION gov_audit_immutable()",
]
for _sql in SQLITE_TRIGGERS:
    event.listen(GovAudit.__table__, "after_create", DDL(_sql).execute_if(dialect="sqlite"))
for _sql in PG_TRIGGERS:
    event.listen(GovAudit.__table__, "after_create", DDL(_sql).execute_if(dialect="postgresql"))
