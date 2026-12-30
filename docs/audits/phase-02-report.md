# Phase 02 Audit Report — Database Integrity, Exact Monetary Storage & Durable Persistence

## 1. Phase Number and Objective

- **Phase:** Phase 02 — Database Integrity and Migrations
- **Objective:** Audit `server/db/`, `server/database.ts`, `server/storage.ts`, PostgreSQL and SQLite adapters, migrations, and every database write path; replace floating-point monetary storage (`DOUBLE PRECISION`) with exact fixed-scale monetary storage (`NUMERIC(18,2)` and `NUMERIC(7,4)` + integer minor-unit arithmetic) verified by a tested legacy migration and reconciliation report; enforce foreign keys, composite tenant-ownership constraints, monetary/currency `CHECK` constraints, PostgreSQL Row-Level Security (RLS), least-privilege database roles, `SELECT ... FOR UPDATE` atomic transaction boundaries, optimistic concurrency versions, durable idempotency keys, composite query indexes, SQL-level pagination, Vercel-tuned connection pooling, advisory-locked checksummed migrations, and verified backup/restore/reconciliation tooling; enforce production fail-closed behavior when `DATABASE_URL` is missing; and audit in-memory caches and write-through persistence for multi-instance consistency.

---

## 2. Baseline Commit and Branch

- **Baseline Commit:** `7278624` (`refactor(core): establish production engineering foundation`)
- **Upstream Main Reference:** `e8cd3ad` (untouched per authorization)
- **Active Upgrade Branch:** `upgrade/02-database-integrity`
- **Host Verification Environment:** macOS `arm64` (Apple M4, 16 GB RAM), Node.js `v26.15.0`, npm `11.21.3`, local PostgreSQL `14.20` (all tests ran on fresh disposable local PostgreSQL databases dropped immediately afterward; remote/production databases were never touched)

---

## 3. Initial Findings

Inspection of the Phase 01 baseline (`7278624`) across `server/db/`, `server/database.ts`, `server/storage.ts`, and `server/routes/*` uncovered the following defects and architectural gaps:

1. **Floating-Point Monetary Storage (`DOUBLE PRECISION`):** All 17 monetary columns across 9 PostgreSQL tables (`accounts`, `transactions`, `budgets`, `goals`, `goal_contributions`, `bills`, `subscriptions`, `loans`, `receipts`) and `loans.interest_rate` used IEEE-754 `DOUBLE PRECISION`, risking rounding drift and reconciliation discrepancies.
2. **Silent Data-Corruption Bugs in Bill & Loan Payment Routes (`billsRoutes.ts`, `loansRoutes.ts`):** Both `POST /api/bills/:id/pay` and `POST /api/loans/:id/payment` read raw PostgreSQL `SELECT * FROM accounts` rows (snake_case `current_balance`) and cast them directly to camelCase `FinancialAccount` (`currentBalance === undefined`), producing `NaN` balances while `.catch(...)` swallowed the PostgreSQL error and returned HTTP `200`.
3. **Cross-Tenant Account Reference IDOR & Non-Atomic Balance Mutations (`transactionsRoutes.ts`):** `POST /api/transactions` fell back to in-memory `db.accounts.get(accountId)` without validating `userId`; `PATCH /api/transactions/:id` and `DELETE /api/transactions/:id` mutated transactions and account balances across separate non-atomic queries, leaving balances inconsistent on partial failure or race conditions.
4. **Lost Updates Under Concurrent Writes (`server/db/postgres.ts`):** `createTransactionAtomic` and `payBillAtomic` overwrote `accounts.current_balance` with stale pre-computed JS values without `SELECT ... FOR UPDATE`, allowing simultaneous debits to overwrite each other, and did not compute credit-card `available_balance = credit_limit - current_balance` accurately.
5. **Non-Atomic Goal Contributions & Missing `goal_contributions` Persistence (`goalsRoutes.ts`):** `POST /api/goals/:id/contribute` updated goals, accounts, and transactions in separate calls without persisting `goal_contributions` rows atomically.
6. **Missing Database Integrity Guardrails:** No composite `(id, user_id)` ownership foreign keys on child financial tables, no `CHECK` constraints for positive amounts or ISO-4217 currency codes, no PostgreSQL Row-Level Security (RLS) policies, no least-privilege database role definitions, no durable `idempotency_keys` table, and no `pg_advisory_lock` or migration checksums in `runPostgresMigrations`.
7. **In-Memory Pagination & Missing Composite Indexes:** `GET /api/transactions` loaded all user transactions into memory before filtering/sorting/slicing.
8. **Notification & Receipt Persistence Gaps (`notificationsRoutes.ts`, `receiptsRoutes.ts`):** Receipts and notification reads/mutations relied primarily on in-memory `db` maps rather than durable adapter queries.
9. **Multi-Instance Cache Consistency & Legacy Storage Audit:**
   - `server/storage.ts` (legacy JSON file storage) was verified dead (`0` imports across the codebase) and marked `@deprecated`.
   - `server/db/sqlite.ts` ignored `process.env.SQLITE_STORAGE_DIR` and copied `./data/aegis_finance.sqlite` into isolated test runs.
   - `server/db.ts` still acts as an in-memory read cache hydrated on startup/cold-start for dashboard/AI modules; write paths in accounts, transactions, bills, loans, goals, notifications, receipts, and idempotency now persist authoritatively to PostgreSQL first before synchronizing the local cache.
   - `PostgresAdapter.syncFromMemoryDb` previously logged duplicate email unique-constraint warnings when re-syncing demo users during acceptance runs.
10. **Missing Backup, Restore, and Reconciliation Procedures:** No logical snapshot export, SHA-256 manifest verification, transactional restore, or monetary reconciliation CLI existed.

---

## 4. Files Changed

### Created Files
- `server/core/money.ts` — Exact minor-unit (scale `100`) arithmetic helpers (`toMinorUnits`, `fromMinorUnits`, `roundMoney`, `formatMoneyDecimal`, `addMoney`, `subtractMoney`, `sumMoney`, `normalizeCurrency`, `computeTransactionBalanceDelta`, `ISO_4217_CURRENCIES`)
- `server/db/migrations/003_revoked_tokens.sql` — Standalone SQL artifact matching embedded migration `003`
- `server/db/migrations/004_auth_security_hardening.sql` — Standalone SQL artifact matching embedded migration `004`
- `server/db/migrations/006_exact_monetary_numeric_and_constraints.sql` — Converts 17 monetary columns to `NUMERIC(18,2)` and `interest_rate` to `NUMERIC(7,4)`, adds `version` columns, sanitizes legacy references, adds composite ownership FKs, `CHECK` constraints, and 6 composite indexes
- `server/db/migrations/007_idempotency_and_rls.sql` — Creates `idempotency_keys` table and enables PostgreSQL RLS policies across all 18 tenant-scoped tables
- `server/db/roles/least_privilege_roles.sql` — SQL provisioning script for `cipherledger_app` (`NOSUPERUSER NOBYPASSRLS`, DML-only) and `cipherledger_migrator`
- `docs/database/least-privilege-roles.md` — Operational guide for PostgreSQL least-privilege role setup, Vercel pooler compatibility, and `withTenantContext()` enforcement
- `server/db/backupRestore.ts` — `READ ONLY REPEATABLE READ` logical backup exporter, SHA-256 manifest verifier, ACID restore engine, monetary/RLS/cross-tenant reconciliation verifier, and CLI entrypoint
- `server/middleware/idempotency.ts` — Durable `Idempotency-Key` / `X-Idempotency-Key` middleware with SHA-256 payload fingerprinting, `409` conflict handling, and `Idempotent-Replayed: true` replay headers
- `tests/unit/money.test.ts` — Unit tests for exact minor-unit rounding, string parsing, currency validation, and balance delta rules
- `tests/integration/database-integrity.test.ts` — End-to-end PostgreSQL integration suite covering v005→v007 migration reconciliation, 4x concurrent advisory-locked migrations, `CHECK` & composite ownership FKs, live `NOBYPASSRLS` RLS enforcement, 10x concurrent debits, sequential & concurrent idempotency, ACID rollback, SQL pagination, backup/restore/rehydration, and production fail-closed checks
- `docs/audits/phase-02-report.md` — This audit report

### Modified Files
- `server/db/migrations/index.ts` — Embedded migrations `006` and `007`, exported `LATEST_MIGRATION_VERSION = '007'`, `MIGRATION_ADVISORY_LOCK_KEY = 7248192043`, SHA-256 migration checksums, and `pg_advisory_lock`/`pg_advisory_unlock` serialization with `maxVersion` support
- `server/db/types.ts` — Extended `IDatabaseAdapter` with `withTenantContext`, `getAccountsForUser`, `queryTransactionsPaginated`, `getReceiptsForUser`, `getNotificationsForUser`, `saveReceipt`, `saveNotification`, `markNotificationRead`, `markAllNotificationsRead`, `deleteAccountAtomic`, `contributeGoalAtomic`, and idempotency key lifecycle methods
- `server/db/postgres.ts` — Vercel-tuned `pg.Pool` (`max: 3` on Vercel, `idleTimeoutMillis: 10000`, `allowExitOnIdle: true`, `statement_timeout: 15000`); `withTenantContext` (`set_config('app.current_user_id', ..., true)`); `SELECT ... FOR UPDATE` row-locked atomic mutations (`createTransactionAtomic`, `updateTransactionAtomic`, `deleteTransactionAtomic`, `payBillAtomic`, `payLoanEmiAtomic`, `contributeGoalAtomic`, `deleteAccountAtomic`); sorted lock acquisition order on cross-account moves; SQL-level `queryTransactionsPaginated`; durable idempotency storage; FK-safe deletion order in `deleteUserAccountPermanently`; `ON CONFLICT DO NOTHING` in `syncFromMemoryDb`
- `server/db/sqlite.ts` — Implemented matching `IDatabaseAdapter` methods and `idempotency_keys` table; honored `process.env.SQLITE_STORAGE_DIR` for isolated local tests
- `server/database.ts` — Enforced strict production fail-closed guard refusing SQLite initialization or fallback when `NODE_ENV=production` or `VERCEL` is set
- `server.ts` — Enforced strict production fail-closed check during `initDb()` (no silent SQLite/demo fallback)
- `server/routes/transactionsRoutes.ts` — Wired SQL-level `queryTransactionsPaginated` on `GET /`, `idempotencyMiddleware` on `POST /`, closed cross-tenant `accountId` IDOR fallback, replaced non-atomic `PATCH`/`DELETE` writes with `updateTransactionAtomic` & `deleteTransactionAtomic`
- `server/routes/billsRoutes.ts` — Wired `idempotencyMiddleware` on `POST /:id/pay`, fixed raw snake_case account lookup via `adapter.getAccountsForUser`, removed swallowed `.catch()` error handlers, added `409 BILL_ALREADY_PAID` guard
- `server/routes/loansRoutes.ts` — Wired `idempotencyMiddleware` on `POST /:id/payment`, fixed raw snake_case account lookup via `adapter.getAccountsForUser`, removed swallowed `.catch()` error handlers
- `server/routes/goalsRoutes.ts` — Wired `idempotencyMiddleware` on `POST /:id/contribute` and replaced split writes with `contributeGoalAtomic`
- `server/routes/accountsRoutes.ts` — Added ISO-4217 currency validation and switched account deletion to `deleteAccountAtomic`
- `server/routes/notificationsRoutes.ts` & `server/routes/receiptsRoutes.ts` — Persisted reads/writes through `getDatabaseAdapter()`
- `server/services/healthService.ts` — Updated version label (`3.0.0-phase02`) and exposed `LATEST_MIGRATION_VERSION`
- `server/production_postgres_integration_test.ts` — Asserted `LATEST_MIGRATION_VERSION` dynamically
- `server/storage.ts` — Annotated dead legacy file storage as `@deprecated`
- `server/types.ts` — Added optional `severity?: string` and `relatedRecordId?: string` to `NotificationItem`
- `package.json` — Bumped version to `3.0.0-phase02`; added `test:db-integrity`, `db:backup`, `db:restore`, `db:reconcile` scripts; added `server/db/backupRestore.ts` and `server/db/migrations/index.ts` to Prettier targets
- `eslint.config.js` — Included `server/db/backupRestore.ts` and `server/db/migrations/index.ts` in strict ESLint foundation enforcement
- `.github/workflows/ci.yml` — Added `npm run test:db-integrity` to the PostgreSQL CI verification pipeline

---

## 5. Implementation Details

- **Exact Monetary Representation:** All financial calculations convert inputs to integer minor units (`scale = 100`, e.g., paise/cents) via `server/core/money.ts` before addition/subtraction and serialize exact decimal strings (`"1234.56"`) to PostgreSQL `NUMERIC(18,2)` columns. Numeric inputs pass through `value.toFixed(6)` into the exact decimal-string parser so edge cases like `1.005` round half-up to `101` (`1.01`) without binary float error.
- **Concurrency & Deadlock Prevention:** Every balance-changing operation runs inside a single PostgreSQL `BEGIN ... COMMIT` transaction using `SELECT ... FOR UPDATE` on affected account/goal/bill/loan rows and increments `version = version + 1`. When a transaction edit changes `account_id` from account A to account B, rows are locked in deterministic ascending `id` order (`ORDER BY id ASC FOR UPDATE`) to eliminate AB/BA deadlocks.
- **Composite Ownership Foreign Keys (PG 14+ Compatible):** Added `UNIQUE (id, user_id)` on `accounts`, `goals`, `bills`, `receipts`, and `transactions`, plus composite foreign keys `fk_transactions_account_owner`, `fk_bills_account_owner`, `fk_subscriptions_account_owner` (`ON DELETE RESTRICT`, compatible with PostgreSQL 14–17 since `user_id` is `NOT NULL`, paired with atomic `account_id = NULL` cleanup inside `deleteAccountAtomic`), and `fk_goal_contributions_goal_owner` (`ON DELETE CASCADE`).
- **PostgreSQL Row-Level Security & Least-Privilege Roles:** Migration `007` enables RLS on all 18 tenant-scoped tables with `tenant_isolation_<table>` policies enforcing `user_id = current_setting('app.current_user_id', true)` whenever set. `PostgresAdapter.withTenantContext(userId, fn)` sets transaction-local `app.current_user_id` via `SELECT set_config('app.current_user_id', $1, true)` so pooled connections (including PgBouncer/Supabase transaction poolers) never leak tenant state across requests. `server/db/roles/least_privilege_roles.sql` defines `cipherledger_app` (`NOSUPERUSER NOBYPASSRLS`, DML-only) and `cipherledger_migrator`.
- **Durable Idempotency:** `server/middleware/idempotency.ts` persists keys in `idempotency_keys` (`PRIMARY KEY (user_id, idempotency_key)` with `24h` TTL). Concurrent duplicate requests hit `ON CONFLICT DO NOTHING` and return `409 IDEMPOTENCY_IN_PROGRESS`; replayed keys with identical SHA-256 request hashes return the stored response with `Idempotent-Replayed: true`; key reuse with a different payload returns `409 IDEMPOTENCY_KEY_REUSE_MISMATCH`; 5xx server failures release the key for safe retry.
- **SQL-Level Pagination:** `GET /api/transactions` executes parameterized `COUNT(*)` and `LIMIT / OFFSET` SQL queries with allowlisted sort columns (`date`, `amount`, `created_at`, `merchant`, `category`) backed by composite indexes (`idx_tx_user_account_date`, `idx_tx_user_type_date`, `idx_tx_user_created`).
- **Vercel Serverless Pooling & Production Fail-Closed:** `PostgresAdapter` caps `pg.Pool` to `max: 3`, `idleTimeoutMillis: 10000`, `allowExitOnIdle: true`, and `statement_timeout: 15000` on Vercel. `server/database.ts` and `server.ts` throw fatal startup errors if `DATABASE_URL` is missing or invalid in `NODE_ENV=production` or `VERCEL`, guaranteeing zero silent fallback to SQLite or demo data.
- **Backup, Restore & Reconciliation (`server/db/backupRestore.ts`):**
  - `npm run db:backup -- <file>`: exports all 26 schema tables under a single `BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY` snapshot with table row counts, `NUMERIC(18,2)` sums, and a payload SHA-256 digest.
  - `npm run db:restore -- <file> --yes`: validates the SHA-256 digest first, truncates and restores all tables inside one ACID transaction, and verifies post-restore monetary sums match the manifest bit-for-bit.
  - `npm run db:reconcile`: verifies migration version `007`, `0` non-numeric monetary columns, all `18/18` RLS tables enabled, and `0` cross-tenant ownership violations.

---

## 6. Database Migration Details

| Migration | File | Summary | Checksum & Lock |
|---|---|---|---|
| `001`–`005` | `001_initial_schema.sql` … `005_production_constraints_and_indexes.sql` (standalone `003` & `004` SQL files added to disk) | Baseline schema, blockchain ledger, revoked tokens, auth hardening, baseline constraints | SHA-256 stored in `schema_migrations.checksum`; serialized by `pg_advisory_lock(7248192043)` |
| `006` | `server/db/migrations/006_exact_monetary_numeric_and_constraints.sql` | Alters 17 monetary columns to `NUMERIC(18,2)` (`USING ROUND(col::numeric, 2)`) and `loans.interest_rate` to `NUMERIC(7,4)`; adds `version` columns (`accounts`, `goals`, `bills`, `loans`); cleans legacy invalid `account_id` links; uppercases currency codes; adds 5 composite unique keys, 4 composite ownership FKs, 15 `CHECK` constraints, and 6 composite indexes | Verified idempotent and advisory-lock serialized across 4 parallel clients |
| `007` | `server/db/migrations/007_idempotency_and_rls.sql` | Creates `idempotency_keys` table + expiration index; enables RLS + `tenant_isolation_<table>` policies on all 18 tenant-scoped tables | Verified live under `NOSUPERUSER NOBYPASSRLS` role |

- **Legacy Data Migration Reconciliation Evidence (`tests/integration/database-integrity.test.ts`):**
  - Seeded a v005 (`DOUBLE PRECISION`) database with `accounts` (`opening_balance=10000.10`, `current_balance=9749.77`, lowercase `'inr'`), `transactions` (`amount=250.33`), and `loans` (`principal=500000.55`, `outstanding_balance=412345.67`, `interest_rate=8.75`, `emi_amount=11250.40`).
  - Captured `preSums` via `collectMonetarySums()`, executed 4 concurrent `runPostgresMigrations()` runs upgrading `005` → `007`, and confirmed `postSums === preSums` exactly across all 13 monitored monetary sums, uppercase ISO currency normalization (`'INR'`), `0` remaining non-numeric monetary columns, and `18/18` RLS tables active.
- **Production Database Impact:** Zero changes applied to any remote or production database.

---

## 7. Security Findings and Resolutions

| Finding / Risk | Status in Phase 02 | Resolution & Verification |
|---|---|---|
| Floating-point monetary storage (`DOUBLE PRECISION`) | **RESOLVED** | Migrated all 17 monetary columns to `NUMERIC(18,2)` and `loans.interest_rate` to `NUMERIC(7,4)`; enforced integer minor-unit math in `server/core/money.ts`; verified by unit tests and v005→v007 reconciliation test. |
| Missing database-level tenant isolation (PostgreSQL RLS) | **RESOLVED (Schema + Adapter; DBA role provisioning documented)** | Enabled RLS on all 18 tenant-scoped tables (`007`), implemented `withTenantContext()` (`SET LOCAL app.current_user_id`), authored `least_privilege_roles.sql`, and verified cross-tenant `SELECT`/`UPDATE`/`INSERT` denial live under a `NOSUPERUSER NOBYPASSRLS` role. |
| Cross-tenant account reference IDOR (`transactionsRoutes.ts`) | **RESOLVED** | Removed unverified `db.accounts.get(accountId)` fallback and added DB-level composite ownership foreign keys (`fk_transactions_account_owner`, `fk_bills_account_owner`, `fk_subscriptions_account_owner`, `fk_goal_contributions_goal_owner`); verified rejection by PostgreSQL error `23503`. |
| Race conditions & lost updates on balance writes | **RESOLVED** | Replaced non-atomic multi-query balance updates with `SELECT ... FOR UPDATE` transactions, sorted cross-account lock order, and `version` tracking; verified via 10x concurrent debits (`₹10,000.00 - 10 × ₹100.25 = ₹8,997.50`). |
| Duplicate financial mutations on network retries | **RESOLVED** | Implemented PostgreSQL-backed `idempotency_keys` middleware on `POST /api/transactions`, `POST /api/bills/:id/pay`, `POST /api/loans/:id/payment`, and `POST /api/goals/:id/contribute`; verified sequential replay, payload mismatch `409`, and 5x concurrent burst creating exactly 1 debit. |
| Silent production fallback to SQLite/demo data | **RESOLVED** | `server/database.ts` and `server.ts` hard-fail in `NODE_ENV=production` or `VERCEL` when `DATABASE_URL` is absent or non-PostgreSQL; verified in `db:test` and `database-integrity.test.ts`. |
| Remaining Phase 00 Auth/Web Security Findings (`SEC-C02`, `SEC-C03`, `SEC-H01`, `SEC-H03`, `SEC-H04`, `SEC-H05`) | **DEFERRED TO PHASES 03–05 (By Roadmap)** | Kept strictly outside Phase 02 scope so Phase 02 stays focused on database integrity and durable persistence. |

---

## 8. Exact Test Commands and Results

All verification commands below ran locally on `upgrade/02-database-integrity` on 2026-12-30. Every PostgreSQL test ran against freshly created disposable local PostgreSQL 14.20 databases (`cipherledger_p02_full` and `cipherledger_p02_cli_smoke`), which were dropped immediately after completion.

| # | Command | Result | Observed Output |
|---|---|---|---|
| 1 | `npm run format:check` | **PASS** | All 35 matched files conform to Prettier code style |
| 2 | `npm run typecheck` (`tsc --noEmit`, `strict: true`) | **PASS** | Exit code 0 (0 TypeScript errors across entire repo) |
| 3 | `npx eslint --quiet .` | **PASS** | Exit code 0 (0 ESLint errors across entire repo) |
| 4 | `npm run build` | **PASS** | `dist/client` built in `2.58s` (0 `.cjs`/`.map`/`.env`); `dist/server/index.cjs` (`786.4 kb`) built cleanly |
| 5 | `npm run test:unit` | **PASS** | **13/13 passed** across 4 files (`money.test.ts` 3, `env.test.ts` 5, `logger.test.ts` 2, `http-errors.test.ts` 3) |
| 6 | `npm run test:api` | **PASS** | **7/7 passed** (`tests/integration/api-smoke.test.ts`) |
| 7 | `npm run test:e2e` | **PASS** | **3/3 passed** (`tests/e2e/smoke.spec.ts` via Playwright Chromium against `dist/server/index.cjs`) |
| 8 | `env DATABASE_URL=... npm run test:db-integrity` | **PASS** | **7/7 passed** (`tests/integration/database-integrity.test.ts`, `328ms`) |
| 9 | `env DATABASE_URL=... npm run db:test` | **PASS** | **8/8 passed** (production strictness, masked logs, migrations `001`–`007`) |
| 10 | `env DATABASE_URL=... npm test` | **PASS** | **35/35 passed** (production readiness acceptance suite) |
| 11 | `env DATABASE_URL=... npm run test:login` | **PASS** | **20/20 passed** (login & auth repair suite) |
| 12 | `env DATABASE_URL=... npm run test:vercel` | **PASS** | **12/12 passed** (Vercel serverless registration & liveness suite) |
| 13 | `env DATABASE_URL=... npm run test:crud` | **PASS** | **79/79 passed** (CRUD, atomic ledger, IDOR, KYC, OpenAPI, force delete) |
| 14 | `env DATABASE_URL=... npm run test:pg` | **PASS** | **36/36 passed** (PostgreSQL ACID rollback & simulated restart persistence) |
| 15 | `env DATABASE_URL=... npx tsx server/voice_acceptance_test.ts` | **PASS** | **27/27 passed** |
| 16 | `env DATABASE_URL=... npx tsx server/phase6_acceptance_test.ts` | **PASS** | **18/18 passed** (0 duplicate-key warnings) |
| 17 | `npm run db:reconcile`, `npm run db:backup -- /tmp/cipherledger_p02_cli_backup.json`, `npm run db:restore -- /tmp/cipherledger_p02_cli_backup.json --yes`, `npm run db:reconcile` | **PASS** | `passed: true`, `nonNumericMonetaryColumns: []`, `18/18` RLS tables enabled, `crossTenantViolations: []`, `monetarySumsMatched: true` |

**Total Automated Test Assertions Passed:** **265 / 265 passed (0 failed, 0 skipped)** plus 4/4 static/build gates and 4/4 CLI backup/restore/reconcile commands.

---

## 9. Browser Screenshots Where Relevant

- Phase 02 made zero visual/UI changes (visual redesign is scheduled for Phases 06–07).
- Playwright E2E smoke verification (`tests/e2e/smoke.spec.ts`) ran against the freshly rebuilt `dist/server/index.cjs` + `dist/client` bundle and passed **3/3** with zero console/page errors and zero exposed backend artifacts.

---

## 10. Remaining Risks

1. **Transitional Dual In-Memory Cache (`server/db.ts`):** Core financial mutations (`accounts`, `transactions`, `bills`, `loans`, `goals`, `notifications`, `receipts`, `idempotency_keys`) now write authoritatively to PostgreSQL first with row locks, and cold restarts rehydrate cleanly. However, several secondary read/analytics endpoints (`dashboardAiController.ts`, `calendarRoutes.ts`, `analyticsRoutes.ts`) still read from the hydrated `db` cache in-process. Across multiple concurrent serverless instances, stale read-cache windows can still occur until those controllers query PostgreSQL repositories directly (planned across Phases 08–10 and 15).
2. **Least-Privilege Role Activation Requires DBA Step:** `server/db/roles/least_privilege_roles.sql` is ready and tested locally, but managed PostgreSQL providers (Supabase/Neon) require the database administrator to execute the role grants and point production `DATABASE_URL` to `cipherledger_app` (with `NOBYPASSRLS`) and migration runs to `cipherledger_migrator`. Until then, superuser/table-owner connections bypass RLS unless `FORCE ROW LEVEL SECURITY` and least-privilege credentials are applied.
3. **RLS Default Empty Context Compatibility:** The `tenant_isolation_<table>` policies allow empty `app.current_user_id` so system-level startup hydration, health checks, and migrations remain compatible while tenant-scoped queries invoked through `withTenantContext()` enforce strict row isolation. Once all read/write routes migrate to `withTenantContext()` under `cipherledger_app`, the empty-setting bypass can be tightened further.
4. **Scheduled Future-Phase Security Items:** Password reset/verification token exposure (`SEC-C02`), `localStorage` session token transport (`SEC-C03`), forwarded-IP trust (`SEC-H01`), in-memory rate limits across workers (`SEC-H03`), demo tamper endpoints (`SEC-H04`), and `npm audit` dependencies (`SEC-H05`) remain explicitly scheduled for Phases 03–05.

---

## 11. Blockers and Unavailable Integrations

- **Production Database & Vercel Deployment:** Not modified, migrated, or deployed per Phase 02 authorization rules ("Do not automatically push, merge or deploy without authorization").
- **Remote GitHub Actions CI:** `.github/workflows/ci.yml` now invokes `npm run test:db-integrity`, and will run remotely once the branch is pushed upon approval.

---

## 12. Acceptance Criteria Status

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Audit `server/db`, `server/database.ts`, `server/storage.ts`, adapters, migrations, and all DB writes | **PASS** | Section 3 findings; fixed real bugs in `billsRoutes.ts`, `loansRoutes.ts`, `transactionsRoutes.ts`, `goalsRoutes.ts`, `postgres.ts`, `sqlite.ts`; marked `storage.ts` `@deprecated` |
| 2 | Replace `DOUBLE PRECISION` monetary storage with exact `NUMERIC(18,2)` + minor-unit arithmetic and preserve values via tested migration & reconciliation | **PASS** | `server/core/money.ts`, migration `006`, `collectMonetarySums()`, `tests/unit/money.test.ts` (3/3), `tests/integration/database-integrity.test.ts` v005→v007 reconciliation pass |
| 3 | Enforce FKs, unique constraints, monetary/currency checks, composite ownership constraints, RLS, least-privilege roles, atomic `FOR UPDATE` boundaries, optimistic concurrency, idempotency, indexes, SQL pagination, Vercel pooling, advisory-locked checksummed migrations, and backup/restore | **PASS** | Migrations `006` & `007`, `least_privilege_roles.sql`, `idempotency.ts`, `backupRestore.ts`, `postgres.ts`, `database-integrity.test.ts` (7/7), CLI smoke pass |
| 4 | Production fails safely when `DATABASE_URL` is unavailable; never silently falls back to SQLite or demo data | **PASS** | `server/database.ts`, `server.ts`, verified in `db:test` and `database-integrity.test.ts` |
| 5 | Audit in-memory caches & write-through persistence for multi-instance consistency | **PASS** | Documented in Sections 3 & 10; authoritative PostgreSQL writes enforced on financial routes; remaining read-cache migrations mapped to Phases 08–10 |
| 6 | Test two independent users, concurrent writes, duplicate operations, migration from existing data, failed transactions, and server restarts | **PASS** | All verified in `tests/integration/database-integrity.test.ts` (7/7), `test:crud` (79/79), and `test:pg` (36/36) |
| 7 | Full verification gate passes (`typecheck`, `eslint`, `format:check`, `build`, all unit/API/E2E/PostgreSQL suites) | **PASS** | 265/265 automated tests pass, 0 failed, 0 skipped |
| 8 | No push, merge, deployment, or Phase 03 work started | **PASS** | Local commit only on `upgrade/02-database-integrity` |

---

## 13. Git Commit Hash

- **Baseline Commit:** `7278624`
- **Branch:** `upgrade/02-database-integrity`
- **Commit Message:** `fix(database): enforce financial integrity and durable persistence` (exact commit hash reported immediately post-commit via `git rev-parse --short HEAD`)

---

## 14. Rollback Procedure

### Code Rollback (Before Merge)
```bash
# Discard Phase 02 branch and return to Phase 01 baseline (7278624)
git checkout upgrade/phase-01-foundation
git branch -D upgrade/02-database-integrity
```

### Code Rollback (After Merge)
```bash
git revert <phase-02-commit-hash>
npm ci
npm run build
```

### PostgreSQL Schema Rollback (If Rolling Back Migrations `007` and `006`)
Always capture a verified snapshot first (`npm run db:backup -- pre-rollback-backup.json`):
```sql
BEGIN;
-- 1. Roll back 007 (RLS policies & idempotency_keys)
DO $$
DECLARE tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'profiles','sessions','accounts','transactions','budgets','goals','goal_contributions',
    'bills','subscriptions','loans','receipts','notifications','audit_events',
    'ai_category_feedback','ai_anomaly_feedback','ai_recommendation_history',
    'kyc_records','idempotency_keys'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I;', tbl, tbl);
    EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY;', tbl);
  END LOOP;
END $$;
DROP TABLE IF EXISTS idempotency_keys;
DELETE FROM schema_migrations WHERE version = '007';

-- 2. Roll back 006 (indexes, composite FKs, CHECKs, version columns)
DROP INDEX IF EXISTS idx_tx_user_account_date, idx_tx_user_type_date, idx_tx_user_created,
  idx_goal_contrib_goal_user, idx_receipts_user_date, idx_notifs_user_unread_time;
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS fk_transactions_account_owner, DROP CONSTRAINT IF EXISTS chk_transactions_amount_pos, DROP CONSTRAINT IF EXISTS chk_transactions_type_valid;
ALTER TABLE bills DROP CONSTRAINT IF EXISTS fk_bills_account_owner, DROP CONSTRAINT IF EXISTS chk_bills_amount_pos, DROP CONSTRAINT IF EXISTS chk_bills_status_valid;
ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS fk_subscriptions_account_owner, DROP CONSTRAINT IF EXISTS chk_subscriptions_amount_pos, DROP CONSTRAINT IF EXISTS chk_subscriptions_status_valid;
ALTER TABLE goal_contributions DROP CONSTRAINT IF EXISTS fk_goal_contributions_goal_owner, DROP CONSTRAINT IF EXISTS chk_goal_contributions_amount_pos;
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS chk_accounts_currency_iso, DROP CONSTRAINT IF EXISTS chk_accounts_credit_limit_pos, DROP CONSTRAINT IF EXISTS chk_accounts_status_valid, DROP CONSTRAINT IF EXISTS uq_accounts_id_user;
ALTER TABLE goals DROP CONSTRAINT IF EXISTS chk_goals_amounts_valid, DROP CONSTRAINT IF EXISTS uq_goals_id_user;
ALTER TABLE bills DROP CONSTRAINT IF EXISTS uq_bills_id_user;
ALTER TABLE receipts DROP CONSTRAINT IF EXISTS chk_receipts_amounts_currency, DROP CONSTRAINT IF EXISTS uq_receipts_id_user;
ALTER TABLE transactions DROP CONSTRAINT IF EXISTS uq_transactions_id_user;
ALTER TABLE profiles DROP CONSTRAINT IF EXISTS chk_profiles_currency_iso;
ALTER TABLE budgets DROP CONSTRAINT IF EXISTS chk_budgets_total_nonneg;
ALTER TABLE loans DROP CONSTRAINT IF EXISTS chk_loans_amounts_valid, DROP CONSTRAINT IF EXISTS chk_loans_status_valid;
-- Note: Retaining NUMERIC(18,2) columns on rollback is strongly recommended to avoid precision loss;
-- reverting to DOUBLE PRECISION is only required if legacy code requires float8 OIDs.
DELETE FROM schema_migrations WHERE version = '006';
COMMIT;
```

---

## 15. Recommended Next Phase

**Stop and await explicit user review and approval of Phase 02.**

Upon approval, proceed to **Phase 03 — Authentication, MFA and Recovery** on a dedicated branch (`upgrade/03-authentication-security`):
- Eliminate password reset token and email verification token exposure in API responses (`SEC-C02`).
- Migrate session token transport from `localStorage` to `HttpOnly`, `Secure`, `SameSite=Lax` cookies with CSRF protection (`SEC-C03`).
- Replace custom TOTP/QR generation with standards-compliant libraries (`otplib`/`qrcode`), enforce single-use OTP replay protection, persist rate limits & MFA challenge tickets cleanly across serverless workers (`SEC-H03`), harden `X-Forwarded-For` trust (`SEC-H01`), and verify account enumeration protection.
