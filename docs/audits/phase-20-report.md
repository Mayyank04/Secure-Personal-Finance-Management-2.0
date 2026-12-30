# CipherLedger AI 3.0 — Phase 20 Audit Report

## 1. Phase Number & Objective

- **Phase:** Phase 20 — Reports, Exports and Notifications
- **Objective:** Deliver authoritative, ledger-reconciled Monthly, Annual, Spending Summary, Net Worth, and Budget Performance reports; professional PDF statements with vector charts, currency formatting, and page numbering; formula-injection-safe CSV exports protected by signed short-lived download tickets and sensitive-response cache headers; and durable database-backed notification management with read/unread toggling, persistent user preferences, delivery deduplication, and transparent channel capability reporting (never claiming unconfigured external email or push delivery).

---

## 2. Baseline Commit & Branch

- **Baseline Commit (local `main`):** `3ef0f08` (`feat(ledger): strengthen cryptographic financial audit integrity`)
- **Upgrade Branch:** `upgrade/20-reports-notifications`
- **Target Version:** `3.0.0-phase20`

---

## 3. Initial Findings

1. **Legacy Single-Report Endpoint Used In-Memory Cache Only:** Previously `/api/reports/monthly` lived in `server/controllers/dashboardAiController.ts` reading in-memory `db.transactions` with floating-point summation, lacked annual/spending/net-worth/budget reports, had no account or category filters, and did not disclose multi-currency separation.
2. **CSV & PDF Export Security & Quality Gaps:** No dedicated server-side CSV report export existed with signed ticket authorization or `Cache-Control: no-store` headers; the legacy client PDF export rendered broken Unicode currency symbols in Helvetica, lacked embedded vector bar charts, and omitted multi-currency disclosures and `Page X of Y` footers.
3. **Notification Durability & Preference Gaps:** `notifications` lacked database-level delivery deduplication (`dedupe_key`) and `read_at` timestamps; `markNotificationRead` only supported marking as read (no unread toggle); no `notification_preferences` table existed; and simulated dispatch lacked explicit channel capability disclosures confirming when external email or Web Push providers are unconfigured.

---

## 4. Files Changed

### Created
- `server/db/migrations/018_notifications_durability.sql` — Adds `dedupe_key`, partial unique index `uq_notifications_user_dedupe`, `delivery_channel`, `delivery_status`, `read_at` to `notifications`, and creates RLS-protected `notification_preferences` table.
- `server/services/reportsService.ts` — Authoritative minor-unit report builders (`buildMonthlyReport`, `buildAnnualReport`, `buildSpendingSummaryReport`, `buildNetWorthReport`, `buildBudgetPerformanceReport`), multi-currency partitioning/disclosure, canonical local SHA-256 attestation seal, and formula-injection-safe `serializeReportToSafeCsv()`.
- `server/routes/reportsRoutes.ts` — Authenticated report endpoints (`/api/reports/monthly`, `/annual`, `/spending`, `/net-worth`, `/budget`), short-lived HMAC ticket issuer (`POST /api/reports/export-ticket`), and authorized CSV download (`GET /api/reports/export/csv`) with `Cache-Control: no-store, no-cache, must-revalidate, private` and `X-Content-Type-Options: nosniff`.
- `server/services/notificationService.ts` — Durable idempotent alert creation, user preference enforcement (with mandatory `SECURITY_ALERT` bypass), idempotent ledger alert synchronization (`syncLedgerAlertNotifications`), and real provider capability introspection (`getNotificationDeliveryCapabilities`).
- `src/lib/pdfReportGenerator.ts` — Executive jsPDF statement generator across all 5 report types with native vector horizontal bar charts, ASCII ISO currency codes (zero garbled Helvetica glyphs), multi-currency disclosure tables, honest local SHA-256 attestation block, and `Page X of Y` footers.
- `tests/unit/reports-notifications.test.ts` — Unit tests for empty reports, 500-transaction exact minor-unit reconciliation, multi-currency partitioning, rollover budget reconciliation, CSV formula neutralization, preference filtering, and honest unconfigured channel reporting.
- `tests/integration/reports-notifications.test.ts` — Disposable PostgreSQL 14.20 integration test covering all 5 report endpoints, filter reconciliation, unauthenticated/cross-user/wrong-scope export rejection, formula-safe CSV headers/output, retry deduplication, read/unread persistence across cache resets, preference persistence, and cross-tenant isolation.
- `tests/e2e/reports-notifications.spec.ts` — Full Playwright E2E test covering all 6 report/notification tabs, signed CSV & PDF downloads, alert synchronization, read/unread toggling, light/dark themes, and 390px mobile zero-overflow verification.
- `docs/audits/screenshots/phase-20/` — 4 visually audited browser screenshots (`01-reports-monthly-dark.png`, `02-reports-networth-dark.png`, `03-notifications-prefs-light.png`, `04-reports-mobile-390.png`).
- `docs/audits/phase-20-report.md` — This audit report.

### Modified
- `package.json` — Bumped version to `3.0.0-phase20`, added `test:reports`.
- `server.ts` — Mounted `/api/reports` router.
- `server/controllers/dashboardAiController.ts` — Removed legacy in-memory `/api/reports/monthly` handler.
- `server/db/migrations/index.ts` — Registered migration `018` (`LATEST_MIGRATION_VERSION = '018'`).
- `server/db/backupRestore.ts` — Added `notification_preferences` to `BACKUP_TABLES_IN_ORDER` and `EXPECTED_RLS_TABLES`.
- `server/db/types.ts`, `server/db/postgres.ts`, `server/db/sqlite.ts`, `server/types.ts` — Added `saveNotificationIdempotent()`, bidirectional `markNotificationRead(id, userId, isRead)`, `getNotificationPreferencesForUser()`, `saveNotificationPreferences()`, and Phase 20 types.
- `server/services/privateFileService.ts` — Added `'REPORT_EXPORT'` download token purpose.
- `server/routes/notificationsRoutes.ts` — Upgraded inbox filtering, added `GET/PATCH /preferences`, `POST /sync-alerts`, bidirectional `PATCH /:id/read`, and honest delivery capability metadata.
- `server/openapi.ts` — Documented all Phase 20 report, CSV export, and notification endpoints.
- `src/types.ts`, `src/lib/api.ts`, `src/context/AuthContext.tsx`, `src/components/layout/Navbar.tsx`, `src/components/reports/ReportsView.tsx` — Rebuilt Reports & Notifications workspace on Phase 06 dark/light design tokens, exposed `loadNotifications` in `AuthContext` for instant header badge sync, and wired CSV/PDF/notification workflows.

---

## 5. Implementation Details

- **Exact Minor-Unit Report Reconciliation:** Every report converts persisted PostgreSQL `NUMERIC(18,2)` values through integer minor-unit arithmetic (`toMinorUnits` / `fromMinorUnits`), excludes reversed entries and internal `TRANSFER` legs from income/expense summaries, nets `REFUND` entries accurately against category outflows, and separates multi-currency records cleanly without inventing exchange conversions.
- **Professional PDF Exports:** `src/lib/pdfReportGenerator.ts` renders tailored vector horizontal bar charts directly via jsPDF primitives, formats amounts cleanly as `<ISO> <amount>` (e.g. `USD 1,350.00`), includes generation dates, account/period scope, multi-currency partitions, honest local SHA-256 attestation metadata, and stamps `Page X of Y` across every page.
- **Secure Export Authorization & Cache Controls:** `POST /api/reports/export-ticket` issues a 120-second HMAC-SHA256 signed download token bound to `(userId, resourceId = report:<type>, purpose = REPORT_EXPORT)`. `GET /api/reports/export/csv` verifies the ticket or active session, rejects mismatched cross-user sessions with `403 FORBIDDEN_EXPORT`, rejects tampered/wrong-scope/unauthenticated requests with `401 UNAUTHORIZED_EXPORT`, applies spreadsheet formula neutralization (`'=`, `'+`, `'-`, `'@`), and sets `Cache-Control: no-store, no-cache, must-revalidate, private`, `Pragma: no-cache`, and `X-Content-Type-Options: nosniff`.
- **Durable Notifications & Transparent Delivery Capabilities:** `notifications` persists `dedupe_key` enforced via a PostgreSQL partial unique index so repeated alert scans or retries never create duplicate inbox entries. `notification_preferences` persists per-category switches in PostgreSQL while preventing users from muting `SECURITY_ALERT` records and preventing `emailEnabled` or `pushEnabled` from turning true when `getNotificationDeliveryCapabilities()` reports no configured live provider.

---

## 6. Database Migration Details

- **Migration `018_notifications_durability.sql`:**
  - `ALTER TABLE notifications` adds `dedupe_key TEXT`, `delivery_channel TEXT NOT NULL DEFAULT 'IN_APP'`, `delivery_status TEXT NOT NULL DEFAULT 'DELIVERED'`, and `read_at TIMESTAMPTZ`.
  - Creates partial unique index `uq_notifications_user_dedupe ON notifications(user_id, dedupe_key) WHERE dedupe_key IS NOT NULL`.
  - Creates `notification_preferences` (`user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE`, boolean category toggles, optional `quiet_hours_start`/`quiet_hours_end`, `updated_at TIMESTAMPTZ`) with PostgreSQL Row-Level Security (`ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY; ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;`) and tenant isolation policy `p_notification_preferences_user_isolation`.
  - Registered in `server/db/backupRestore.ts` (`BACKUP_TABLES_IN_ORDER` and `EXPECTED_RLS_TABLES`) so backup/restore and `test:db-integrity` RLS verification cover it end-to-end.

---

## 7. Security Findings & Resolutions

| Area | Verification / Hardening | Result |
|---|---|---|
| Export authorization | Signed 120s HMAC ticket scoped to `userId` + `report:<type>`; cross-user ticket misuse rejected with `403`; unauthenticated/forged/wrong-scope rejected with `401`. | Verified in `test:reports` |
| Sensitive HTTP caching | All `/api/reports/*` and `/api/notifications/*` responses enforce `Cache-Control: no-store, no-cache, must-revalidate, private` and `Pragma: no-cache`. | Verified in `test:reports` |
| CSV formula injection | All report CSV exports route through `serializeCsv()` prefixing dangerous leading characters (`=`, `+`, `-`, `@`) with `'`. | Verified in unit + `test:reports` |
| Cross-tenant notification access | `PATCH /:id/read` and `DELETE /:id` scope queries by `(id, user_id)` and return `404` on cross-tenant attempts; RLS enforced on `notification_preferences`. | Verified in `test:reports` & `test:db-integrity` |
| Honest external delivery | Email and Web Push remain explicitly `NOT CONFIGURED` and disabled unless an approved provider is configured in environment variables. | Verified in unit, `test:reports`, and E2E |

---

## 8. Exact Test Commands & Results

| Command | Result |
|---|---|
| `npm run format:check` | PASS (0 formatting violations) |
| `npm run typecheck` | PASS (`tsc --noEmit`, 0 errors) |
| `npx eslint --quiet .` | PASS (0 errors) |
| `npm run test:unit` | PASS (20 files, 90/90 tests) |
| `npm run test:api` | PASS (1 file, 7/7 tests) |
| `npm run build` | PASS (`vite build` + `esbuild` server bundle) |
| 22 isolated disposable PostgreSQL `14.20` suites (`test:db-integrity`, `test:auth-security`, `test:api-security`, `test:privacy`, `test:dashboard`, `test:accounts`, `test:transactions`, `test:planning`, `test:recurring`, `test:loans`, `test:import`, `test:ocr-voice`, `test:finance`, `test:ai`, `test:analytics`, `test:ledger`, `test:reports`, `test:pg`, `test:vercel`, `test:login`, `test:crud`, `test`) | PASS (22/22 suites passed, 0 failed) |
| `npm run test:e2e` | PASS (23/23 Playwright specs passed, 0 failed) |

---

## 9. Browser Screenshots & Visual Inspection

All 4 Phase 20 Playwright screenshots were visually inspected via `read_file`:
- `docs/audits/screenshots/phase-20/01-reports-monthly-dark.png` (1440×900 dark): Clean Monthly Statement KPIs (`$6,400`, `$2,042.90`, `$4,357.10`, `68.1%`), Multi-Currency Period Disclosure cleanly separating `USD` (5 tx) and `EUR` (1 tx), crisp category bar chart and table, and honest Local Statement Attestation (SHA-256).
- `docs/audits/screenshots/phase-20/02-reports-networth-dark.png` (1440×900 dark): Reconciled Net Worth Balance Sheet (`$14,657.10` = `$18,857.10` assets - `$4,200` loan), Per-Currency Partition, Active Accounts table. Visual critique caught stale previous-tab export banner and pluralized `1 active loans`; both were fixed and re-verified clean on rebuild.
- `docs/audits/screenshots/phase-20/03-notifications-prefs-light.png` (1440×900 light): High-contrast Persistent Alert Inbox showing `BUDGET_EXCEEDED` (read -> `Mark Unread`) and `BILL_REMINDER` (`UNREAD` -> `Mark Read`), PostgreSQL-backed Notification Preferences card, and transparent Channel Delivery Capabilities (`In-App: ACTIVE`, `Email: NOT CONFIGURED`, `Web Push: NOT CONFIGURED`).
- `docs/audits/screenshots/phase-20/04-reports-mobile-390.png` (390×844 mobile dark): Stacked layout with zero horizontal overflow (`scrollWidth - clientWidth <= 2px`) and clean bottom clearance (`pb-24 lg:pb-12`).

---

## 10. Remaining Risks

- **Client Bundle Size of `ReportsView` Chunk:** Static import of `jspdf` / `jspdf-autotable` produces a ~510 kB chunk for `ReportsView` (already lazy-loaded as a separate route chunk, not on initial load; dynamic `import()` inside `pdfReportGenerator.ts` will further shrink it in Phase 22 Performance).
- **Large Dataset Cap:** `loadAuthoritativeReportInputs()` caps per-report query pagination at 5,000 transactions per user; SQL-level SQL aggregate queries/materialized indexes for 100k+ row ledgers are scheduled in Phase 22.

---

## 11. Blockers & Unavailable Integrations

- **External Email / Web Push Providers:** No live SMTP/Resend credentials or Web Push VAPID keys are configured in this local environment. External delivery channels remain honestly labeled `NOT CONFIGURED` and disabled until approved credentials are supplied.

---

## 12. Acceptance Criteria Status

- [x] Monthly, Annual, Spending Summary, Net Worth, and Budget reports implemented and reconciled with authoritative PostgreSQL data and selected filters
- [x] Professional PDF exports with vector bar charts, dates, consistent ISO currency formatting, multi-currency disclosures, and `Page X of Y` numbering
- [x] Formula-safe CSV exports with signed short-lived download tickets, strict authorization checks, and `Cache-Control: no-store` headers
- [x] Durable PostgreSQL notifications with DB-level retry deduplication, bidirectional read/unread toggle, and persisted user preferences
- [x] Honest external delivery capability reporting (never claims unconfigured email or push delivery)
- [x] Empty reports, large 500-tx datasets, multi-currency records, unauthorized downloads, and notification retries tested
- [x] Typecheck, ESLint, Prettier, Unit (90/90), API Smoke (7/7), Build, 22/22 PostgreSQL suites, and 23/23 Playwright E2E passed with visual screenshot audit

---

## 13. Git Commit Hash

- Committed on `upgrade/20-reports-notifications` with message `feat(reports): deliver accurate exports and durable notifications` and fast-forward merged into local `main` (unpushed).

---

## 14. Rollback Procedure

1. Revert the Phase 20 commit on local `main`: `git revert <phase-20-commit-hash>`.
2. If rolling back a database that applied Migration `018`:
   - `DROP TABLE IF EXISTS notification_preferences;`
   - `DROP INDEX IF EXISTS uq_notifications_user_dedupe;`
   - `ALTER TABLE notifications DROP COLUMN IF EXISTS dedupe_key, DROP COLUMN IF EXISTS delivery_channel, DROP COLUMN IF EXISTS delivery_status, DROP COLUMN IF EXISTS read_at;`
   - `DELETE FROM schema_migrations WHERE version = '018';`

---

## 15. Recommended Next Phase

- **Phase 21 — Mobile, PWA and Accessibility (`upgrade/21-mobile-pwa`):** Implement WCAG 2.2 AA accessibility across all views (keyboard navigation, focus traps, landmarks, contrast, reduced motion, accessible form errors, automated `axe-core` E2E verification), installable PWA manifest/icons/safe service worker (strictly excluding `/api/*` and private financial documents from SW caches), mobile bottom navigation & safe-area polish, and cross-browser Chromium/Firefox/WebKit verification.
