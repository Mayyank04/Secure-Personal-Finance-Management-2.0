# CipherLedger AI 3.0 — Incident Response, Secret Rotation & Disaster Recovery Runbook

## 1. Incident Severity Classification

| Severity | Definition | Target Initial Response | Examples |
|---|---|---|---|
| **SEV-1 (Critical)** | Complete production outage, suspected credential/data breach, or financial balance corruption | Immediate (< 15 min) | PostgreSQL unreachable (`/api/ready` HTTP 503), compromised `SESSION_SECRET`/`DATABASE_URL`, cross-tenant data access |
| **SEV-2 (High)** | Degraded core financial flow, elevated 5xx rate, or failed transactional email delivery | < 1 hour | Registration/login errors, payment/transfer failures, Resend/webhook outage |
| **SEV-3 (Medium)** | Non-critical feature defect with workaround (e.g., AI provider timeout falling back to local engine) | Same business day | Gemini API quota exhaustion, exchange-rate API staleness |
| **SEV-4 (Low)** | Cosmetic UI issue, documentation discrepancy, non-urgent chore | Next sprint | Minor layout polish, non-blocking warnings |

## 2. Database Outage Triage (`/api/ready` Returns HTTP 503)

1. Confirm whether `GET /api/live` returns HTTP `200` (Vercel serverless function healthy) while `GET /api/ready` returns HTTP `503` (`database: "disconnected"`).
2. Inspect managed PostgreSQL provider status (Neon/Supabase console) for paused compute, exhausted connection limits, TLS certificate expiration, or regional outage.
3. Verify `DATABASE_URL` and optional `DATABASE_CA_CERT` in Vercel Project Environment Variables. Never set `DATABASE_SSL_ALLOW_SELF_SIGNED=true` in production unless investigating an explicitly verified private CA.
4. Confirm the application is failing closed cleanly (returning generic HTTP `503` / `500` without leaking database hostnames, SQL queries, or credentials).
5. Once PostgreSQL connectivity recovers, confirm `GET /api/ready` returns HTTP `200` and run:
   ```bash
   DATABASE_URL="$PROD_DATABASE_URL" npm run db:reconcile
   ```

## 3. Disaster Recovery: Backup, Restore & Monetary Reconciliation

### Creating a Verified Logical Backup
```bash
DATABASE_URL="$TARGET_DATABASE_URL" npm run db:backup -- ./backups/snapshot-$(date +%Y%m%d-%H%M%S).json
```
- Captures all 33 PostgreSQL tables inside a `REPEATABLE READ READ ONLY` transaction.
- Embeds per-table row counts, exact `NUMERIC(18,2)` monetary column sums across all 15 monetary columns, migration version, and a SHA-256 payload integrity digest.
- Store encrypted backup archives off-host in restricted object storage (never commit backups to Git).

### Restoring from a Verified Snapshot
```bash
DATABASE_URL="$RECOVERY_DATABASE_URL" npm run db:restore -- ./backups/snapshot-YYYYMMDD-HHMMSS.json
```
- `restoreDatabaseBackup()` validates the SHA-256 manifest checksum BEFORE touching PostgreSQL, runs migrations, restores every table inside a single atomic transaction, recomputes all 15 monetary sums, and **automatically rolls back** if any monetary sum mismatches.

### Post-Restore Integrity Verification
```bash
DATABASE_URL="$RECOVERY_DATABASE_URL" npm run db:reconcile
```
Verify:
- `passed: true`
- `nonNumericMonetaryColumns: []`
- `rlsTablesMissing: []`
- `crossTenantViolations: []`

### Automated DR Verification Test
```bash
DATABASE_URL="postgresql://$(whoami)@127.0.0.1:5432/cl_dr_test" npm run test:dr
```
Verifies migration idempotency, tamper rejection, full schema wipe + restore + exact monetary sum reconciliation, and PostgreSQL-outage HTTP 503 fail-closed behavior.

## 4. Secret Rotation Runbook

Generate replacement high-entropy secrets using:
```bash
openssl rand -hex 32
```

| Secret | Rotation Impact | Rotation Steps |
|---|---|---|
| `SESSION_SECRET` | Invalidates active HMAC cookie signatures (forces clean re-login; safe for breach response) | Update in Vercel Production Env → Redeploy → Verify `/api/ready` & fresh login |
| `DATABASE_URL` | Zero downtime if dual-user credentials exist on PostgreSQL | Provision new DB role/password → Update `DATABASE_URL` → Redeploy → Verify `/api/ready` → Revoke old DB password |
| `MFA_ENCRYPTION_KEY` | Encrypts `users.mfa_secret` (`enc:v1:...`) | Rotate only with an offline re-encryption migration script using old key → new key while in maintenance window |
| `DATA_ENCRYPTION_KEY` | Encrypts KYC fields (`enc:pii:v1:...`) and `private_files` blobs (`CLPF1`) | Rotate only with an offline re-encryption script decrypting under old key and re-encrypting under new key |
| `BACKUP_ENCRYPTION_KEY` | Derives per-tenant HKDF default backup keys | Update env var; retain archived key version securely if historical server-key user backups must be decrypted later |
| `SIGNING_PRIVATE_KEY_PEM` | Signs Ed25519 ledger checkpoints & backup envelopes | Generate new Ed25519 key (`openssl genpkey -algorithm ED25519`) → Archive old public key for historical verification → Update env var → Redeploy |
| `RESEND_API_KEY` / `EMAIL_WEBHOOK_SECRET` / `GEMINI_API_KEY` | External provider credentials | Create new key at provider → Update Vercel Env → Redeploy → Revoke old key |

## 5. Deployment Rollback Procedure

1. **Application Code Rollback (Vercel):**
   - In Vercel Dashboard → Deployments → select the previous verified production deployment → click **Instant Rollback** (or run `vercel rollback` with authorized operator credentials).
   - Alternatively, revert via Git (`git revert <bad_commit>`) and merge through the CI pipeline.
2. **Database Schema Rollback:**
   - Migrations `001`–`019` are strictly additive/forward-compatible where possible. If a severe data defect occurs after a migration, restore the pre-release verified snapshot captured in Step 1 of `DEPLOYMENT_AND_ENVIRONMENTS.md` into a fresh recovery database, verify `npm run db:reconcile`, and repoint `DATABASE_URL`.
3. **Post-Rollback Verification:**
   - Confirm `GET /api/ready` returns HTTP `200`, verify sign-in/logout with a synthetic smoke test account, and audit structured logs for error spikes.
