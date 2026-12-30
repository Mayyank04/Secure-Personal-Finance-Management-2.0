# CipherLedger AI 3.0.0 — Release Notes

**Release Version:** `3.0.0`
**Upgrade Scope:** Phases 00 through 25 (25 upgrade commits from baseline `e8cd3ad`)

---

## Highlights

CipherLedger AI 3.0 transforms the baseline 2.0 application into a hardened, PostgreSQL-authoritative, WCAG 2.2 AA accessible personal finance platform with zero known High/Critical security vulnerabilities and zero `npm audit` findings across all 488 packages.

### 1. Security & Cryptography Hardening (Phases 00, 03, 04, 05, 19, 23)
- Resolved all **34 security findings** identified in the Phase 00 audit (10 Critical, 12 High, 8 Medium, 4 Low):
  - Eliminated public exposure of `dist/server.cjs` and `.map` files via separated `dist/client` and `dist/server` build targets (`SEC-C01`).
  - Removed password reset and email verification tokens from all HTTP responses; implemented out-of-band email delivery (`SEC-C02`, `SEC-C03`).
  - Eliminated `localStorage` session token storage and URL query-string tokens in favor of `HttpOnly; SameSite=Lax` cookies + double-submit CSRF protection (`SEC-H01`).
  - Implemented Argon2id/high-cost password hashing, persistent PostgreSQL session revocation, RFC 6238 TOTP MFA (`otpauth`) with AES-256-GCM encrypted secrets, atomic TOTP replay rejection, and single-use salted recovery codes (`SEC-C07`, `SEC-C09`, `SEC-H06`).
  - Hardened BOLA/IDOR authorization across all financial, receipt, import, backup, and audit endpoints, backed by PostgreSQL RLS on 23 tables and tenant-scoped `WHERE id = $1 AND user_id = $2` SQL deletes (`SEC-C04`, `SEC-C05`, `SEC-M05`).
  - Hardened backup export/validate/restore: removed hardcoded `DEFAULT_BACKUP_SECRET`, enforced HKDF per-tenant keys, mandatory AES-256-GCM encryption, Ed25519 authority signature verification (`SIGNING_PRIVATE_KEY_PEM`), and PostgreSQL persistence (`SEC-C06`, `SEC-M01`, `SEC-M02`).
  - Enabled PostgreSQL TLS certificate verification (`rejectUnauthorized: true` by default) (`SEC-H07`) and outbound SSRF URL validation (`server/core/ssrf.ts`).
  - Eliminated all 19 `npm audit` vulnerabilities (2 Critical, 11 High, 6 Moderate → **0 vulnerabilities** across 488 packages) (`SEC-C08`).
  - Enforced server-side PII redaction and explicit user privacy consent before any external AI API call (`SEC-H08`), AES-256-GCM encrypted private file vault (`SEC-H09`, `SEC-M07`), and production guards on `/api/docs`, `/api/kyc/reset`, and `/api/demo/*`.

### 2. Database & Financial Integrity (Phases 02, 09–16, 19, 24, 25)
- Expanded PostgreSQL schema to **19 idempotent migrations** (`001`–`019`) with `NUMERIC(18,2)` monetary columns, integer minor-unit arithmetic, `SELECT ... FOR UPDATE` row locks, and `Idempotency-Key` deduplication.
- Fixed serverless cold-start hash-chain gap hazard in `server/blockchain.ts` by routing all audit record persistence through advisory-locked `appendLedgerBlockAtomic()`.
- Delivered full PostgreSQL logical backup (`REPEATABLE READ`), SHA-256 manifest verification, atomic restore with monetary-sum rollback protection, integrity reconciliation (`npm run db:reconcile`), and fail-closed HTTP `503` outage handling.

### 3. Product Experience, AI & Accessibility (Phases 06–08, 17–18, 20–21)
- Introduced the dark-first fintech design system (`DESIGN.md`) with accessible dark/light themes, collapsible desktop navigation, mobile floating navigation, command palette, privacy balance masking, and skeleton loaders.
- Delivered privacy-aware grounded AI assistance, statistically validated cash-flow forecasts, explainable leave-one-out anomaly detection, accurate PDF/CSV reports, and durable deduplicated notifications.
- Achieved **0 critical/serious WCAG 2.2 AA violations** across Chromium, Firefox, and WebKit via `@axe-core/playwright`, plus a privacy-hardened installable PWA (`public/sw.js` caches static assets only — zero `/api/*` caching).

### 4. Performance & Scalability (Phase 22)
- Reduced entry JS bundle by **74.8% raw / 80.1% gzipped** (`1,139 kB` → `294 kB` raw; `226 kB` → `46 kB` gzipped) with **0 Vite `>500 kB` warnings**.
- Added 7 composite/partial PostgreSQL indexes (`019_performance_scalability_indexes.sql`), reducing paginated ledger `EXPLAIN ANALYZE` latency by **5.2×** (`0.224 ms` → `0.043 ms`).
- Optimized anomaly detection from `O(N² log N)` to `O(N log N)` and skipped eager cold-start memory hydration on Vercel serverless, boosting 15-session concurrent throughput from `29.2 req/s` to `99.8 req/s` (`p95 194.8 ms`, `0%` errors).

### 5. DevOps & Release Infrastructure (Phases 24–25)
- Upgraded `.github/workflows/ci.yml` to a 3-job pipeline (static/security/build, PostgreSQL 15 migrations + all 26 integration/pentest/DR/release suites, and Playwright E2E + WCAG 2.2 AA).
- Added separated `.env.example`, `.env.staging.example`, and `.env.production.example` contracts plus operational runbooks (`docs/operations/`).

---

## Upgrade Commit Lineage (`origin/main` `e8cd3ad` → Phase 25)

| Phase | Commit | Summary |
|---|---|---|
| 00 | `bbe627f` | Complete repository & 34-finding security audit |
| 01 | `7278624` | Modular engineering foundation, config, logging, CI & separated builds |
| 02 | `9a1bea1` | Exact `NUMERIC(18,2)` money, RLS, concurrency locks & backup/restore |
| 03 | `aaeeb97` | Hardened auth, HttpOnly cookies, CSRF, RFC 6238 MFA & recovery |
| 04 | `c998d6f` | API authorization, CORS, CSP/HSTS, trusted-proxy IP & OpenAPI parity |
| 05 | `a04f4cc` | PII redaction, consent gating, encrypted private files & retention |
| 06 | `b0c284a` | Dark-first fintech design system (`DESIGN.md`) & theme tokens |
| 07 | `5b05173` | Landing page, auth flows & 4-step refresh-resumable onboarding |
| 08 | `28d0be7` | Authoritative financial overview dashboard & reconciliation |
| 09 | `35ae6df` | Multi-account lifecycle, credit limits & net-worth integrity |
| 10 | `8b57fe2` | Atomic transactions, paired transfers & safe reversals |
| 11 | `237f17d` | Budgets with rollover/thresholds & savings goals contributions/withdrawals |
| 12 | `4d1ab85` | Durable recurring bills & subscriptions with double-pay prevention |
| 13 | `4c22e3d` | Debt & loan amortization, prepayment simulator & EMI repayments |
| 14 | `e660e2a` | Statement CSV import, duplicate detection & atomic batch rollback |
| 15 | `269f41d` | Encrypted receipt OCR vault & deterministic voice entry |
| 16 | `cd407be` | Transparent currency conversion & financial calendar with ICS export |
| 17 | `e297454` | Privacy-aware grounded AI financial assistant |
| 18 | `4735302` | Validated financial forecasts & explainable anomaly detection |
| 19 | `3ef0f08` | Advisory-locked SHA-256 audit chain, checkpoints & isolated tamper sandbox |
| 20 | `2ea694c` | Authoritative reports (CSV/PDF) & durable deduplicated notifications |
| 21 | `a4303eb` | WCAG 2.2 AA accessibility, cross-browser verification & zero-API-cache PWA |
| 22 | `08609b9` | Bundle splitting, PostgreSQL composite indexes & `O(N log N)` analytics |
| 23 | `3dee2f7` | Penetration testing, TLS/SSRF/backup/SQL-delete hardening & 0 npm CVEs |
| 24 | `e8f6783` | 3-job CI/CD, env separation, health observability, DR tests & ops runbooks |
| 25 | *(HEAD on `upgrade/25-final-release`)* | Final 19-journey release acceptance, cold-start ledger fix & 3.0.0 docs |
