# CipherLedger AI 3.0 — Phase 00 API Inventory

**Audit Date:** 2026-12-30  
**Baseline Commit:** `e8cd3ad` | **Branch:** `upgrade/phase-00-audit`  
**Total Server Endpoints Identified:** 103 HTTP handlers across `server.ts`, `api/index.ts`, and 14 routers in `server/routes/` + `server/openapi.ts`  
**API Contract Consistency:** Mixed — `server/routes/*` uses `sendSuccess`/`sendError` envelope (`{ success, data, ...data }`), while `server.ts` routes return inconsistent flat JSON objects (`{ error }` / `{ message }`). Unknown `/api/*` GET paths fall through to `index.html` (HTTP 200) instead of JSON 404.

---

## 1. Entrypoints, Diagnostics, Docs & Currency

| Method | Path(s) | File & Line | Auth | Rate Limit | Persistence | Status / Findings |
|---|---|---|---|---|---|---|
| `ALL` | `/api/index`, `/api/index.js` | `api/index.ts`, `server.ts:101` | Public | None | N/A | Serverless dispatch wrapper; exposes `aegis-finance-api` service string |
| `GET` | `/api/live`, `/api/health/live`, `/live` | `api/index.ts:18`, `server.ts:176` | Public | None | None | Working liveness probe; fast-path bypasses DB init |
| `GET` | `/api/ready`, `/api/health/ready`, `/ready` | `server.ts:186` | Public | None | PostgreSQL / SQLite | Working readiness probe; fails 503 if prod DB missing |
| `GET` | `/api/health`, `/health` | `server.ts:243` | Public | None | PostgreSQL / SQLite | Working; default fallback `migrationVersion: '004'` stale (`005` exists) |
| `GET` | `/api/docs`, `/api/docs/openapi.json` | `server/openapi.ts:716, 721` | Public | None | Static | Loads Swagger UI from `unpkg.com` without SRI; OpenAPI spec omits ~50 endpoints |
| `GET` | `/api/exchange-rates`, `/exchange-rates` | `server.ts:296` | Public | None | In-memory cache (10m) | Live `open.er-api.com` with hardcoded Aug 2026 fallback (`AegisFinance Cached Baseline`) |
| `ALL` | `/api/currency/convert`, `/currency/convert` | `server.ts:305` | Public | None | In-memory cache | Uses `currencyService.convert`; floating-point math |

---

## 2. Authentication, Sessions & MFA (`server.ts`)

| Method | Path(s) | Line | Auth | Rate Limit | Persistence | Status / Findings |
|---|---|---|---|---|---|---|
| `POST` | `/api/auth/register` (+ aliases `/api/register`, `/auth/register`, `/register`) | `server.ts:554` | Public | In-mem `authRateLimiter` (6/min) | PostgreSQL tx + memory | **CRITICAL (`SEC-C03`):** Returns `verificationToken` in JSON; spoofable IP rate limit |
| `POST` | `/api/auth/login` (+ aliases `/api/login`, `/auth/login`, `/login`) | `server.ts:768` | Public | In-mem `authRateLimiter` (6/min) | PostgreSQL + memory | Working locally; self-heals missing profile; in-mem rate limit |
| `POST` | `/api/auth/mfa/challenge` | `server.ts:956` | MFA Ticket | In-mem `mfaRateLimiter` (5/min) | PostgreSQL + memory | Non-constant-time TOTP, no OTP replay protection |
| `POST` | `/api/auth/demo-session` | `server.ts:1098` | Public | None | Memory only (`db.sessions`) | Blocked in prod unless `DEMO_MODE=true`; `seedDemoAccount()` wipes all memory maps |
| `POST` | `/api/auth/logout` (+ aliases) | `server.ts:1171` | Optional token | None | PostgreSQL (`revoked_tokens`, `sessions`) | Working for current token |
| `GET` | `/api/auth/me` (+ aliases) | `server.ts:1201` | `authenticate` | None | PostgreSQL + memory | Working; heals missing profile |
| `POST` | `/api/auth/password/change` | `server.ts:1264` | `authenticate` | None | **Memory only** | **CRITICAL (`SEC-C07`):** Never persists new password hash or revocations to PostgreSQL |
| `POST` | `/api/auth/forgot-password` | `server.ts:1309` | Public | PostgreSQL `checkRateLimit` (4/5m) | PostgreSQL + memory | **CRITICAL (`SEC-C02`):** Returns `resetToken` in JSON + account enumeration |
| `POST` | `/api/auth/reset-password` | `server.ts:1359` | Reset token | None | PostgreSQL + memory | Does not add active session tokens to `revoked_tokens` (`SEC-C07`) |
| `POST` | `/api/auth/verify-email` | `server.ts:1423` | Verify token | None | PostgreSQL + memory | Functional, but token was leaked on register/resend |
| `POST` | `/api/auth/resend-verification` | `server.ts:1472` | `authenticate` | None | PostgreSQL + memory | **CRITICAL (`SEC-C03`):** Returns `verificationToken` in JSON; no rate limit |
| `POST` | `/api/security/mfa/setup` | `server.ts:1502` | `authenticate` | None | **Memory only** (`pendingMfaSecret`) | Breaks across Vercel serverless instances; issuer still `AegisFinance` |
| `POST` | `/api/security/mfa/verify` | `server.ts:1527` | `authenticate` | In-mem `mfaRateLimiter` | **Memory + SQLite only** | **CRITICAL (`SEC-C09`, `SEC-C07`):** Accepts `secret` from `req.body`; never writes to PostgreSQL |
| `POST` | `/api/security/mfa/disable` | `server.ts:1590` | `authenticate` | None | **Memory + SQLite only** | **CRITICAL (`SEC-C07`):** Never persists MFA disable to PostgreSQL |
| `GET` | `/api/security/sessions` | `server.ts:1914` | `authenticate` | None | Memory only (`db.sessions`) | Does not query PostgreSQL `sessions` table |
| `DELETE` | `/api/security/sessions/:id` | `server.ts:1924` | `authenticate` | None | **Memory only** | **CRITICAL (`SEC-C07`):** Does not revoke token in PostgreSQL; HMAC auto-recreates session |
| `POST` | `/api/security/sessions/revoke-all` | `server.ts:1949` | `authenticate` | None | **Memory only** | **CRITICAL (`SEC-C07`):** Remote tokens remain valid across requests/cold starts |
| `PATCH` | `/api/security/session-timeout` | `server.ts:1971` | `authenticate` | None | **Memory only** | Lost on restart; no min/max bounds validation on `timeoutMinutes` |
| `DELETE` | `/api/account/delete` | `server.ts:2588` | `authenticate` | None | **SQLite + Memory only** | **CRITICAL (`SEC-C07`):** Never deletes user from PostgreSQL! |

---

## 3. Core Financial Domain Routers (`server/routes/*` — All Mounted with `authenticate`)

| Router & Prefix | Method & Subpath | Persistence | Tenant Isolation | Known Issues |
|---|---|---|---|---|
| `accountsRoutes.ts` (`/api/accounts`) | `GET /`, `POST /`, `GET /:id`, `PUT /:id`, `PATCH /:id`, `PATCH /:id/status`, `DELETE /:id`, `GET /:id/transactions` | PostgreSQL + memory fallback | Pre-checked; SQL `deleteAccount(id)` omits `user_id` | 0-row fallback to memory; `GET /:id/transactions` reads memory only; `DOUBLE PRECISION` |
| `transactionsRoutes.ts` (`/api/transactions`) | `POST /categorize-preview` (also mounted unauthenticated at `server.ts:523`), `GET /`, `GET /:id`, `POST /`, `PATCH /:id`, `PUT /:id`, `DELETE /:id`, `POST /import` | PostgreSQL + memory fallback | **CRITICAL IDOR (`SEC-C04`)** on `POST /` `accountId` fallback and `POST /import` | `PATCH`/`DELETE` non-atomic; no `FOR UPDATE` locks; credit card `available_balance` overwritten; `/import` swallows DB errors |
| `budgetsRoutes.ts` (`/api/budgets`) | `GET /`, `GET /:id`, `POST /`, `PATCH /:id`, `PUT /:id`, `DELETE /:id` | PostgreSQL + memory fallback | Pre-checked; SQL `deleteBudget(id)` omits `user_id` | `computeBudgetProgress` reads memory transactions; object vs array mismatch on `categoryBudgets` |
| `goalsRoutes.ts` (`/api/goals`) | `GET /`, `GET /:id`, `POST /`, `PUT /:id`, `PATCH /:id`, `DELETE /:id`, `POST /:id/contribute` | PostgreSQL + memory fallback | Pre-checked | `contribute` catches & swallows `createTransactionAtomic` error; goal update + tx not in single DB transaction |
| `billsRoutes.ts` (`/api/bills`) | `GET /`, `GET /:id`, `POST /`, `PUT /:id`, `PATCH /:id`, `POST /:id/pay`, `DELETE /:id` | PostgreSQL + memory fallback | Pre-checked | **BUG:** Omitted `accountId` reads raw snake_case row → `NaN` balance; no guard against double-paying `PAID` bill; swallows atomic errors |
| `subscriptionsRoutes.ts` (`/api/subscriptions`) | `GET /`, `GET /:id`, `POST /`, `PUT /:id`, `PATCH /:id`, `PATCH /:id/status`, `DELETE /:id` | PostgreSQL + memory fallback | Pre-checked | 0-row fallback to memory; `DOUBLE PRECISION`; SQL `deleteSubscription(id)` omits `user_id` |
| `loansRoutes.ts` (`/api/loans`) | `GET /`, `GET /:id`, `POST /`, `PUT /:id`, `PATCH /:id`, `POST /:id/payment`, `DELETE /:id` | PostgreSQL + memory fallback | Pre-checked | **FABRICATED DTI** (`monthlyIncome = 120000` hardcoded); `0%` APR → `NaN` EMI; omitted `accountId` → `NaN` balance; `payLoanEmiAtomic` never updates `status='CLOSED'` |
| `receiptsRoutes.ts` (`/api/receipts`) | `GET /`, `POST /`, `GET /:id`, `PUT /:id`, `POST /:id/link`, `POST /:id/unlink`, `POST /:id/reprocess`, `DELETE /:id` | **Memory + SQLite ONLY** | **CRITICAL IDOR (`SEC-C04`)** on `POST /:id/link` `accountId` | Never writes to PostgreSQL; unvalidated base64 truncated at 500k chars; `unlink`/`reprocess` don't even sync SQLite |
| `importRoutes.ts` (`/api/import`) | `POST /csv-preview`, `POST /csv-confirm` | **Memory + SQLite ONLY** | Checked (`targetAccount.userId !== userId`) | Never writes to PostgreSQL; no upload rate limiter; no row-count cap |
| `sandboxRoutes.ts` (`/api/sandbox`) | `GET /providers`, `POST /connect`, `GET /sync/:providerId`, `POST /import` | **Memory + SQLite ONLY** | **CRITICAL IDOR (`SEC-C04`)** on `POST /import` `accountId` | Hardcoded `'2026-08-01'`–`'2026-08-31'` sync range; never writes to PostgreSQL |
| `calendarRoutes.ts` (`/api/calendar`) | `GET /events`, `GET /export-ics` | Memory only | Scoped by `userId` | **FABRICATED EVENT:** Hardcodes ₹95,000 salary event for every user; defaults `month='2026-08'`; unescaped ICS CRLF |
| `notificationsRoutes.ts` (`/api/notifications`) | `GET /`, `PATCH /:id/read`, `POST /mark-all-read`, `DELETE /:id`, `POST /dispatch-simulated` | **Memory + SQLite ONLY** | Scoped by `userId` | Never writes to PostgreSQL; simulated dispatch open in production |
| `kycRoutes.ts` (`/api/kyc`) | `GET /status`, `GET /`, `POST /submit`, `PATCH /`, `POST /review`, `POST /reset` | PostgreSQL + memory | Role check (`ADMIN`) on `/review`; self-approval blocked | Plaintext `documentNumber` stored & returned (`SEC-H09`); unvalidated `documentImageUri`; `/reset` open to all users in prod |

---

## 4. Dashboard, AI/ML, Reports, Audit Ledger, Privacy, Backup & Demo (`server.ts`)

| Method | Path | Line | Auth | Persistence | Status / Findings |
|---|---|---|---|---|---|
| `PATCH` | `/api/profile/onboarding` | `1629` | `authenticate` | **Memory only** | Never persists to PostgreSQL |
| `GET` | `/api/dashboard` | `1646` | `authenticate` | Memory (`db.getDashboardSummary`) | Hardcoded `currentMonth = '2026-08'` and `monthKeys` (`2026-03`–`2026-08`); default budget `85000` fabricated if none exists |
| `GET` | `/api/insights` | `1656` | `authenticate` | Memory (`db.insights`) | Only populated for demo user; empty for real users |
| `GET` | `/api/anomalies` | `1662` | `authenticate` | Computed from memory txs | Deterministic Z-score/MAD detection |
| `POST` | `/api/anomalies/:id/action` | `1669` | `authenticate` | **No-op** | Returns 200 without saving status or recording feedback |
| `GET` | `/api/forecast` | `1674` | `authenticate` | Computed from memory txs | Multi-horizon linear regression forecast |
| `POST` | `/api/what-if/simulate` | `1682` | `authenticate` | Computed from memory state | Stateless scenario simulation |
| `GET` | `/api/ai/budget-recommendations` | `1707` | `authenticate` | Computed from memory state | Deterministic heuristic recommendations |
| `GET` | `/api/ai/goal-recommendations` | `1717` | `authenticate` | Computed from memory state | Deterministic heuristic recommendations |
| `GET` | `/api/ai/test-suite` | `1727` | `authenticate` | In-memory synthetic bench | Runs internal AI test harness |
| `POST` | `/api/chat` | `1746` | `authenticate` | Stateless (in-mem rate limit) | **HIGH (`SEC-H08`):** Sends unredacted PII/balances to Gemini ignoring `aiPersonalizationConsent` |
| `POST` | `/api/receipt/scan` | `1788` | `authenticate` | Stateless (in-mem rate limit) | **HIGH (`SEC-H08`):** Sends raw receipt image/text to Gemini; fabricates ₹450 Cafe Coffee Day fallback |
| `POST` | `/api/voice/parse` | `1809` | `authenticate` | Stateless (no rate limit) | **HIGH (`SEC-H08`):** Prompt injection via raw transcript; fabricates `amount=250` fallback |
| `GET` | `/api/cashflow/forecast` | `1823` | `authenticate` | Computed from memory state | Uses `2026-08-30` fallback due dates |
| `GET`, `POST`, `POST /:id/action` | `/api/recurring` | `1838-1887` | `authenticate` | **Memory only** (`db.recurring`) | Parallel legacy system separate from `/api/subscriptions`; lost on restart |
| `GET` | `/api/ai/model-metrics` | `1889` | `authenticate` | Computed from memory txs | Synthetic accuracy metrics |
| `POST` | `/api/ai/feedback/category`, `/anomaly` | `1896, 1905` | `authenticate` | **Memory only** (`categoryFeedbackStore`) | Global array across all tenants (cross-tenant feedback bleed!); never persisted to DB |
| `GET` | `/api/reports/monthly` | `1988` | `authenticate` | Memory (`db.transactions`) | Defaults `month='2026-08'`; hardcodes `blockHeight: 42` |
| `GET` | `/api/blockchain/audit`, `/blocks`, `/status` | `2048-2088` | `authenticate` | Memory (`blockchainAdapter`) | **CRITICAL (`SEC-C05`):** Returns cross-tenant ledger blocks/records; labels local chain as Fabric/Raft |
| `POST` | `/api/blockchain/verify-chain` | `2090` | `authenticate` | Memory (`blockchainAdapter`) | **FAILING** in `test:crud` on multi-run PostgreSQL due to block-number race/collision |
| `POST` / `GET` | `/api/blockchain/verify`, `/verify-tx/:id` | `2208, 2241` | `authenticate` | Memory (`db.transactions`) | **CRITICAL IDOR (`SEC-C05`):** No `tx.userId === req.userId` check; leaks victim `canonicalPayload` |
| `GET` | `/api/blockchain/verify-block/:blockNumber` | `2265` | **NONE** | Memory (`blockchainAdapter`) | Unauthenticated; claims `"3 peer signatures valid"` without verifying any signature |
| `POST` | `/api/demo/simulate-tamper`, `/reset-tamper`, `/reset` | `2099, 2158, 2637` | **NONE** | Memory + SQLite | **HIGH (`SEC-H10`):** Unauthenticated; fail-open env check; wipes all memory maps |
| `GET` | `/api/security/logs` | `2192` | `authenticate` | Memory (`db.auditEvents`) | Fabricates default IP `'192.168.1.42 (TLS 1.3)'`; does not read PostgreSQL `audit_events` |
| `GET`, `PATCH` | `/api/privacy` | `2271, 2277` | `authenticate` | **Memory only** | Never persists consent updates to PostgreSQL |
| `GET` | `/api/security` | `2301` | `authenticate` | Memory only | Hardcodes `passwordAgeDays: 30`, fake `192.168.1.42`; **mismatched with client `/api/security/overview`** |
| `POST` | `/api/security/backup/export`, `/validate`, `/restore` | `2328-2553` | `authenticate` (EXCEPT `/validate`!) | Memory + SQLite | **CRITICAL (`SEC-C06`):** `/validate` unauthenticated; hardcoded default key; `/restore` accepts unsigned base64 & skips PostgreSQL |
| `GET` | `/api/export/data` | `2555` | `authenticate` | Memory only | Exports plaintext JSON (UI Settings falsely labels it "Encrypted JSON Backup") |

---

## 5. Broken / Unmatched Client API Calls (`src/lib/api.ts`)

| Client Method | Target Endpoint | Backend Status | Observed Live Effect |
|---|---|---|---|
| `api.getSecurity()` / `api.getSecurityOverview()` | `GET /api/security/overview` | **404 (Missing — server defines `/api/security`)** | Express `*` returns `200 OK` `index.html`; crashes `res.json()` with `SyntaxError: Unexpected token '<'` in live Chrome |
| `api.toggleMfa()` | `POST /api/auth/mfa/toggle` | **404 (Missing)** | Dead method; Settings view instead flips client-only React boolean without calling API |
| `api.triggerTamperTest()` | `POST /api/blockchain/tamper-test` | **404 (Missing)** | Dead method; server only exposes `/api/demo/simulate-tamper` |
