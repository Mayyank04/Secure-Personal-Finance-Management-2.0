# Phase 01 — Architecture Decision Records & Compatibility Risks

**Project:** CipherLedger AI 3.0  
**Phase:** Phase 01 — Engineering Foundation Refactor  
**Branch:** `upgrade/phase-01-foundation`  
**Baseline Commit:** `bbe627f`  
**Date:** 2026-12-30

---

## ADR-001: Incremental Layered Decomposition of `server.ts`

### Context
At Phase 00 baseline, `server.ts` spanned 2,737 lines combining environment loading, CORS/security headers, HMAC token issuance/verification, authentication middleware, health probes, auth/MFA lifecycle, dashboard/AI/forecasting/chat/receipt/voice handlers, blockchain audit/tamper simulation, encrypted backups, and Vite/static hosting. This violated separation of concerns, hindered unit testing, and made security changes error-prone.

### Decision
Decompose `server.ts` incrementally into explicit backend layers while preserving `server.ts` as a thin composition root (~207 lines) that keeps all existing module exports (`app`, `initDb`, `startServer`, `getSessionSecret`, `default`) intact:

| Layer | Directory / File | Responsibility |
|---|---|---|
| Configuration | `server/config/env.ts` | Zod-validated environment schema (`development`, `test`, `production`), production safety checks, and secret-free safe summary |
| Core Primitives | `server/core/errors.ts`, `server/core/http.ts`, `server/core/logger.ts` | Typed `AppError` hierarchy, standardized response/error envelope helpers, structured JSON logger with recursive redaction |
| Middleware | `server/middleware/correlationId.ts`, `securityHeaders.ts`, `authenticate.ts`, `validate.ts`, `errorHandler.ts` | Request correlation (`X-Request-Id`), IP extraction, Vercel body normalization, CORS/headers, auth/HMAC verification, Zod validation, JSON 404 for `/api/*`, centralized error handling |
| Validation | `server/validation/authSchemas.ts` | Reusable Zod schemas for request payload validation |
| Repositories | `server/repositories/authRepository.ts` | Data-access abstraction over PostgreSQL/SQLite adapters and in-memory cache for users, profiles, and sessions |
| Services | `server/services/healthService.ts`, `server/services/authService.ts` | Business logic for liveness/readiness/health probes, email normalization, profile defaults, and user DTO projection |
| Controllers | `server/controllers/healthController.ts`, `authController.ts`, `dashboardAiController.ts`, `blockchainSecurityController.ts` | Express routers grouped by bounded domain responsibility |

### Compatibility Notes
- `server/apiResponse.ts` re-exports all helpers from `server/core/http.ts` so all 13 existing domain routers (`server/routes/*`) continue working without breaking edits.
- Existing API endpoint paths, HTTP status codes, and machine-readable error codes (`MISSING_REQUIRED_FIELDS`, `INVALID_EMAIL`, `WEAK_PASSWORD`, `DUPLICATE_EMAIL`, `INVALID_CREDENTIALS`, `DATABASE_QUERY_ERROR`, `MISSING_SESSION_SECRET`, etc.) are preserved verbatim.
- Added `/api/security/overview` as an alias alongside `/api/security` to resolve the broken frontend security overview contract identified in Phase 00 without breaking callers of `/api/security`.

---

## ADR-002: Separated Frontend (`dist/client`) and Backend (`dist/server`) Build Artifacts (`SEC-C01`)

### Context
Phase 00 identified a Critical exposure (`SEC-C01`): `vite build` and `esbuild server.ts` both wrote into `dist/`, and `vercel.json` published `outputDirectory: "dist"`. Consequently, `dist/server.cjs` and `dist/server.cjs.map` were served publicly as static assets on Vercel.

### Decision
1. Configure `vite.config.ts` with `build.outDir = 'dist/client'`, `emptyOutDir: true`, and `sourcemap: false`.
2. Split `package.json` build scripts:
   - `build:client`: `vite build` → `dist/client/`
   - `build:server`: `esbuild server.ts ... --outfile=dist/server/index.cjs` → `dist/server/`
   - `build`: `npm run clean && npm run build:client && npm run build:server`
   - `start`: `node dist/server/index.cjs`
3. Update `vercel.json` to `"buildCommand": "npm run build:client"` and `"outputDirectory": "dist/client"` (Vercel compiles `api/index.ts` separately as a serverless function and never places server bundles or `.map` files in the static output directory).
4. Update `server.ts` production static serving to `path.join(process.cwd(), 'dist', 'client')` with `{ dotfiles: 'ignore' }`.
5. Enforce an automated artifact-isolation check in `tests/integration/api-smoke.test.ts`, `tests/e2e/smoke.spec.ts`, and `.github/workflows/ci.yml`.

### Compatibility Risks
- Any external deployment script or Dockerfile previously executing `node dist/server.cjs` must switch to `npm start` or `node dist/server/index.cjs`.
- Any external host serving static files from `dist/` must serve `dist/client/`.

---

## ADR-003: Strict TypeScript, ESLint v10 Flat Config, Prettier & Canonical `npm` Lockfile

### Context
Phase 00 revealed `tsconfig.json` lacked `"strict": true`, `@types/react` was absent, `eslint` and `prettier` were unconfigured, and both `package-lock.json` and a stale `bun.lock` existed.

### Decision
1. Standardize on **`npm` + `package-lock.json`** as the single canonical package manager and lockfile; remove `bun.lock`; declare `"engines": { "node": ">=20.0.0", "npm": ">=10.0.0" }`.
2. Enable `"strict": true`, `"forceConsistentCasingInFileNames": true`, and `"noFallthroughCasesInSwitch": true` in `tsconfig.json` and fix all strict compiler errors across frontend and backend (which also surfaced and fixed 5 real runtime defects in `App.tsx`, `LandingPage.tsx`, `GlobalQuickActionMenu.tsx`, `receiptsRoutes.ts`, and DB profile mappers).
3. Introduce ESLint flat config (`eslint.config.js`) with **error-level strictness** (`no-explicit-any`, `no-unused-vars`, `prefer-const`, `react-hooks/rules-of-hooks`) on all Phase 01 foundation files and **warning-level migration visibility** for legacy `any` usage in untouched Phase 02–06 files.
4. Introduce `.prettierrc.json` and `.prettierignore`, scoped via `format` / `format:check` scripts to the foundation and configuration surface so untouched legacy UI/domain modules do not generate massive formatting churn prior to their respective phases.

---

## ADR-004: Observability, Correlation IDs & Environment Isolation

### Decision
- Every HTTP request receives a validated or freshly generated UUID v4 `X-Request-Id` (`server/middleware/correlationId.ts` and `api/index.ts`). Malformed incoming IDs are discarded to prevent log/header injection.
- `server/core/logger.ts` emits single-line structured JSON logs and recursively redacts sensitive keys (`password`, `secret`, `token`, `authorization`, `cookie`, `apiKey`, `salt`, `hash`, `mfaSecret`, `recoveryCodes`, `databaseUrl`, etc.) and embedded PostgreSQL/Bearer/query credentials.
- `server.ts` skips loading `.env` automatically when `NODE_ENV=test` so automated unit and CI runs never inherit local developer `.env` credentials by accident. `.env.test.example` documents an isolated test configuration.
- `server/middleware/securityHeaders.ts` fixes wildcard CORS origin matching to enforce exact protocol matching and dot-boundary subdomain checks (rejecting `http://` downgrade and dotless suffix lookalikes), adds `Strict-Transport-Security` in production, and removes deprecated `X-XSS-Protection`.

---

## Compatibility Risk Register

| Risk ID | Risk Description | Severity | Mitigation |
|---|---|---|---|
| `COMP-01` | Legacy callers reading `res.body.error` as a plain string vs structured `{ code, message }` envelope | Medium | Preserved legacy string `error` field on existing auth routes tested by baseline acceptance suites while applying the structured `sendError` envelope (`{ success: false, code, error: { code, message }, message, correlationId, timestamp }`) on centralized 404/400/500 error handlers and Zod-validated routes. Full convergence across all legacy routes is scheduled alongside Phase 02 auth hardening. |
| `COMP-02` | Start command path changed from `dist/server.cjs` to `dist/server/index.cjs` | Low | Updated `package.json` `start` script and Playwright `webServer.command`. Documented in Phase 01 report and ADR-002. |
| `COMP-03` | `server/db.ts` and domain routers still use dual memory-cache + database hydration | High (Deferred) | Intentionally preserved in Phase 01 to avoid regressions across the 13 domain routers. Scheduled for architectural replacement with DB-authoritative repositories in Phase 03. |
| `COMP-04` | Legacy `any` annotations remain in untouched domain routers and UI views (ESLint warnings) | Low | Kept at warning severity outside Phase 01 files so CI enforces zero errors now while Phase 02–06 refactor each untouched slice to strict error-free typing. |
| `COMP-05` | Multi-run `blockchain_blocks` PK reuse if the same PostgreSQL DB is reused across repeated demo-seed runs | Medium (Deferred) | Confirmed clean 79/79 pass on a fresh disposable PostgreSQL DB. Durable DB-backed block height allocation is scheduled for Phase 03 / Phase 05. |
| `COMP-06` | `npm audit` baseline reports 19 total vulnerabilities (9 prod, 10 dev, including `vite`, `ws`, `proxy-addr`) | High (Deferred) | Avoided speculative major upgrades during Phase 01 foundation refactor to prevent Vite/Tailwind/React 19 breakage. Dependency remediation is scheduled for Phase 02 security hardening. |
