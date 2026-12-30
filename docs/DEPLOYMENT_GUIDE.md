# CipherLedger AI 3.0 — Deployment Guide

This guide covers deploying CipherLedger AI 3.0 safely across **Local**, **Staging**, and **Production** environments on Vercel + managed PostgreSQL (e.g., Neon or Supabase).

For detailed incident triage, secret rotation, and disaster recovery playbooks, see [docs/operations/DEPLOYMENT_AND_ENVIRONMENTS.md](operations/DEPLOYMENT_AND_ENVIRONMENTS.md) and [docs/operations/INCIDENT_RESPONSE_AND_DR.md](operations/INCIDENT_RESPONSE_AND_DR.md).

---

## 1. Pre-Deployment Checklist

Before promoting any release to Staging or Production:

1. Verify all CI gates pass (`static-and-security`, `postgres-integration`, `e2e-browser`).
2. Confirm `npm audit` reports **0 High / 0 Critical** vulnerabilities.
3. Confirm `.env.staging.example` and `.env.production.example` variables are provisioned with **distinct secrets and distinct PostgreSQL databases** per environment.
4. Confirm `DEMO_MODE=false` and `ENABLE_API_DOCS=false` in Production.
5. Confirm `ALLOWED_ORIGINS` lists exact deployment URL(s) only (never `*` or `*.vercel.app`).
6. Confirm `SIGNING_PRIVATE_KEY_PEM` is provisioned so Ed25519 backup/checkpoint signatures persist across serverless cold starts.

---

## 2. Database Provisioning & Controlled Migrations

### Generate Required Cryptographic Secrets
```bash
# Run once per secret (SESSION_SECRET, MFA_ENCRYPTION_KEY, DATA_ENCRYPTION_KEY, BACKUP_ENCRYPTION_KEY)
openssl rand -hex 32

# Generate persistent Ed25519 signing key PEM (escaped for single-line Vercel env var)
openssl genpkey -algorithm ED25519 | awk '{printf "%s\\n", $0}'
```

### Take Pre-Migration Backup (Existing Databases)
```bash
DATABASE_URL="$TARGET_DATABASE_URL" npm run db:backup -- ./backups/pre-release-$(date +%Y%m%d-%H%M%S).json
DATABASE_URL="$TARGET_DATABASE_URL" npm run db:reconcile
```

### Run Idempotent Migrations (`001`–`019`)
```bash
DATABASE_URL="$TARGET_DATABASE_URL" npm run db:migrate
```
Expected result: `Current migration version: 019` with zero errors. Re-running `npm run db:migrate` is a safe no-op.

### PostgreSQL TLS Verification
- All non-localhost `DATABASE_URL` connections enforce TLS certificate verification (`rejectUnauthorized: true`) by default.
- If your managed PostgreSQL provider requires a custom CA bundle, configure `DATABASE_CA_CERT` (PEM string with `\n` escapes) or `PGSSLROOTCERT`.
- Avoid `DATABASE_SSL_ALLOW_SELF_SIGNED=true` in production.

---

## 3. Deploying to Vercel

1. Connect the repository to your Vercel project with:
   - **Framework Preset:** Vite (configured automatically via `vercel.json`)
   - **Build Command:** `npm run build:client`
   - **Output Directory:** `dist/client`
2. Configure **Preview/Staging** environment variables per `.env.staging.example`.
3. Configure **Production** environment variables per `.env.production.example`.
4. Deploy to **Staging / Preview** first, verify all post-deploy smoke checks, then promote to **Production** only after explicit release sign-off.

---

## 4. Post-Deployment Smoke Verification

Replace `https://YOUR_HOST` with your staging or production URL:

```bash
# 1. Process liveness (expected HTTP 200)
curl -fsS https://YOUR_HOST/api/live

# 2. Readiness, PostgreSQL connectivity, migration version & signing key mode (expected HTTP 200)
curl -fsS https://YOUR_HOST/api/ready

# 3. Unknown API paths return structured JSON 404 (not HTML)
curl -i https://YOUR_HOST/api/nonexistent-check

# 4. Swagger UI disabled in production (expected HTTP 404 when ENABLE_API_DOCS=false)
curl -i https://YOUR_HOST/api/docs/openapi.json

# 5. Confirm zero backend bundle exposure
curl -I https://YOUR_HOST/server.cjs
curl -I https://YOUR_HOST/server.cjs.map
```

Expected `/api/ready` payload in a healthy production deployment:
- `status: "ok"`
- `ready: true`
- `database: "connected"`
- `provider: "postgresql"`
- `migrationVersion: "019"`
- `signingKeySource: "configured"`
- `version: "3.0.0"`

---

## 5. Rollback Procedure

1. **Application Rollback:** Trigger Vercel Instant Rollback to the previous known-good deployment, or revert the release commit in Git and redeploy through CI.
2. **Database Recovery:** If a data incident occurs, restore the verified pre-release snapshot into a recovery database using `npm run db:restore -- ./backups/<snapshot>.json`, confirm `npm run db:reconcile` passes (`passed: true`), and repoint `DATABASE_URL`.
