# Security & compliance

Code: `app/governance/*`, API `/api/security/*` (`app/api/governance.py`), page `/security`, migration `0014_governance`,
tests `tests/test_governance.py`. Everything below is implemented and covered by tests unless marked otherwise.

## Controls

| Requirement | Implementation | Notes |
|---|---|---|
| Strong RBAC | 8 server-assigned roles (`viewer, auditor, trader, operator, treasurer, approver, security_admin, admin`) mapped to named permissions in `rbac.PERMISSIONS`. Identity = `X-API-Key` (platform `API_KEY` -> `master`, or a per-principal key). Roles can never be self-declared; denials and failed auth are audited. | Per-principal keys are shown once and stored only as an HMAC. Production with no `API_KEY` returns 503 (fail closed). |
| MFA for privileged actions | TOTP (RFC 6238, tested with the RFC vectors), replay-proof, 5-strike 15-minute lockout, 8 single-use recovery codes, seed stored only as Fernet ciphertext. Privileged permissions (`rbac.PRIVILEGED`) need a fresh `X-MFA-Code`. | Enforced by default outside local/test; `GOV_MFA_REQUIRED` overrides. |
| Immutable audit | `gov_audit`: append-only (ORM guards + SQLite/PostgreSQL triggers incl. TRUNCATE), HMAC hash chain with key id, verify endpoint, head hash for external anchoring, credential-looking fields scrubbed. | Anchor `GET /api/security/audit/head` somewhere you do not control to also detect tail truncation by a DB superuser. |
| Encryption at rest | TOTP seeds and broker credentials are Fernet-sealed in the app (`GOVERNANCE_KEY`/`EXECUTION_VAULT_KEY`), keys kept out of the DB; backups are AES-256-GCM. | Volume-level encryption of the database is provider-side and **cannot be verified from the app**; posture reports it as `unverified`. |
| Encryption in transit | HTTPS enforcement (308 redirect when `X-Forwarded-Proto: http`), HSTS, nosniff, frame deny, `no-store` + restrictive CSP on `/api/*`; posture flags Postgres without `sslmode`. | TLS terminates at Cloudflare/Render; on by default outside local/test (`GOV_ENFORCE_HTTPS`). |
| Secrets management | Derived subkeys per purpose, `GOVERNANCE_KEY_PREVIOUS` rotation (old audit rows and ciphertexts stay valid), `reseal`, log/audit scrubbing, secret scanner (`python -m app.governance.secretscan`, also a test over the whole repo). | Rotation of `EXECUTION_VAULT_KEY` is a separate vault operation (not automated here). |
| Disaster recovery | See `docs/DISASTER_RECOVERY.md`. | |

## Operating it
1. Set `API_KEY`, `GOVERNANCE_KEY` (random 32+ chars, separate from the API key) and `EXECUTION_VAULT_KEY`.
2. As `master`: `POST /api/security/mfa/enroll` then `/mfa/confirm`; store the recovery codes offline.
3. Create per-person principals (`POST /api/security/principals`).
4. Check `GET /api/security/posture` and `GET /api/security/audit/verify` regularly.

## Not covered / honest limits
- Compliance *certification* (SOC 2, ISO 27001, PCI) is an organisational process; these are technical controls that support it, not a certificate.
- Nothing was exercised against a real PostgreSQL instance here (SQLite only); the PostgreSQL trigger DDL is written but unrun.
- Per-IP rate limiting of failed API-key attempts is not implemented (failures are audited).
- HTTPS enforcement and HSTS depend on the proxy setting `X-Forwarded-Proto`.
