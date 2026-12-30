# CipherLedger AI 3.0 — Deployment & Environment Operations Guide

## 1. Environment Separation Policy

CipherLedger AI 3.0 strictly separates three runtime tiers. Secrets, cryptographic keys, and PostgreSQL databases must **never** be shared across tiers.

| Tier | Purpose | Template | Database | `DEMO_MODE` | `ENABLE_API_DOCS` |
|---|---|---|---|---|---|
| **Local Dev / Test** | Engineering & automated verification | `.env.example` | Local PostgreSQL 14+ (or SQLite for isolated dev) | `false` (or `true` in isolated dev) | Enabled (non-prod) |
| **Staging / Preview** | Pre-release QA, migration dry-runs, smoke checks | `.env.staging.example` | Dedicated staging PostgreSQL (`sslmode=require`) | `false` | `true` (optional) |
| **Production** | Live user deployment | `.env.production.example` | Dedicated production PostgreSQL (`sslmode=require`, `rejectUnauthorized: true`) | `false` (mandatory) | `false` (mandatory) |

## 2. Vercel Deployment Architecture

- **Build Command (`vercel.json`):** `npm run build:client`
- **Public Static Output Directory:** `dist/client` (strictly isolated from backend server code; zero `.cjs`, `.map`, or `.env` files are emitted into `dist/client`).
- **Serverless API Entry:** `api/index.ts` routes `/api/*` and top-level health/auth aliases to the Express application without eager `hydrateMemoryDb()` cold-start scans.
- **Static Asset Headers (`vercel.json`):**
  - Global security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`).
  - `/sw.js`: `Cache-Control: no-cache, no-store, must-revalidate` + `Service-Worker-Allowed: /`.
  - `/assets/*`: `Cache-Control: public, max-age=31536000, immutable`.

## 3. Recommended GitHub Branch Protection Rules (`main`)

Before enabling live continuous deployment, configure the following rules on `main`:
1. Require pull request reviews before merging (at least 1 approving review; dismiss stale approvals on new commits).
2. Require status checks to pass before merging:
   - `Static Analysis, Security Audit, Unit & Build` (`static-and-security`)
   - `PostgreSQL Migrations, Integration, Pentest & DR` (`postgres-integration`)
   - `Playwright E2E & WCAG 2.2 AA Accessibility` (`e2e-browser`)
3. Require branches to be up to date before merging.
4. Restrict force pushes and branch deletions on `main`.

## 4. Controlled Release & Database Migration Procedure

Never deploy code requiring new schema migrations before taking a verified backup and testing migrations in staging.

### Step 1: Pre-Release Backup (Staging / Production)
```bash
DATABASE_URL="$TARGET_DATABASE_URL" npm run db:backup -- ./backups/pre-release-$(date +%Y%m%d-%H%M%S).json
DATABASE_URL="$TARGET_DATABASE_URL" npm run db:reconcile
```

### Step 2: Apply Controlled Migrations
```bash
DATABASE_URL="$TARGET_DATABASE_URL" npm run db:migrate
```
- Migrations (`001`–`019`) are tracked in `schema_migrations` and are idempotent on re-run.
- Confirm the output prints `Current migration version: 019` with zero errors.

### Step 3: Deploy Application Release
- Promote the verified commit via Vercel Staging first; confirm staging health checks before promoting to Production.
- **Never** deploy unreviewed changes directly to Production without explicit release approval.

### Step 4: Post-Deployment Smoke Verification
```bash
# 1. Process liveness
curl -fsS https://<deployment-host>/api/live

# 2. Database readiness & migration version check
curl -fsS https://<deployment-host>/api/ready
# Expected: HTTP 200, "ready": true, "database": "connected", "provider": "postgresql", "migrationVersion": "019", "signingKeySource": "configured"

# 3. Verify backend artifacts are never exposed publicly (must return SPA HTML or 404, never JS/map source)
curl -I https://<deployment-host>/server.cjs
curl -I https://<deployment-host>/server.cjs.map

# 4. Verify production Swagger UI is disabled (HTTP 404 when ENABLE_API_DOCS=false)
curl -i https://<deployment-host>/api/docs/openapi.json
```

## 5. Observability & Alerting Signals

- **Structured JSON Logs (`server/core/logger.ts`):** Emit newline-delimited JSON with `timestamp`, `level`, `service`, `correlationId`, `module`, `method`, `path`, `statusCode`, and `durationMs`. Sensitive headers (`authorization`, `cookie`, `x-csrf-token`) and secret/password fields are redacted automatically.
- **Recommended Production Monitors:**
  - Probe `GET /api/ready` every 60s; page on-call on 2 consecutive non-200 responses (`503` indicates PostgreSQL outage or missing production configuration).
  - Alert on `databaseLatencyMs > 1000` or sustained `5xx` error rate `> 1%`.
  - Monitor `signingKeySource`: alert if production ever reports `"ephemeral"` instead of `"configured"`.
