"""Security & compliance: RBAC, MFA, immutable audit, transport, DR, secret scan."""
from __future__ import annotations

import asyncio
import json
import pathlib
import time
import uuid

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import sessionmaker

from app.config import get_settings
from app.database import Base, SessionLocal, init_db
from app.governance import audit, dr, keys, mfa, posture, rbac, secretscan
from app.governance.models import GovAudit, GovPrincipal, ImmutableAuditError
from app.main import app

MASTER_KEY = "master-key-" + "x" * 24


def setup_module():
    init_db()


def run(coro):
    return asyncio.run(coro)


def uid(p="u") -> str:
    return f"{p}-{uuid.uuid4().hex[:8]}"


@pytest.fixture
def env(monkeypatch):
    monkeypatch.setenv("API_KEY", MASTER_KEY)
    monkeypatch.setenv("GOVERNANCE_KEY", "gov-test-key-" + "k" * 30)
    monkeypatch.setenv("GOV_MFA_REQUIRED", "false")
    monkeypatch.setenv("GOV_BACKUP_KDF_ITER", "1000")
    monkeypatch.setenv("EXECUTION_VAULT_KEY", Fernet.generate_key().decode())
    get_settings.cache_clear()
    db = SessionLocal()
    db.query(GovPrincipal).delete()
    db.commit()
    yield db
    db.close()
    get_settings.cache_clear()


def hdr(key=MASTER_KEY, code=None):
    h = {"X-API-Key": key}
    if code:
        h["X-MFA-Code"] = code
    return h


def mk_principal(db, role, name=None):
    name = name or uid(role)
    key = rbac.issue_key()
    db.add(GovPrincipal(name=name, role=role, key_hash=rbac.hash_key(key), key_hint=key[-4:], created_by="test"))
    db.commit()
    return name, key


def enrol(db, name):
    row = rbac.get_principal_row(db, name)
    sec = mfa.begin_enrollment(db, row)["secret"]
    out = mfa.confirm_enrollment(db, row, mfa.totp_now(sec))
    return sec, out["recovery_codes"], row


# ============================================================================================ audit
def test_audit_chain_verifies_and_detects_tampering(env):
    db = env
    for i in range(4):
        audit.append(db, "tester", "unit.test", f"s{i}", {"i": i, "api_key": "SHOULD-BE-SCRUBBED"})
    assert audit.verify(db)["ok"]
    last = audit.recent(db, 1)[0]
    assert last["detail"]["api_key"] == "***"                      # secrets never reach the audit log
    rows = audit.all_rows(db)
    bad = [dict(r) for r in rows]
    bad[-2]["detail"] = '{"i":99}'
    v = audit.verify_rows(bad)
    assert not v["ok"] and v["broken_at"] == bad[-2]["seq"]
    gap = rows[:-3] + rows[-2:]
    assert "gap" in audit.verify_rows(gap)["reason"]
    reordered = rows[:-2] + [rows[-1], rows[-2]]
    assert not audit.verify_rows(reordered)["ok"]


def test_audit_rows_are_immutable_at_orm_and_database_level(env):
    db = env
    r = audit.append(db, "tester", "unit.immut", "x")
    r.detail = "{}"
    with pytest.raises(ImmutableAuditError):
        db.commit()
    db.rollback()
    with pytest.raises(DBAPIError):
        db.execute(text("UPDATE gov_audit SET actor='evil' WHERE seq=:s"), {"s": r.seq})
    db.rollback()
    with pytest.raises(DBAPIError):
        db.execute(text("DELETE FROM gov_audit WHERE seq=:s"), {"s": r.seq})
    db.rollback()
    assert audit.verify(db)["ok"]


def test_audit_key_rotation_keeps_old_rows_verifiable(env, monkeypatch, tmp_path):
    eng = create_engine(f"sqlite:///{tmp_path}/rot.db")               # isolated log: rotation must not pollute the shared test chain
    Base.metadata.create_all(eng, tables=[GovAudit.__table__])
    db = sessionmaker(bind=eng)()
    audit.append(db, "tester", "unit.pre_rotation")
    old = keys._material("GOVERNANCE_KEY").decode()
    monkeypatch.setenv("GOVERNANCE_KEY", "rotated-new-key-" + "n" * 30)
    monkeypatch.setenv("GOVERNANCE_KEY_PREVIOUS", old)
    audit.append(db, "tester", "unit.post_rotation")
    assert audit.verify(db)["ok"] and {r.kid for r in db.query(GovAudit)} == {keys.kid(), keys.kid(old.encode())}
    monkeypatch.delenv("GOVERNANCE_KEY_PREVIOUS")
    assert not audit.verify(db)["ok"]                                  # without the old key the old rows cannot be vouched for


# ============================================================================================ RBAC
def test_rbac_roles_and_denials_are_enforced_and_audited(env):
    db = env
    viewer, vkey = mk_principal(db, "viewer")
    c = TestClient(app)
    assert c.get("/api/security/me", headers=hdr(vkey)).json()["role"] == "viewer"
    assert c.get("/api/security/audit", headers=hdr(vkey)).status_code == 403
    assert c.post("/api/security/principals", headers=hdr(vkey), json={"name": "evil", "role": "admin"}).status_code == 403
    assert c.get("/api/security/me").status_code == 401                              # no key
    assert c.get("/api/security/me", headers=hdr("wrong")).status_code == 401
    assert any(e["actor"] == viewer for e in audit.recent(db, 20, "authz.denied"))
    assert audit.recent(db, 5, "auth.failed")


def test_roles_cannot_be_self_declared_and_disabled_keys_stop_working(env):
    db = env
    name, key = mk_principal(db, "viewer")
    c = TestClient(app)
    r = c.get("/api/security/me", headers={**hdr(key), "X-Executive-Role": "admin", "X-Role": "admin"})
    assert r.json()["role"] == "viewer"
    assert c.post(f"/api/security/principals/{name}/disable", headers=hdr(key)).status_code == 403
    assert c.post(f"/api/security/principals/{name}/disable", headers=hdr()).status_code == 200
    assert c.get("/api/security/me", headers=hdr(key)).status_code == 401


def test_principal_lifecycle_key_shown_once_and_stored_only_hashed(env):
    db = env
    c = TestClient(app)
    n = uid("ops")
    r = c.post("/api/security/principals", headers=hdr(), json={"name": n, "role": "operator"})
    assert r.status_code == 200
    key = r.json()["api_key"]
    row = rbac.get_principal_row(db, n)
    assert key not in (row.key_hash or "") and row.key_hash == rbac.hash_key(key)
    assert key not in json.dumps(c.get("/api/security/principals", headers=hdr()).json())
    assert c.post("/api/security/principals", headers=hdr(), json={"name": n, "role": "viewer"}).status_code == 409
    assert c.post("/api/security/principals", headers=hdr(), json={"name": uid(), "role": "root"}).status_code == 422
    new = c.post(f"/api/security/principals/{n}/rotate-key", headers=hdr()).json()["api_key"]
    assert c.get("/api/security/me", headers=hdr(key)).status_code == 401 and c.get("/api/security/me", headers=hdr(new)).status_code == 200


def test_production_fails_closed_without_api_key(env, monkeypatch):
    monkeypatch.delenv("API_KEY")
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("GOV_ENFORCE_HTTPS", "false")
    get_settings.cache_clear()
    assert TestClient(app).get("/api/security/me").status_code == 503
    monkeypatch.setenv("APP_ENV", "test")
    get_settings.cache_clear()
    assert TestClient(app).get("/api/security/me").json()["name"] == "local"


# ============================================================================================ MFA
def test_totp_matches_rfc6238_vectors():
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"                       # ASCII "12345678901234567890" in base32
    assert mfa.code_for(secret, 59 // 30) == "287082"
    assert mfa.code_for(secret, 1111111109 // 30) == "081804"
    assert mfa.code_for(secret, 2000000000 // 30) == "279037"


def test_mfa_enrolment_replay_recovery_and_lockout(env):
    db = env
    name, _ = mk_principal(db, "admin")
    sec, recovery, row = enrol(db, name)
    assert row.totp_enrolled and row.totp_sealed and sec not in row.totp_sealed              # seed stored only as ciphertext
    assert keys.unseal(row.totp_sealed) == sec
    nxt = mfa.code_for(sec, int(time.time() // 30) + 1)
    assert mfa.verify(db, row, nxt)
    assert not mfa.verify(db, row, nxt)                                                       # replay of a used code is refused
    assert mfa.verify(db, row, recovery[0]) and not mfa.verify(db, row, recovery[0])         # recovery codes are single use
    for _ in range(mfa.MAX_FAILS):
        assert not mfa.verify(db, row, "000000")
    assert row.locked_until is not None
    assert not mfa.verify(db, row, mfa.code_for(sec, int(time.time() // 30) + 1))            # locked even for a correct code
    assert audit.recent(db, 5, "mfa.locked")


def test_privileged_actions_require_mfa_step_up(env, monkeypatch):
    db = env
    monkeypatch.setenv("GOV_MFA_REQUIRED", "true")
    c = TestClient(app)
    name, key = mk_principal(db, "security_admin")
    r = c.post("/api/security/principals", headers=hdr(key), json={"name": uid(), "role": "viewer"})
    assert r.status_code == 403 and "mfa_enrollment_required" in r.json()["detail"]
    # enrol through the API
    sec = c.post("/api/security/mfa/enroll", headers=hdr(key)).json()["secret"]
    conf = c.post("/api/security/mfa/confirm", headers=hdr(key), json={"code": mfa.totp_now(sec)})
    assert conf.status_code == 200 and len(conf.json()["recovery_codes"]) == mfa.RECOVERY_CODES
    r = c.post("/api/security/principals", headers=hdr(key), json={"name": uid(), "role": "viewer"})
    assert r.status_code == 403 and "mfa_required" in r.json()["detail"]
    code = mfa.code_for(sec, int(time.time() // 30) + 1)
    assert c.post("/api/security/principals", headers=hdr(key, code), json={"name": uid(), "role": "viewer"}).status_code == 200
    assert c.post("/api/security/principals", headers=hdr(key, code), json={"name": uid(), "role": "viewer"}).status_code == 403  # same code twice
    assert c.get("/api/security/me", headers=hdr(key)).status_code == 200                    # reads do not need step-up
    assert any(e["action"] == "authz.mfa_denied" for e in audit.recent(db, 10))






# ============================================================================================ end-to-end send gate


# ============================================================================================ transport / headers
def test_security_headers_and_https_enforcement(env, monkeypatch):
    c = TestClient(app)
    r = c.get("/api/security/me", headers=hdr())
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["x-frame-options"] == "DENY"
    assert r.headers["cache-control"] == "no-store" and "default-src 'none'" in r.headers["content-security-policy"]
    assert "strict-transport-security" not in r.headers                                       # not enforced in the test environment
    monkeypatch.setenv("GOV_ENFORCE_HTTPS", "true")
    r = c.get("/api/security/me", headers={**hdr(), "x-forwarded-proto": "http", "host": "eti.example.com"}, follow_redirects=False)
    assert r.status_code == 308 and r.headers["location"] == "https://eti.example.com/api/security/me"
    r = c.get("/api/security/me", headers={**hdr(), "x-forwarded-proto": "https"})
    assert r.status_code == 200 and "max-age=31536000" in r.headers["strict-transport-security"]


# ============================================================================================ secrets
def test_secret_scanner_flags_credentials_and_honours_markers():
    pem = "-----BEGIN " + "PRIVATE KEY-----"
    hexkey = "private_key = '" + "ab" * 32 + "'"
    assert secretscan.scan_text(pem)[0]["rule"] == "pem_private_key"
    assert secretscan.scan_text(hexkey)[0]["rule"] == "hex_private_key_assignment"
    assert secretscan.scan_text("mnemonic = '" + " ".join(["abandon"] * 12) + "'")[0]["rule"] == "seed_phrase_assignment"
    assert secretscan.scan_text(hexkey + "  # scan:allow") == []
    assert secretscan.scan_text("api_key = os.getenv('API_KEY')") == []


def test_repository_contains_no_committed_secrets():
    root = pathlib.Path(__file__).resolve().parents[1]
    hits = [h for h in secretscan.scan_tree(str(root)) if not (h["file"].startswith("tests/") or h["file"].endswith((".test.ts", ".test.js")))]   # test vectors are deliberate
    assert hits == [], hits


def test_sealed_values_roundtrip_and_survive_key_rotation(env, monkeypatch):
    sealed = keys.seal("totp-seed")
    assert "totp-seed" not in sealed and keys.unseal(sealed) == "totp-seed"
    old = keys._material("GOVERNANCE_KEY").decode()
    monkeypatch.setenv("GOVERNANCE_KEY", "another-key-" + "z" * 30)
    with pytest.raises(keys.GovernanceKeyError):
        keys.unseal(sealed)
    monkeypatch.setenv("GOVERNANCE_KEY_PREVIOUS", old)
    assert keys.unseal(sealed) == "totp-seed"
    resealed = keys.reseal(sealed)
    monkeypatch.delenv("GOVERNANCE_KEY_PREVIOUS")
    assert keys.unseal(resealed) == "totp-seed"


def test_posture_reports_honestly(env):
    db = env
    rep = posture.report(db)
    by = {c["id"]: c for c in rep["checks"]}
    assert by["audit_chain"]["status"] == "pass" and by["db_at_rest"]["status"] == "unverified"
    assert by["dr_backup"]["status"] == "warn"


# ============================================================================================ disaster recovery
def test_backup_is_encrypted_verified_and_tamper_evident(env):
    db = env
    name, _ = mk_principal(db, "security_admin")
    audit.append(db, "t", "unit.dr")
    env_ = dr.backup(db, "correct horse battery staple", "tester")
    blob = json.dumps(env_)
    assert name not in blob and "unit.dr" not in blob and "correct horse" not in blob          # nothing readable in the envelope
    rep = dr.verify(env_, "correct horse battery staple")
    assert rep["ok"] and rep["counts"]["gov_principals"] >= 1 and rep["head_matches"]
    with pytest.raises(dr.DRError) as bad:
        dr.verify(env_, "wrong passphrase entirely")
    assert bad.value.status == 403
    flipped = dict(env_)
    ct = bytearray(__import__("base64").b64decode(env_["ciphertext"]))
    ct[10] ^= 1
    flipped["ciphertext"] = __import__("base64").b64encode(bytes(ct)).decode()
    with pytest.raises(dr.DRError):
        dr.verify(flipped, "correct horse battery staple")
    hdr_tamper = {**env_, "meta": {**env_["meta"], "iter": 5000}}
    with pytest.raises(dr.DRError):
        dr.verify(hdr_tamper, "correct horse battery staple")                                 # header is authenticated
    with pytest.raises(dr.DRError) as short:
        dr.backup(db, "short", "tester")
    assert short.value.status == 422


def test_kdf_floor_is_enforced_outside_local(env, monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("GOV_BACKUP_KDF_ITER", "1000")
    get_settings.cache_clear()
    assert dr.iterations() == dr.MIN_ITER == 600_000


def test_dr_api_backup_drill_and_status(env):
    db = env
    _, sk = mk_principal(db, "security_admin")
    c = TestClient(app)
    body = {"passphrase": "correct horse battery staple"}
    assert c.post("/api/security/dr/backup", headers=hdr(sk), json={"passphrase": "short"}).status_code == 422
    b = c.post("/api/security/dr/backup", headers=hdr(sk), json=body)
    assert b.status_code == 200 and b.json()["meta"]["cipher"] == "aes-256-gcm"
    assert c.post("/api/security/dr/verify", headers=hdr(sk), json={**body, "backup": b.json()}).json()["ok"]
    assert c.post("/api/security/dr/drill", headers=hdr(sk), json=body).json()["ok"]
    st = c.get("/api/security/dr/status", headers=hdr(sk)).json()
    assert st["last"]["backup"] and st["last"]["drill"]
    _, vkey = mk_principal(db, "viewer")
    assert c.post("/api/security/dr/backup", headers=hdr(vkey), json=body).status_code == 403


# ============================================================================================ page + migration
def test_security_page_renders_and_is_linked_in_navigation(env):
    c = TestClient(app)
    r = c.get("/security")
    assert r.status_code == 200 and "Security &amp; compliance" in r.text and "/api/security" in r.text
    assert "localStorage" not in r.text
    assert 'href="/security"' in r.text


def test_migration_matches_models(tmp_path):
    """Run this revision's upgrade() on a clean SQLite DB (the historical chain has SQLite-incompatible steps, so it is applied directly)."""
    import importlib.util as ilu
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import inspect
    root = pathlib.Path(__file__).resolve().parents[1]
    spec = ilu.spec_from_file_location("mig0014", root / "alembic/versions/0014_governance.py")
    mig = ilu.module_from_spec(spec)
    spec.loader.exec_module(mig)
    assert mig.revision == "0014_governance" and mig.down_revision == "0013_executive_centre"
    eng = create_engine(f"sqlite:///{tmp_path}/mig.db")
    with eng.begin() as conn:
        with Operations.context(MigrationContext.configure(conn)):
            mig.upgrade()
    insp = inspect(eng)
    for m in dr.TABLES:
        assert {c["name"] for c in insp.get_columns(m.__tablename__)} == {c.key for c in m.__table__.columns}, m.__tablename__
    with eng.begin() as conn:
        conn.execute(text("INSERT INTO gov_audit(seq,ts,actor,action,subject,detail,prev_hash,hash,kid) VALUES (1,'t','a','b','','{}','0','h','k')"))
    for stmt in ("DELETE FROM gov_audit", "UPDATE gov_audit SET actor='x'"):
        with pytest.raises(DBAPIError):
            with eng.begin() as conn:
                conn.execute(text(stmt))                                # the trigger installed by the migration
    with eng.begin() as conn:
        with Operations.context(MigrationContext.configure(conn)):
            mig.downgrade()
    assert not inspect(eng).has_table("gov_audit")
