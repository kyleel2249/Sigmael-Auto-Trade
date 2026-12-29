"""Security & compliance API (/api/security). Identity = X-API-Key (platform key or a per-principal key); privileged routes also
need X-MFA-Code. Nothing here returns a key, seed or passphrase except the one-time issuance responses, which are never stored."""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.governance import audit, dr, keys, mfa, posture, rbac
from app.governance.models import GovPrincipal
from app.governance.rbac import Principal, require

router = APIRouter(prefix="/api/security", tags=["security-governance"])


def _guard(fn):
    import functools

    @functools.wraps(fn)
    def w(*a, **k):
        try:
            return fn(*a, **k)
        except dr.DRError as e:
            raise HTTPException(e.status, e.message)
        except keys.GovernanceKeyError as e:
            raise HTTPException(503, str(e))
    return w


# ------------------------------------------------------------------ identity, posture, principals
@router.get("/me")
def me(p: Principal = Depends(require("security.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    row = rbac.get_principal_row(db, p.name)
    return {"name": p.name, "role": p.role, "via": p.via, "mfa_enrolled": bool(row and row.totp_enrolled), "mfa_required": rbac.mfa_required(),
            "permissions": sorted(k for k, roles in rbac.PERMISSIONS.items() if p.role in roles),
            "privileged_permissions": sorted(rbac.PRIVILEGED)}


@router.get("/posture")
@_guard
def get_posture(p: Principal = Depends(require("security.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    return posture.report(db)


class PrincipalIn(BaseModel):
    name: str = Field(..., pattern=rbac.NAME_RE.pattern)
    role: str = Field(..., max_length=24)


@router.get("/principals")
def principals(p: Principal = Depends(require("security.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    from sqlalchemy import select
    if not p.can("principal.manage") and not p.can("audit.read"):
        raise HTTPException(403, "not permitted to list principals")
    return {"principals": [{"name": r.name, "role": r.role, "active": bool(r.active), "mfa_enrolled": bool(r.totp_enrolled), "key_hint": r.key_hint,
                            "created_by": r.created_by, "created_at": r.created_at.isoformat()} for r in db.execute(select(GovPrincipal)).scalars()],
            "roles": list(rbac.ROLES)}


@router.post("/principals")
@_guard
def create_principal(body: PrincipalIn, p: Principal = Depends(require("principal.manage")), db: Session = Depends(get_db)) -> dict[str, Any]:
    if body.role not in rbac.ROLES:
        raise HTTPException(422, "role must be one of " + ", ".join(rbac.ROLES))
    if body.name in (rbac.MASTER, rbac.LOCAL) or rbac.get_principal_row(db, body.name):
        raise HTTPException(409, "a principal with that name already exists")
    if body.role == "admin" and p.role != "admin":
        raise HTTPException(403, "only an admin can create another admin")
    key = rbac.issue_key()
    db.add(GovPrincipal(name=body.name, role=body.role, key_hash=rbac.hash_key(key), key_hint=key[-4:], created_by=p.name))
    db.commit()
    audit.append(db, p.name, "principal.created", body.name, {"role": body.role})
    return {"name": body.name, "role": body.role, "api_key": key, "note": "Shown once and never stored in recoverable form. Give it to the principal; they then enrol MFA."}


def _target(db: Session, name: str) -> GovPrincipal:
    row = rbac.get_principal_row(db, name)
    if row is None:
        raise HTTPException(404, "principal not found")
    return row


@router.post("/principals/{name}/disable")
@_guard
def disable_principal(name: str, p: Principal = Depends(require("principal.manage")), db: Session = Depends(get_db)) -> dict[str, Any]:
    row = _target(db, name)
    if row.name == p.name:
        raise HTTPException(409, "you cannot disable yourself")
    row.active = False
    db.commit()
    audit.append(db, p.name, "principal.disabled", name)
    return {"name": name, "active": False}


@router.post("/principals/{name}/rotate-key")
@_guard
def rotate_key(name: str, p: Principal = Depends(require("principal.manage")), db: Session = Depends(get_db)) -> dict[str, Any]:
    row = _target(db, name)
    if row.name in (rbac.MASTER, rbac.LOCAL):
        raise HTTPException(409, "the platform key is rotated via the API_KEY secret, not here")
    key = rbac.issue_key()
    row.key_hash, row.key_hint = rbac.hash_key(key), key[-4:]
    db.commit()
    audit.append(db, p.name, "principal.key_rotated", name)
    return {"name": name, "api_key": key, "note": "The previous key stopped working immediately."}


@router.post("/principals/{name}/reset-mfa")
@_guard
def reset_mfa(name: str, p: Principal = Depends(require("principal.manage")), db: Session = Depends(get_db)) -> dict[str, Any]:
    mfa.reset(db, _target(db, name), p.name)
    return {"name": name, "mfa_enrolled": False}


# ------------------------------------------------------------------ MFA self-service
class CodeIn(BaseModel):
    code: str = Field(..., min_length=6, max_length=16)


def _self(db: Session, p: Principal) -> GovPrincipal:
    return rbac.ensure_builtin(db, p.name) if p.via != "key" else _target(db, p.name)


@router.post("/mfa/enroll")
@_guard
def mfa_enroll(p: Principal = Depends(require("security.read")), db: Session = Depends(get_db),
               x_mfa_code: Optional[str] = Header(default=None)) -> dict[str, Any]:
    row = _self(db, p)
    if row.totp_enrolled and not mfa.verify(db, row, x_mfa_code):
        raise HTTPException(403, "re-enrolling requires a valid current X-MFA-Code")
    return mfa.begin_enrollment(db, row)


@router.post("/mfa/confirm")
@_guard
def mfa_confirm(body: CodeIn, p: Principal = Depends(require("security.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    try:
        return mfa.confirm_enrollment(db, _self(db, p), body.code)
    except PermissionError as e:
        raise HTTPException(403, str(e))


# ------------------------------------------------------------------ audit
@router.get("/audit")
@_guard
def audit_log(limit: int = Query(100, ge=1, le=1000), action: Optional[str] = Query(None, max_length=64), actor: Optional[str] = Query(None, max_length=64),
              p: Principal = Depends(require("audit.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    return {"entries": audit.recent(db, limit, action, actor)}


@router.get("/audit/verify")
@_guard
def audit_verify(p: Principal = Depends(require("audit.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    return audit.verify(db)


@router.get("/audit/head")
@_guard
def audit_head(p: Principal = Depends(require("audit.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    return audit.head(db)


# ------------------------------------------------------------------ disaster recovery
class BackupIn(BaseModel):
    passphrase: str = Field(..., min_length=dr.MIN_PASSPHRASE, max_length=256)


class RestoreIn(BackupIn):
    backup: dict[str, Any]


@router.get("/dr/status")
@_guard
def dr_status(p: Principal = Depends(require("dr.verify")), db: Session = Depends(get_db)) -> dict[str, Any]:
    out = {}
    for k in ("dr.backup", "dr.drill", "dr.restored"):
        rows = audit.recent(db, 1, k)
        out[k.split(".")[1]] = rows[0]["ts"] if rows else None
    return {"last": out, "kdf_iterations": dr.iterations(), "min_passphrase": dr.MIN_PASSPHRASE,
            "scope": [m.__tablename__ for m in dr.TABLES]}


@router.post("/dr/backup")
@_guard
def dr_backup(body: BackupIn, p: Principal = Depends(require("dr.backup")), db: Session = Depends(get_db)) -> dict[str, Any]:
    return dr.backup(db, body.passphrase, p.name)


@router.post("/dr/verify")
@_guard
def dr_verify(body: RestoreIn, p: Principal = Depends(require("dr.verify")), db: Session = Depends(get_db)) -> dict[str, Any]:
    out = dr.verify(body.backup, body.passphrase)
    audit.append(db, p.name, "dr.verified", "backup", {"ok": out["ok"]})
    return out


@router.post("/dr/drill")
@_guard
def dr_drill(body: BackupIn, p: Principal = Depends(require("dr.backup")), db: Session = Depends(get_db)) -> dict[str, Any]:
    return dr.drill(db, body.passphrase, p.name)


@router.post("/dr/restore")
@_guard
def dr_restore(body: RestoreIn, p: Principal = Depends(require("dr.restore")), db: Session = Depends(get_db)) -> dict[str, Any]:
    return dr.restore(db, body.backup, body.passphrase, p.name)
