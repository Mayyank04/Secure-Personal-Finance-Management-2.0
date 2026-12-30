# Phase 18 Audit Report — Forecasting and Anomaly Detection

## 1. Phase Number and Objective

- **Phase:** 18 — Forecasting and Anomaly Detection
- **Objective:** Replace synthetic/hardcoded forecasting, anomaly, cash-flow, and analytics metrics with chronologically backtested forecasting, leave-one-out (LOO) robust anomaly detection with persisted user review states and refund netting, authoritative cash-flow shortage diagnostics, honest measured-only evaluation metrics, and Phase 06 dark/light UI surfaces across `InsightsView` and `AnalyticsView`.

## 2. Baseline Commit and Branch

- **Baseline Commit (`main`):** `e297454` (`feat(ai): deliver privacy-aware financial intelligence`)
- **Upgrade Branch:** `upgrade/18-financial-intelligence`
- **Target Commit Message:** `feat(analytics): validate forecasts and explainable anomaly detection`

## 3. Initial Findings

Inspection of the legacy analytics and forecasting stack uncovered severe mathematical and product-authenticity defects:

1. **Fabricated ML Metrics & Target Leakage (`server/ai_ml.ts`):** `calculateModelEvaluationMetrics()` returned hardcoded constants (`mae: 142.5`, `rmse: 189.2`, `rSquared: 0.84`, `detectionRate: 98.2`, `falsePositiveRate: 1.8`) and did not perform a strict chronological train/test split.
2. **Hardcoded Income/Budget Assumptions & Missing Zero-Spend Days:** Legacy forecasting assumed synthetic sine-wave cycles, hardcoded `75000` income and `60000` monthly budget thresholds, ignored zero-spend calendar days, and fabricated projections even when a user had sparse or empty history.
3. **Unpersisted Anomaly Actions & Self-Masking Outliers:** Legacy `POST /api/anomalies/:id/action` mutated ephemeral state without persisting to PostgreSQL `ai_anomaly_feedback`, did not exclude reversed entries or net matched refunds, and allowed extreme charges to inflate their own category average.
4. **Hidden Cash-Flow Shortages:** Legacy cash-flow projection clamped balances via `Math.max(0, runningBal)`, masking negative projected balances and omitting shortage drivers.
5. **Hardcoded Frontend Copy & Broken Dark Theme (`InsightsView.tsx`, `AnalyticsView.tsx`):** `AnalyticsView.tsx` hardcoded `Jun/Jul/Aug` (`34200`/`39500`/`38000`), `28.3%` savings rate, `4.2 Months` emergency runway, and `₹` ticks; `InsightsView.tsx` hardcoded `"August 2026"`, `"95.0% Forecast Confidence Band"`, `"ARIMA + Holt-Winters Hybrid"`, `"88/100 Health Score"`, and light-only Tailwind classes.

## 4. Files Changed

- **Added:**
  - `server/services/financialIntelligenceService.ts`
  - `tests/unit/financial-intelligence.test.ts`
  - `tests/integration/financial-intelligence.test.ts`
  - `tests/e2e/financial-intelligence.spec.ts`
  - `docs/audits/screenshots/phase-18/01-insights-anomalies-dark.png`
  - `docs/audits/screenshots/phase-18/02-insights-forecast-cashflow-dark.png`
  - `docs/audits/screenshots/phase-18/03-analytics-light.png`
  - `docs/audits/screenshots/phase-18/04-insights-mobile-390.png`
  - `docs/audits/phase-18-report.md`
- **Modified:**
  - `server/types.ts`
  - `server/db/types.ts`
  - `server/db/postgres.ts`
  - `server/db/sqlite.ts`
  - `server/validation/apiSchemas.ts`
  - `server/controllers/dashboardAiController.ts`
  - `server/openapi.ts`
  - `src/types.ts`
  - `src/lib/api.ts`
  - `src/components/insights/InsightsView.tsx`
  - `src/components/analytics/AnalyticsView.tsx`
  - `package.json`

## 5. Implementation Details

1. **Authoritative Daily Expense Series & Chronological 70/30 Backtesting (`server/services/financialIntelligenceService.ts`):**
   - `buildDailyExpenseSeries()` builds a contiguous calendar series explicitly filling zero-spend days (`isMissingZeroDay: true`), excluding reversed and `TRANSFER` records, and netting `REFUND` entries.
   - `buildValidatedSpendingForecast()` enforces an explicit minimum data threshold (`>= 6` active spend days across `>= 14` calendar days). Below threshold it returns `insufficientData: true`, `backtest.status: 'INSUFFICIENT_DATA'`, and `mae: null` rather than fabricating predictions.
   - Above threshold, a strict chronological 70/30 holdout (`trainEndDate < testStartDate`) winsorizes training outliers and compares `Trailing-14D Mean` against `Winsorized EWMA + Day-of-Week Seasonal` on unseen future test dates. Empirical out-of-sample residual quantiles (`P10`/`P90`) construct prediction bands, and budget risk compares projected outflow against the user's real configured PostgreSQL budget.
2. **Leave-One-Out (LOO) Robust Anomaly Detection & Persisted Feedback:**
   - `detectExplainableAnomalies()` excludes reversed transactions, nets matched refunds within 14 days (`refundAdjustedCount`), computes LOO Median, Mean, MAD, and IQR fallback per category (avoiding self-masking and zero-MAD collapse), and avoids false positives on bimodal recurring habits (requiring both robust Z-score and baseline multiplier thresholds) and sparse monthly housing/rent obligations.
   - Activated PostgreSQL/SQLite persistence (`saveAnomalyFeedback`, `getAnomalyFeedbackForUser`) on the existing RLS-protected `ai_anomaly_feedback` table. `POST /api/anomalies/:id/action` supports `CONFIRMED_NORMAL`, `DISMISSED`, `CONFIRMED_SUSPICIOUS`/`REPORTED`, and `CORRECTED_CATEGORY` (which atomically updates the transaction category, re-anchors the local audit hash, and saves a per-user `ai_category_feedback` rule).
   - Wired `loadAuthoritativeAssistantContext()` so `/api/chat` also uses `detectExplainableAnomalies()` with persisted review states.
3. **Authoritative Cash-Flow Shortage Diagnostics & Analytics Summary:**
   - `buildAuthoritativeCashFlowProjection()` computes 30-day trajectories from real PostgreSQL active non-liability account balances, unpaid bills, active subscriptions, active loan EMIs, and observed variable spend, starting from a Day-0 `"Starting Liquid Balance"` anchor and never clamping negative projections. When balance dips `< 0`, `shortage` reports `firstShortageDate`, `lowestProjectedBalance`, `shortfallAmount`, top outflow `drivers`, and plain-English explanation.
   - `buildAuthoritativeAnalyticsSummary()` backs `GET /api/analytics/summary` with real multi-month Fixed vs. Discretionary vs. Net Savings buckets, category distributions, measured savings rate (`null` if no income), emergency runway (`null` if no expenses), weekday/weekend cadence, and fixed/discretionary structure.
   - `computeHonestAnalyticsEvaluation()` backs `GET /api/ai/model-metrics` with strictly measured holdout errors and user-labeled anomaly precision/FPR (`null` + `'UNMEASURED_NO_USER_LABELS'` when unreviewed; `recall: null` with explicit statistical transparency note).
4. **Phase 06 Dark/Light Frontend Reconstruction:**
   - Rebuilt `InsightsView.tsx` and `AnalyticsView.tsx` on `--cl-*` tokens and Phase 06 UI primitives (`FinancialCard`, `MetricStatCard`, `ChartContainer`, `Button`, `StatusBadge`, `EmptyState`, `ErrorState`, `FormField`, `MetricCardsGridSkeleton`, `ChartCardSkeleton`).
   - Disabled Recharts sweep animation (`isAnimationActive={false}`) after initial visual screenshot critique caught partial animation frames.

## 6. Database Migration Details

- **No new SQL migration required (`LATEST_MIGRATION_VERSION` remains `'016'`).**
- Activated durable read/write persistence against the existing RLS-protected `ai_anomaly_feedback` table (`001_initial_schema.sql` + `007_idempotency_and_rls.sql`) across both PostgreSQL (`PostgresAdapter`) and local SQLite (`SqliteAdapter`).

## 7. Security Findings and Resolutions

- **Multi-Tenant IDOR Protection:** `POST /api/anomalies/:id/action` and `POST /api/ai/feedback/anomaly` verify transaction ownership via `adapter.getTransactionForUser(txId, userId)` and return `404` for cross-user anomaly IDs. Verified in PostgreSQL integration test.
- **No-Store Caching & Input Validation:** All financial intelligence endpoints (`GET /api/anomalies`, `/api/forecast`, `/api/cashflow/forecast`, `/api/analytics/summary`, `/api/ai/model-metrics`) emit `Cache-Control: no-store`. `anomalyActionSchema` strictly validates decisions, category allowlists, and note length limits.
- **PostgreSQL RLS Enforcement:** Anomaly feedback and category correction writes remain scoped to `user_id` under active RLS policies.

## 8. Exact Test Commands and Results

| Command | Result | Details |
|---|---|---|
| `npm run format:check` | **PASS** | All formatted files conform to Prettier rules |
| `npm run typecheck` | **PASS** | `tsc --noEmit` exited with code 0 |
| `npx eslint --quiet .` | **PASS** | 0 lint errors |
| `npm run build` | **PASS** | Clean Vite client + esbuild server (`dist/server/index.cjs`) build |
| `npm run test:unit` | **PASS** | 18 test files, **81/81** tests passed (including 7 new Phase 18 unit tests) |
| `npm run test:api` | **PASS** | **7/7** API smoke & contract tests passed |
| `npm run test:analytics` (PostgreSQL 14.20) | **PASS** | **2/2** integration tests passed (sparse insufficient-data guard, chronological 70/30 backtest, refund suppression, persisted review + category correction surviving restart, cross-tenant 404, shortage diagnosis, authoritative analytics) |
| All 19 additional PostgreSQL 14.20 suites (`test:db-integrity`, `test:auth-security`, `test:api-security`, `test:privacy`, `test:dashboard`, `test:accounts`, `test:transactions`, `test:planning`, `test:recurring`, `test:loans`, `test:import`, `test:ocr-voice`, `test:finance`, `test:ai`, `test:pg`, `test:vercel`, `test:login`, `test:crud` 79/79, `test` 35/35) | **PASS** | **20/20** isolated disposable PostgreSQL 14.20 suites passed with zero leftover DBs |
| `npm run test:e2e` | **PASS** | **21/21** Playwright browser tests passed (including Phase 18 E2E across dark, light, and mobile 390×844 viewports with zero console/page errors and `<= 2px` horizontal overflow) |

## 9. Browser Screenshots

All 4 rendered screenshots were inspected via `read_file` and refined across a second critique pass (eliminating bimodal weekend grocery false positives, adding Day-0 cash-flow liquidity anchor, and disabling partial Recharts sweep frames):

- [01-insights-anomalies-dark.png](file:///Users/mayankgautam/Desktop/Secure-Personal-Finance-Management-main/docs/audits/screenshots/phase-18/01-insights-anomalies-dark.png) — 1440×900 dark mode, LOO anomaly card (`25.6x Baseline`, `Z: 204.63σ`) with persisted `Confirmed Normal` state and live measured precision telemetry.
- [02-insights-forecast-cashflow-dark.png](file:///Users/mayankgautam/Desktop/Secure-Personal-Finance-Management-main/docs/audits/screenshots/phase-18/02-insights-forecast-cashflow-dark.png) — 1440×900 dark mode, 30-day seasonal daily spending forecast with empirical P10/P90 bounds and Chronological 70/30 Holdout Backtest panel (`+6.3%` skill vs. naive baseline).
- [03-analytics-light.png](file:///Users/mayankgautam/Desktop/Secure-Personal-Finance-Management-main/docs/audits/screenshots/phase-18/03-analytics-light.png) — 1440×900 light mode, ledger-derived `AnalyticsView` with multi-month Fixed/Discretionary/Savings chart, real savings rate, emergency runway, and observed weekday/weekend cadence.
- [04-insights-mobile-390.png](file:///Users/mayankgautam/Desktop/Secure-Personal-Finance-Management-main/docs/audits/screenshots/phase-18/04-insights-mobile-390.png) — 390×844 mobile dark mode, Projected Cash Shortage alert banner and liquidity curve visibly crossing `$0` with zero horizontal overflow.

## 10. Remaining Risks

- **Small-Sample Volatility:** Users with just 14–21 days of volatile history may still experience wide empirical P10/P90 prediction intervals until multi-month history accumulates; the UI explicitly surfaces both active spend days and holdout MAE so uncertainty remains transparent.
- **Unlabeled Recall:** True anomaly recall cannot be measured without exhaustive ground-truth labels on unflagged transactions; the UI and API explicitly return `recall: null` with a disclosure note.

## 11. Blockers and Unavailable Integrations

- None. All statistical backtesting, LOO outlier scoring, cash-flow projection, and PostgreSQL persistence operate deterministically without external paid APIs.

## 12. Acceptance Criteria Status

| Criterion | Status |
|---|---|
| Sparse history returns explicit insufficient-data response without fabricating metrics | **PASS** |
| Strict chronological 70/30 train-test split compares baseline vs. seasonal model without target leakage | **PASS** |
| Missing zero-spend days filled explicitly; reversed entries excluded; refunds netted | **PASS** |
| LOO Median + MAD anomaly detection avoids self-masking, handles uniform clusters, and suppresses matched refunds | **PASS** |
| Anomaly review actions (`CONFIRMED_NORMAL`, `DISMISSED`, `CONFIRMED_SUSPICIOUS`, `CORRECTED_CATEGORY`) persist in PostgreSQL and enforce cross-tenant isolation | **PASS** |
| Cash-flow projection diagnoses negative shortages accurately with drivers and Day-0 liquidity anchor | **PASS** |
| Precision/FPR reported only when measured from user feedback; hardcoded metrics eliminated from `InsightsView` and `AnalyticsView` | **PASS** |
| Full static, unit, 20 PostgreSQL suites, 21 Playwright E2E, and visual screenshot verification passed | **PASS** |

## 13. Git Commit Hash

- Committed on `upgrade/18-financial-intelligence` and fast-forward merged into local `main` (see `git log -1` after commit).

## 14. Rollback Procedure

```bash
git checkout main
git revert --no-edit <phase-18-commit-sha>
npm run build && npm run test:unit && npm run test:api
```

No destructive schema migrations were applied in Phase 18, so rollback is cleanly reversible at the code layer.

## 15. Recommended Next Phase

- **Phase 19 — Cryptographic Audit Integrity (`upgrade/19-blockchain-integrity`):** Strengthen local cryptographic financial audit integrity with deterministic canonical serialization, exact monetary hashing, ordered ledger writes, append-only correction records, full-chain and individual-record verification, accurate local hash-chain terminology, and isolated tamper demonstrations.
