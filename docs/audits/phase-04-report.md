# Phase 04 Audit Report — API Security, Authorization & HTTP Request Boundaries

## 1. Phase Number and Objective

- **Phase:** Phase 04 — API Security and Authorization
- **Objective:** Audit every Express route and middleware; enforce centralized authentication, resource ownership verification, and deny-by-default authorization; fix trusted-proxy IP resolution, CORS origin matching, and credential handling; implement Content Security Policy (CSP), production HSTS (`preload`), secure response headers, sensitive-response `Cache-Control: no-store`, route-scoped request size limits, Zod schema validation, prototype-pollution/NUL-byte defenses, and safe error handling; remove or completely isolate demo tampering endpoints from production routing; audit and harden blockchain verification endpoints against cross-tenant financial information leakage; verify all endpoints against SQL injection, XSS, IDOR, BOLA, mass assignment, malformed input, unauthorized access, and rate-limit bypass; and synchronize the OpenAPI 3.1 specification with actual endpoint behavior.

---

## 2. Baseline Commit and Branch

- **Pre-Phase 04 Merge Executed (User Authorized):** Fast-forward merged Phase 03 (`aaeeb97`) locally into `main` (linear history; remote `origin/main` untouched at `e8cd3ad`).
- **Baseline Commit:** `aaeeb97` (`fix(auth): secure authentication MFA and account recovery`)
- **Active Upgrade Branch:** `upgrade/04-api-security`
- **Host Verification Environment:** macOS `arm64` (Apple M4, 16 GB RAM), Node.js `v26.15.0`, npm `11.21.3`, local PostgreSQL `14.20` (disposable local databases dropped immediately after each suite; remote/production untouched)

---

## 3. Initial Findings

Full static and route-by-route audit of `server.ts`, `server/middleware/*`, `server/controllers/*`, `server/routes/*`, and `server/openapi.ts` on baseline `aaeeb97` uncovered:

1. **Spoofable `X-Forwarded-For` Client IP Trust (`SEC-H01`, High):** `clientIpMiddleware` unconditionally used the leftmost `X-Forwarded-For` IP, allowing any attacker to rotate fake `X-Forwarded-For` headers and bypass IP-based rate limits.
2. **Wildcard CORS Reflection & Unnecessary `ACAO: *` (`SEC-H02`, High):** `isOriginAllowed` accepted `allowed === '*'` alongside `Access-Control-Allow-Credentials: true`, and `corsMiddleware` emitted `Access-Control-Allow-Origin: *` when no `Origin` header was present.
3. **Unauthenticated Endpoints Breaking Deny-by-Default:**
   - `POST /api/transactions/categorize-preview` (`dashboardAiController.ts`) lacked `authenticate`.
   - `POST /api/security/backup/validate` (`blockchainSecurityController.ts`) lacked `authenticate` and user ownership validation.
   - `GET /api/blockchain/verify-block/:blockNumber` (`blockchainSecurityController.ts`) lacked `authenticate` and input validation.
   - `POST /api/demo/simulate-tamper`, `POST /api/demo/reset-tamper`, `POST /api/demo/reset` lacked `authenticate`, fell back to `usr-demo-fintech-01` for anonymous callers, and remained mounted in production.
4. **Cross-Tenant Blockchain Financial Data Leakage (`SEC-C05`, Critical):**
   - `POST /api/blockchain/verify` and `GET /api/blockchain/verify-tx/:id` loaded transactions via global `db.transactions.get(id)` without verifying `tx.userId === req.userId`, exposing any victim's `canonicalPayload` (`amount`, `merchant`, `category`, `date`).
   - `GET /api/blockchain/audit` and `GET /api/blockchain/blocks` returned global records across all users instead of scoping to the authenticated user's own records.
5. **Cross-Tenant Account Reference IDORs (`SEC-C04`, Critical):**
   - `POST /api/receipts/:id/link` (`receiptsRoutes.ts`) looked up `db.accounts.get(accountId)` without validating `userId`, allowing a user to debit another tenant's financial account.
   - `POST /api/sandbox/import` (`sandboxRoutes.ts`) looked up `db.accounts.get(accountId)` without validating `userId`.
   - `GET /api/receipts`, `GET /api/receipts/:id`, `POST /api/receipts/:id/unlink`, `DELETE /api/receipts/:id` accessed `linkedTransactionId` without verifying ownership.
6. **Mass Assignment & Unvalidated Inputs:**
   - `PATCH /api/privacy` spread raw `...(req.body || {})` directly onto `profile.privacySettings`.
   - `PATCH /api/profile/onboarding` accepted unchecked keys.
   - No prototype-pollution (`__proto__`, `constructor`, `prototype`) or NUL-byte payload guard existed.
   - `GET /api/reports/monthly`, `GET /api/calendar/events`, `GET /api/exchange-rates`, `POST /api/currency/convert`, `POST /api/recurring`, `POST /api/chat`, `POST /api/voice/parse`, `POST /api/what-if/simulate` lacked strict Zod or format validation.
   - `POST /api/chat` and `POST /api/receipt/scan` still used in-memory `aiRateLimiter`/`uploadRateLimiter` instead of distributed PostgreSQL rate limits.
7. **Overly Permissive Global Body Limit, Missing Security Headers & Internal Error Leakage:**
   - Global `express.json({ limit: '10mb' })` exposed every endpoint to 10 MB JSON payloads.
   - `X-Powered-By: Express` remained enabled; CSP, `COOP`, `CORP`, `X-Permitted-Cross-Domain-Policies`, `X-DNS-Prefetch-Control`, and `Cache-Control: no-store` on financial `/api/*` routes were missing.
   - **48 HTTP 500 error handlers** across 8 route modules concatenated raw `+ err.message` into client-facing responses, risking SQL/internal detail disclosure.
8. **Outdated OpenAPI 3.1 Specification:** `server/openapi.ts` still advertised version `2.0.0`, omitted `CookieAuth`/`CsrfTokenHeader`, and omitted Phase 03/04 auth, MFA, recovery, session, privacy, receipt, calendar, dashboard, and blockchain verification endpoints.

---

## 4. Files Changed

### Created Files
- `server/controllers/demoController.ts` — Isolated `/api/demo/*` tamper/reset controller mounted ONLY at `/api/demo` when `!isProduction || demoMode`, requiring `authenticate`, scoped strictly to `req.userId` (and restricting `/reset` to `usr-demo-fintech-01`)
- `server/middleware/requestSafety.ts` — Recursive prototype-pollution (`__proto__`, `constructor`, `prototype`), nesting depth, and NUL-byte rejection middleware; explicit `PUBLIC_API_ROUTES` allowlist; `requireRole()` and `assertResourceOwnership()` authorization helpers
- `server/validation/apiSchemas.ts` — Strict Zod schemas (`privacySettingsSchema`, `onboardingSchema`, `blockchainVerifySchema`, `recurringCreateSchema`, `recurringActionSchema`, `anomalyActionSchema`, `chatMessageSchema`, `voiceParseSchema`, `categorizePreviewSchema`, `whatIfSimulateSchema`, `aiCategoryFeedbackSchema`, `aiAnomalyFeedbackSchema`)
- `tests/unit/http-security.test.ts` — Unit tests for `resolveTrustedClientIp` (0-hop and 1-hop/Vercel), strict CORS origin matching, and public allowlist boundaries
- `tests/integration/api-security.test.ts` — Comprehensive PostgreSQL API security suite verifying CSP/HSTS/cache/CORS headers, unauthenticated deny-by-default across 18 protected endpoints, production 404 isolation of demo endpoints, cross-tenant blockchain/receipt/sandbox/import/backup IDOR blocking, SQL injection, mass assignment, prototype pollution, NUL bytes, 413 payload limits, XSS response hardening, `X-Forwarded-For` rate-limit spoofing resistance, and OpenAPI 3.1 contract parity
- `docs/audits/phase-04-report.md` — This audit report

### Modified Files
- `server/config/env.ts` & `.env.example` — Added `TRUST_PROXY_HOPS` (`0` default locally, `1` default on Vercel)
- `server/middleware/securityHeaders.ts` — Rewrote `clientIpMiddleware` (`resolveTrustedClientIp`), hardened `isOriginAllowed`/`corsMiddleware` (forbidding `*` with credentials and blocking disallowed preflights with `403`), added route-appropriate `Content-Security-Policy`, production `Strict-Transport-Security` with `preload`, `COOP`, `CORP`, `X-Permitted-Cross-Domain-Policies`, `X-DNS-Prefetch-Control`, and `Cache-Control: no-store` across `/api/*`
- `server.ts` — Disabled `x-powered-by`; configured `trust proxy` from `envConfig.trustProxyHops`; tightened default JSON/urlencoded payload limits to `256kb` with `10mb` allowed only on explicit document/backup/import/KYC route prefixes; mounted `requestSafetyMiddleware`; conditionally mounted `demoController` at `/api/demo` only when `!isProduction || demoMode`
- `server/controllers/blockchainSecurityController.ts` — Extracted `/api/demo/*` out to `demoController.ts`; required `authenticate` on `GET /api/blockchain/verify-block/:blockNumber` and `POST /api/security/backup/validate`; enforced strict tenant ownership checks on `POST /api/blockchain/verify`, `GET /api/blockchain/verify-tx/:id`, `GET /api/blockchain/audit`, `GET /api/blockchain/blocks`, and `POST /api/security/backup/validate`; applied `validateBody(privacySettingsSchema)` and `validateBody(blockchainVerifySchema)`; removed raw error leaks
- `server/controllers/dashboardAiController.ts` — Required `authenticate` on `POST /api/transactions/categorize-preview`; switched `/api/chat` and `/api/receipt/scan` from in-memory limiters to PostgreSQL distributed `adapter.checkRateLimit`; added Zod body validation and `month`/`horizon` query validation
- `server/controllers/authController.ts` — Added `validateBody(onboardingSchema)` on `PATCH /api/profile/onboarding`
- `server/controllers/healthController.ts` — Validated ISO-4217 currency codes, enforced `GET|POST` on `/api/currency/convert`, and scrubbed internal `err.message` from 500 responses
- `server/routes/receiptsRoutes.ts`, `server/routes/sandboxRoutes.ts`, `server/routes/importRoutes.ts` — Enforced DB-backed `accountId` ownership verification (`403 ACCOUNT_OWNERSHIP_REQUIRED` on foreign accounts), `linkedTx.userId === userId` checks, and safe generic 500 errors
- `server/routes/calendarRoutes.ts` — Added `YYYY-MM` validation on `month` query parameter
- `server/routes/accountsRoutes.ts`, `billsRoutes.ts`, `budgetsRoutes.ts`, `goalsRoutes.ts`, `kycRoutes.ts`, `loansRoutes.ts`, `subscriptionsRoutes.ts`, `transactionsRoutes.ts` — Scrubbed all 48 raw `+ err.message` internal leaks from HTTP 500 responses
- `server/openapi.ts` — Synchronized OpenAPI 3.1.0 spec to version `3.0.0-phase04` with `CookieAuth`, `CsrfTokenHeader`, `BearerAuth`, and all current auth, MFA, recovery, session, privacy, dashboard, receipt, calendar, and tenant-scoped blockchain endpoints
- `server/services/healthService.ts`, `package.json`, `.github/workflows/ci.yml` — Bumped version to `3.0.0-phase04` and added `npm run test:api-security` script & CI step

---

## 5. Implementation Details

- **Trusted Proxy & Rate-Limit Integrity:** `resolveTrustedClientIp` ignores `X-Forwarded-For` and `X-Real-IP` completely when `TRUST_PROXY_HOPS=0`, and reads the rightmost trusted edge hop (`x-vercel-forwarded-for` or `ips[ips.length - hops]`) when `TRUST_PROXY_HOPS >= 1`. Rotating spoofed `X-Forwarded-For` headers no longer bypasses PostgreSQL distributed rate limits.
- **Strict CORS & Security Headers:**
  - `isOriginAllowed` strictly rejects `*`, invalid schemes (`javascript:`), protocol mismatches, and lookalike suffixes (`eviltrusted.test` vs `*.trusted.test`).
  - Untrusted `OPTIONS` preflights receive `403 CORS_ORIGIN_DENIED` with zero `Access-Control-Allow-Origin` header; non-CORS requests never receive wildcard `*`.
  - API responses carry `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`, `Cache-Control: no-store, no-cache, must-revalidate, private`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `X-Permitted-Cross-Domain-Policies: none`, and production `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`.
- **Route-Scoped Body Limits & Payload Safety:** Default JSON and URL-encoded limit reduced from `10mb` to `256kb`; `10mb` JSON parsing is restricted exclusively to `/api/receipts`, `/api/receipt/scan`, `/api/import`, `/api/kyc`, `/api/security/backup`, and `/api/transactions/import`. `requestSafetyMiddleware` blocks prototype-pollution keys (`__proto__`, `constructor`, `prototype`), nesting depth > 16, and NUL bytes across query and body payloads.
- **Tenant-Scoped Ledger Verification & Demo Isolation:** All `/api/blockchain/*` endpoints require `authenticate`; transaction verification strictly checks `adapter.getTransactionForUser(id, userId)` returning `404` on foreign IDs; `/audit` and `/blocks` filter records exclusively to caller-owned record IDs; `/verify-block/:blockNumber` returns only cryptographic Merkle/hash integrity metadata without cross-tenant financial details. `/api/demo/*` is isolated in `demoController.ts`, omitted from production routing unless `DEMO_MODE=true`, and requires authentication.

---

## 6. Database Migration Details

- **Schema Migrations Added in Phase 04:** None. Schema remains at verified migration version `008` (`001_initial_schema` through `008_auth_mfa_session_hardening`).
- **Production Database Impact:** Zero changes applied to any remote or production database.

---

## 7. Security Findings and Resolutions

| Finding ID | Severity | Status in Phase 04 | Resolution & Evidence |
|---|---|---|---|
| `SEC-C04` (Cross-tenant `accountId` IDOR in receipts, sandbox, CSV import) | **Critical** | **RESOLVED** | Enforced DB `adapter.getAccountForUser(accountId, userId)` returning `403`; verified User A balance unchanged under attack in `api-security.test.ts`. |
| `SEC-C05` (Blockchain verification cross-tenant `canonicalPayload` & global audit leakage) | **Critical** | **RESOLVED** | Enforced `authenticate` + strict tenant scoping on `/verify`, `/verify-tx/:id`, `/audit`, `/blocks`, `/verify-block/:blockNumber`; verified zero cross-tenant record leakage in `api-security.test.ts`. |
| `SEC-H01` (Unvalidated `X-Forwarded-For` spoofing rate-limit bypass) | **High** | **RESOLVED** | Implemented `TRUST_PROXY_HOPS`-aware `resolveTrustedClientIp`; verified spoofed `X-Forwarded-For` headers still hit HTTP `429` in `api-security.test.ts` and `http-security.test.ts`. |
| `SEC-H02` (Wildcard CORS `*` with credentials) | **High** | **RESOLVED** | Disallowed `*` in `isOriginAllowed`; removed `ACAO: *`; blocked untrusted preflights (`403`); verified in `http-security.test.ts` and `api-security.test.ts`. |
| `SEC-H04` (Unauthenticated demo tamper routes in production) | **High** | **RESOLVED** | Extracted into `demoController.ts` mounted at `/api/demo` only outside production (unless `DEMO_MODE=true`), requiring `authenticate` and caller scoping; verified `401` unauthenticated & `404` in production. |
| `SEC-M05` (Missing CSP, HSTS `preload`, `COOP`/`CORP`, sensitive `Cache-Control`, `X-Powered-By`, oversized 10 MB global body limit) | **Medium** | **RESOLVED** | Implemented full HTTP defense header suite, disabled `x-powered-by`, tightened global JSON limit to `256kb` (`413` verified), added prototype-pollution & NUL-byte middleware. |
| Mass assignment & raw HTTP 500 internal error leakage (48 routes) | **Medium** | **RESOLVED** | Added `.strict()` Zod schemas on privacy/onboarding and route validation; scrubbed all 48 `+ err.message` 500 leaks; verified `400` rejections on injected privileged keys. |
| Remaining dependency audit CVEs (`SEC-H05`, 19 pre-existing `npm audit` findings) & PII/KYC/receipt file storage hardening | **High/Medium** | **SCHEDULED (Phase 05 & Phase 24)** | Privacy/KYC/receipt data protection is Phase 05; dependency major upgrades (`vite`/`esbuild`/transitive packages) remain tracked for dedicated dependency hardening. |

---

## 8. Exact Test Commands and Results

All verification commands executed locally on `upgrade/04-api-security` on 2026-12-30. Every PostgreSQL suite ran against a freshly created and dropped disposable local PostgreSQL `14.20` database (`cipherledger_p04_verify`).

| # | Command | Result | Observed Output |
|---|---|---|---|
| 1 | `npm run format:check` | **PASS** | All matched files conform to Prettier style |
| 2 | `npm run typecheck` (`tsc --noEmit`, `strict: true`) | **PASS** | Exit code 0 (0 TypeScript errors) |
| 3 | `npx eslint --quiet .` | **PASS** | Exit code 0 (0 ESLint errors) |
| 4 | `npm run build` | **PASS** | `dist/client` built in `2.58s`; `dist/server/index.cjs` (`874.2 kb`) built cleanly |
| 5 | `npm run test:unit` | **PASS** | **22/22 passed** across 6 files (`http-security.test.ts` 4, `auth-crypto.test.ts` 5, `env.test.ts` 5, `money.test.ts` 3, `http-errors.test.ts` 3, `logger.test.ts` 2) |
| 6 | `npm run test:api` | **PASS** | **7/7 passed** (`tests/integration/api-smoke.test.ts`) |
| 7 | `npm run test:e2e` | **PASS** | **4/4 passed** (`tests/e2e/smoke.spec.ts` via Playwright Chromium) |
| 8 | `env DATABASE_URL=... npm run test:api-security` | **PASS** | **6/6 passed** (`tests/integration/api-security.test.ts`) |
| 9 | `env DATABASE_URL=... npm run test:auth-security` | **PASS** | **6/6 passed** (`tests/integration/auth-security.test.ts`) |
| 10 | `env DATABASE_URL=... npm run test:db-integrity` | **PASS** | **7/7 passed** (`tests/integration/database-integrity.test.ts`) |
| 11 | `env DATABASE_URL=... npm run db:test` | **PASS** | **8/8 passed** (migrations `001`–`008`) |
| 12 | `env DATABASE_URL=... npm test` | **PASS** | **35/35 passed** (production readiness acceptance) |
| 13 | `env DATABASE_URL=... npm run test:login` | **PASS** | **20/20 passed** (login & auth repair acceptance) |
| 14 | `env DATABASE_URL=... npm run test:vercel` | **PASS** | **12/12 passed** (Vercel serverless registration & liveness) |
| 15 | `env DATABASE_URL=... npm run test:crud` | **PASS** | **79/79 passed** (CRUD, IDOR, KYC, OpenAPI, ledger) |
| 16 | `env DATABASE_URL=... npm run test:pg` | **PASS** | **36/36 passed** (PostgreSQL ACID rollback & restart rehydration) |
| 17 | `env DATABASE_URL=... npx tsx server/voice_acceptance_test.ts` | **PASS** | **27/27 passed** |
| 18 | `env DATABASE_URL=... npx tsx server/phase6_acceptance_test.ts` | **PASS** | **18/18 passed** |

**Total Automated Assertions Passed:** **287 / 287 passed (0 failed, 0 skipped)** plus 4/4 static/build gates.

---

## 9. Browser Screenshots Where Relevant

- Phase 04 made zero visual/UI layout changes (scheduled for Phases 06–07).
- Playwright Chromium E2E (`tests/e2e/smoke.spec.ts`) verified live SPA rendering, signup modal, `HttpOnly` cookie session persistence, zero `localStorage` auth tokens, JSON 404 on unknown `/api/*`, and zero static bundle/sourcemap leakage under the new CSP and HTTP defense headers (**4/4 passed**, zero page errors).

---

## 10. Remaining Risks

1. **SPA Inline Script/Style CSP Allowances:** The HTML SPA CSP currently permits `'unsafe-inline'` for `script-src`/`style-src` to stay compatible with Vite/Tailwind runtime styling and Swagger UI CDN assets (`/api/docs`). Removing `'unsafe-inline'` via CSP nonces/hashes can be tightened during frontend build hardening (Phase 06/24).
2. **Pre-Existing `npm audit` Dependency Vulnerabilities:** 19 pre-existing audit advisories remain in upstream dependencies (`vite`, `esbuild`, `jspdf`/transitive packages) and are scheduled for careful dependency upgrade verification without breaking the build pipeline.
3. **Privacy, KYC Document Minimization & Receipt File Storage:** KYC still collects raw document fields (`AADHAAR`/`PAN`) and receipt images are stored inline in DB columns; strict data minimization, field encryption, private file access, and honest simulated-KYC labeling are scheduled directly next in **Phase 05**.
4. **Live Production Deployment:** All Phase 00–04 fixes are committed locally only; live Vercel deployment remains on the prior pre-upgrade revision until explicitly reviewed, pushed, and deployed.

---

## 11. Blockers and Unavailable Integrations

- **Remote Push / Production Deployment:** Not executed per Phase 04 boundaries ("Do not automatically push, merge or deploy without authorization").
- **External Email Provider Credentials:** Still unconfigured (documented in Phase 03 report; live email delivery reports `blocked_no_provider` in production).

---

## 12. Acceptance Criteria Status

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Audit every Express route and middleware | **PASS** | Section 3 complete inventory; 100% of controllers and routes audited |
| 2 | Centralized authentication, resource ownership verification, and deny-by-default authorization | **PASS** | Locked `/api/transactions/categorize-preview`, `/api/blockchain/verify-block/:blockNumber`, `/api/security/backup/validate`, `/api/demo/*`; closed IDORs in receipts, sandbox, CSV import, backup, and blockchain verification |
| 3 | Correct trusted-proxy configuration, CORS origin matching, and credential handling | **PASS** | `TRUST_PROXY_HOPS` + `resolveTrustedClientIp`, strict `isOriginAllowed` forbidding `*`, `http-security.test.ts` (4/4), `api-security.test.ts` |
| 4 | CSP, HSTS in production, secure headers, sensitive `Cache-Control`, request size limits, schema validation, safe error handling | **PASS** | `securityHeaders.ts`, `requestSafety.ts`, `apiSchemas.ts`, 256 KB default limit (`413` tested), 48 raw `err.message` 500 leaks scrubbed |
| 5 | Remove/isolate demo tampering endpoints from production | **PASS** | Isolated in `demoController.ts` mounted at `/api/demo` only outside production (unless `DEMO_MODE=true`), requiring `authenticate`; `404` verified in production |
| 6 | Audit public blockchain verification endpoints against financial data leakage | **PASS** | Tenant-scoped `/verify`, `/verify-tx/:id`, `/audit`, `/blocks`; authenticated non-PII `/verify-block/:blockNumber`; zero cross-tenant leakage verified |
| 7 | Verify against SQLi, XSS, IDOR, BOLA, mass assignment, malformed input, unauthorized access, and rate-limit bypass | **PASS** | All verified in `tests/integration/api-security.test.ts` (6/6) and `tests/unit/http-security.test.ts` (4/4) |
| 8 | Update OpenAPI 3.1 specification to match actual endpoint behavior | **PASS** | `server/openapi.ts` updated to `3.0.0-phase04` with Cookie/CSRF/Bearer schemes and 28+ verified endpoint paths |
| 9 | Full test & build verification passes; stop after audit and commit | **PASS** | **287/287** automated assertions pass; local commit only on `upgrade/04-api-security` |

---

## 13. Git Commit Hash

- **Baseline Commit:** `aaeeb97` (Phases 00–03 merged locally into `main`)
- **Branch:** `upgrade/04-api-security`
- **Commit Message:** `fix(security): harden API authorization and request boundaries` (exact commit hash reported immediately post-commit via `git rev-parse --short HEAD`)

---

## 14. Rollback Procedure

```bash
# Option A: Discard Phase 04 branch before merge (returns to Phase 03 main aaeeb97)
git checkout main
git branch -D upgrade/04-api-security

# Option B: Revert Phase 04 commit after merge
git revert <phase-04-commit-hash>
npm run build
```

---

## 15. Recommended Next Phase

**Stop and await explicit user review and approval of Phase 04.**

Upon approval, proceed to **Phase 05 — Privacy, KYC and Data Protection** (`upgrade/05-privacy-data-protection`):
- Audit all personal data, financial records, KYC documents, receipt images, logs, AI prompts, and exported files.
- Implement data minimization, remove unnecessary collection of Aadhaar/PAN/bank credentials, clearly label simulated KYC as demonstration-only (no regulated verification claims), encrypt sensitive fields at rest, implement private file access with expiring download authorization, enforce purpose-specific consent withdrawal, retention controls, complete account deletion, and honest legal/privacy copy review.
