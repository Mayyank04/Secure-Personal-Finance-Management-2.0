# Phase 12 Audit Report — Bills, Subscriptions and Recurring Expenses

## 1. Phase Number and Objective
- **Phase:** Phase 12 — Bills, Subscriptions and Recurring Expenses
- **Objective:** Deliver durable, serverless-safe recurring scheduling for bills and subscriptions with idempotent occurrence generation, IANA timezone-aware due dates, month-end anchor preservation, leap-year handling, overdue/missed cycle tracking, atomic settlement & renewal workflows, clear separation between planned obligations and completed transactions, and a dark-first/light-accessible UI.

## 2. Baseline Commit and Branch
- **Baseline Commit:** `237f17d` (`main` after Phase 11)
- **Upgrade Branch:** `upgrade/12-recurring-finance`
- **Target Commit Message:** `feat(recurring): implement reliable bills and subscription workflows`

## 3. Initial Findings
Before Phase 12 implementation, auditing `server/routes/billsRoutes.ts`, `server/routes/subscriptionsRoutes.ts`, `src/components/bills/BillsView.tsx`, and `src/components/subscriptions/SubscriptionsView.tsx` identified:
1. **No durable recurring scheduler or occurrence table:** Recurring bills stopped after a single `PAID` toggle without scheduling the next cycle; subscriptions never advanced renewal dates or tracked missed/overdue executions.
2. **Broken calendar date arithmetic & UTC-only status checks:** `new Date(Date.now() + 30 * 86400000)` drifted across 28/29/30/31-day months and leap years; due-date comparisons ignored IANA timezones.
3. **Hardcoded `₹` formatting & native browser dialogs:** Both `BillsView.tsx` and `SubscriptionsView.tsx` hardcoded `₹` regardless of user currency, used `window.confirm`/`alert()`, and used legacy white-only Tailwind classes.
4. **No explicit separation between planned obligations and settled transactions** in UI copy or recurring occurrence records.

## 4. Files Changed
### Modified
- `package.json` — bumped version to `3.0.0-phase12` and added `test:recurring` script.
- `server/types.ts` & `src/types.ts` — added `'WEEKLY'` to server `BillFrequency`, added `anchorDay`, `timezone`, and `reminderDaysBefore` on `Bill` and `Subscription`, and defined `RecurringOccurrence` & `RecurringOccurrenceStatus`.
- `server/db/migrations/index.ts` — registered migration `012` and bumped `LATEST_MIGRATION_VERSION = '012'`.
- `server/db/backupRestore.ts` — registered `recurring_occurrences` in backup order, monetary sum reconciliation, and expected RLS tables.
- `server/db/types.ts`, `server/db/postgres.ts`, `server/db/sqlite.ts` — persisted `anchor_day`, `timezone`, `reminder_days_before` on `bills`/`subscriptions`, added `getRecurringOccurrencesForUser`, `upsertRecurringOccurrenceIdempotent` (`ON CONFLICT (user_id, occurrence_key) DO NOTHING`), `updateRecurringOccurrenceStatus`, `cancelPlannedOccurrencesForSource`, and `renewSubscriptionAtomic` (locking subscription, occurrence, and account with `FOR UPDATE`).
- `server/routes/billsRoutes.ts` — rebuilt with authoritative adapter queries, timezone-aware status evaluation, durable `POST /api/bills/run-scheduler`, `PATCH /api/bills/occurrences/:occId/skip`, idempotent `POST /api/bills` and `POST /api/bills/:id/pay` (automatically materializing next cycle with anchor preservation), archived-account blocking (`409`), and planned-occurrence cleanup on cancel/delete.
- `server/routes/subscriptionsRoutes.ts` — rebuilt with authoritative adapter queries, exact minor-unit `computeSubscriptionBurn`, idempotent `POST /api/subscriptions`, atomic `POST /api/subscriptions/:id/renew` (debited as real recurring expense, advancing `nextBillingDate` with month-end/leap-year anchoring, rejecting duplicate cycle settlement `409 OCCURRENCE_ALREADY_PAID`), and planned-occurrence cancellation on pause/cancel/delete.
- `src/lib/api.ts` — added `runRecurringScheduler`, `skipRecurringOccurrence`, `renewSubscription`, timezone query params, and `Idempotency-Key` support.
- `src/components/bills/BillsView.tsx` & `src/components/subscriptions/SubscriptionsView.tsx` — rebuilt with Phase 06 dark-first/light-accessible design primitives, `<CurrencyValue>` respecting user currency and Privacy Mode, Planned vs Completed disclosure banners, durable Sync Schedule control, Scheduled Occurrences audit table, Record Renewal flow, and accessible opaque `cl-card` modals.

### Added
- `server/db/migrations/012_durable_recurring_schedules.sql`
- `server/services/recurringService.ts`
- `tests/unit/recurring-schedule.test.ts`
- `tests/integration/recurring-durable.test.ts`
- `tests/e2e/recurring-bills-subscriptions.spec.ts`
- `docs/audits/screenshots/phase-12/bills-dark-1440.png`
- `docs/audits/screenshots/phase-12/bills-light-1440.png`
- `docs/audits/screenshots/phase-12/subscriptions-dark-1440.png`
- `docs/audits/screenshots/phase-12/subscriptions-mobile-390.png`
- `docs/audits/phase-12-report.md`

## 5. Implementation Details
- **Durable Idempotent Occurrence Generation:** Every scheduled bill or subscription cycle carries a deterministic key `<BILL|SUBSCRIPTION>:<sourceId>:<YYYY-MM-DD>` constrained by `UNIQUE(user_id, occurrence_key)` in PostgreSQL/SQLite. Invoking `POST /api/bills/run-scheduler` repeatedly or concurrently inserts each cycle exactly once (`ON CONFLICT DO NOTHING`) and emits due-soon/overdue/missed reminder notifications only on initial materialization.
- **Month-End, Leap-Year & Timezone Engine (`recurringService.ts`):**
  - `getTodayInTimeZone(tz, now)` evaluates local calendar day using `Intl.DateTimeFormat('en-CA', { timeZone })` with safe `'UTC'` fallback.
  - `advanceRecurringDate(isoDate, frequency, anchorDay)` preserves `anchorDay` across short months (`2026-01-31 → 2026-02-28 → 2026-03-31 → 2026-04-30`) and leap years (`2028-01-31 → 2028-02-29`, `2024-02-29 → 2025-02-28 → 2028-02-29`).
- **Strict Separation of Planned Obligations vs Completed Transactions:** Forecast reminders (`PLANNED`, `REMINDER_SENT`, `OVERDUE`, `MISSED`) never mutate account balances or Dashboard expenses; balances and spending update strictly upon explicit settlement (`POST /api/bills/:id/pay` or `POST /api/subscriptions/:id/renew`), linking `linked_transaction_id`.

## 6. Database Migration Details
- **Migration `012_durable_recurring_schedules.sql`** (additive, idempotent):
  - `bills` & `subscriptions`: `anchor_day INTEGER`, `timezone VARCHAR(64) DEFAULT 'UTC'`, `reminder_days_before INTEGER DEFAULT 3`.
  - New table `recurring_occurrences` with `NUMERIC(18,2)` amount check (`> 0`), status & source checks, `UNIQUE(user_id, occurrence_key)`, composite indexes, and PostgreSQL Row-Level Security (`tenant_isolation_recurring_occurrences`).
- Verified on fresh PostgreSQL `14.20` databases (`001`–`012`, `LATEST_MIGRATION_VERSION = '012'`) and verified in `test:db-integrity` (numeric columns, RLS enabled, backup/restore reconciliation).

## 7. Security Findings and Resolutions
- **Tenant Isolation & RLS:** `recurring_occurrences` enforces PostgreSQL RLS plus application-level `WHERE user_id = $1` scoping; cross-tenant pay/renew attempts return `404`.
- **Duplicate Execution & Double-Settlement Guards:** 5 concurrent `POST /api/bills/run-scheduler` requests created `0` duplicate rows; re-paying a settled bill returns `409 BILL_ALREADY_PAID`; re-renewing an already settled subscription cycle returns `409 OCCURRENCE_ALREADY_PAID`; renewing a cancelled subscription returns `409 SUBSCRIPTION_NOT_ACTIVE`.
- **Archived Account Guard:** Settling bills or subscription renewals against `CLOSED` accounts returns `409 ACCOUNT_ARCHIVED`.

## 8. Exact Test Commands and Results
1. `npm run format:check` — **PASS**.
2. `npm run typecheck` (`tsc --noEmit`) — **PASS** (0 errors).
3. `npx eslint --quiet .` — **PASS** (0 errors).
4. `npm run build` (`vite build` + `esbuild server.ts`) — **PASS**.
5. `npm run test:unit` — **PASS (47/47 tests across 12 files)** including `tests/unit/recurring-schedule.test.ts` (3/3).
6. `npm run test:api` — **PASS (7/7 tests)**.
7. `npm run test:e2e` — **PASS (15/15 Playwright Chromium tests)** including `tests/e2e/recurring-bills-subscriptions.spec.ts` (1/1).
8. Disposable local PostgreSQL `14.20` (`DB1`, migrations `001`–`012`):
   - `npm run test:recurring` — **PASS (1/1)**
   - `npm run test:planning` — **PASS (2/2)**
   - `npm run test:transactions` — **PASS (2/2)**
   - `npm run test:accounts` — **PASS (1/1)**
   - `npm run test:dashboard` — **PASS (2/2)**
   - `npm run test:privacy`, `test:api-security`, `test:auth-security`, `test:db-integrity`, `npm test` — **ALL PASS**.
9. Disposable local PostgreSQL `14.20` (`DB2`, migrations `001`–`012`):
   - `npm run test:crud` — **PASS (79/79)**
   - `npm run test:vercel` — **PASS (12/12)**

## 9. Browser Screenshots and Visual Critique
Captured and directly inspected via `read_file`:
- [bills-dark-1440.png](file:///Users/mayankgautam/Desktop/Secure-Personal-Finance-Management-main/docs/audits/screenshots/phase-12/bills-dark-1440.png) — Dark-first Bills view displaying timezone-evaluated KPIs (`$0` Planned Obligations, `0` Overdue, `Evaluated in Asia/Calcutta`, `$95` Settled), Planned vs Completed separation banner, and Scheduled Occurrences audit table showing `Dec 31, 2026 Settled Tx` alongside `Jan 31, 2027 Planned`.
- [bills-light-1440.png](file:///Users/mayankgautam/Desktop/Secure-Personal-Finance-Management-main/docs/audits/screenshots/phase-12/bills-light-1440.png) — Light mode verified clean contrast across KPIs, filter pills, and tables.
- [subscriptions-dark-1440.png](file:///Users/mayankgautam/Desktop/Secure-Personal-Finance-Management-main/docs/audits/screenshots/phase-12/subscriptions-dark-1440.png) — Subscriptions view verifying `$120` annual plan normalized to `$10/mo` monthly burn and next renewal advanced to `Jan 15, 2028` after atomic renewal charge.
- [subscriptions-mobile-390.png](file:///Users/mayankgautam/Desktop/Secure-Personal-Finance-Management-main/docs/audits/screenshots/phase-12/subscriptions-mobile-390.png) — Verified `390×844` mobile layout with zero horizontal overflow (`scrollWidth <= clientWidth`).

## 10. Remaining Risks
- Automatic background invocation of `POST /api/bills/run-scheduler` on a wall-clock schedule in production requires configuring an external cron trigger (e.g., Vercel Cron or GitHub Actions schedule) targeting an authorized service route; on-demand user sync and lifecycle mutation hooks are durable and idempotent today.

## 11. Blockers and Unavailable Integrations
- No external bank direct-debit or card-network auto-pay gateway is connected; bill settlements and subscription renewals reflect user-confirmed ledger entries.
- Remote push and production deployment remain paused pending explicit user authorization.

## 12. Acceptance Criteria Status
- [x] Complete bills and subscriptions CRUD, due dates, payment statuses, upcoming renewals, cancellation, reminders, and normalized monthly/annual burn totals
- [x] Durable scheduling persisted in `recurring_occurrences` (zero reliance on browser timers or serverless process uptime)
- [x] Idempotent occurrence generation verified under repeated & concurrent scheduler execution
- [x] IANA timezone, month-end anchor preservation, leap-year, overdue, and missed execution handling verified
- [x] Clear separation between planned obligations/reminders and actual completed transactions
- [x] Dark, light, and mobile UI verified visually via Playwright screenshots

## 13. Git Commit Hash
- Recorded upon committing on `upgrade/12-recurring-finance` and fast-forward merging into local `main` (see `git log -1`).

## 14. Rollback Procedure
- Revert the Phase 12 commit with `git revert <phase-12-commit-hash>`.
- Migration `012` is strictly additive (`anchor_day`, `timezone`, `reminder_days_before` columns with defaults + new `recurring_occurrences` table), so reverting application code remains backward-compatible with the database schema.

## 15. Recommended Next Phase
- **Phase 13 — Debt, Loans and EMI (`upgrade/13-debt-loans`)**: Exact monetary EMI calculations, amortization schedules, principal vs interest breakdown, fixed vs variable rate distinction, linked-account repayment reconciliation, prepayment scenarios, and edge-case testing (zero-interest loans, partial payments, early payoff, final-installment rounding).
