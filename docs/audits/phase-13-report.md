# Phase 13 Audit Report — Debt, Loans, Amortization & Repayment Integrity

## 1. Phase Number and Objective
- **Phase:** Phase 13 (`upgrade/13-debt-loans`)
- **Objective:** Upgrade debt and loan tracking with exact minor-unit reducing-balance amortization schedules (including `0% APR` zero-interest loans), fixed vs. variable interest rate models, prepayment savings simulations, account-reconciled atomic repayments (`AMORTIZED_INSTALLMENT` and `PRINCIPAL_REDUCTION`), authentic Debt-to-Income (DTI) computation, explicit lender projection disclosures, and a redesigned dark/light fintech interface.

## 2. Baseline Commit and Branch
- **Baseline commit:** `4d1ab85` (`main` after Phase 12 fast-forward merge)
- **Active branch:** `upgrade/13-debt-loans`
- **Target roadmap commit:** `feat(loans): complete debt tracking and repayment calculations`

## 3. Initial Findings
1. **Hardcoded Fake DTI & Interest Rate Fallbacks (`server/routes/loansRoutes.ts`):** `GET /api/loans` hardcoded `monthlyIncome = 120000` and defaulted `weightedInterestRate = 10.5` when no active loans existed, fabricating debt-to-income ratios for users without recorded income.
2. **Zero-Interest Loan Division-by-Zero:** EMI calculation previously computed `(P * r * (1+r)^n) / ((1+r)^n - 1)` without guarding `r === 0`, producing `NaN` for `0% APR` promotional installment loans.
3. **Unpersisted Loan Metadata:** `loan_type`, `rate_type`, `start_date`, `maturity_date`, and `notes` were ignored in `saveLoan` and hardcoded in `getLoanForUser` (`loanType: 'PERSONAL_LOAN'`, current date for start/maturity). `l.remainingMonths || 48` also coerced `0` remaining months back to `48`.
4. **Missing Repayment Guards & Allocation Modes:** `payLoanEmiAtomic` lacked `LOAN_ALREADY_CLOSED`, `ACCOUNT_ARCHIVED`, and `OVERPAYMENT_EXCEEDS_BALANCE` guards and only deducted full payment directly from principal without supporting interest-plus-principal amortized installment splits.
5. **Legacy UI & Hardcoded Currency (`src/components/debt/DebtTrackerView.tsx`):** Hardcoded `₹`, light-only Tailwind classes, `window.confirm` / `alert()`, no amortization table or balance curve, no prepayment simulator, and no lender estimation disclaimer.
6. **Pre-v012 Schema Audit Edge Case (`server/db/backupRestore.ts`):** `collectMonetarySums` queried `recurring_occurrences` unconditionally, which threw during legacy v005-to-latest migration tests before migration `012` existed.

## 4. Files Changed
- `server/db/migrations/013_loans_amortization_and_rate_model.sql` *(new)* — Adds `loan_type`, `rate_type` (`FIXED` | `VARIABLE`), `start_date`, `maturity_date`, `notes`, and `0 <= interest_rate <= 100` / valid `rate_type` CHECK constraints.
- `server/db/migrations/index.ts` — Registered migration `013` and bumped `LATEST_MIGRATION_VERSION` to `'013'`.
- `server/db/backupRestore.ts` — Added `to_regclass` existence check in `collectMonetarySums` for schema-version resilience on pre-v012 legacy schemas.
- `server/services/loanService.ts` *(new)* — Exact minor-unit amortization schedule generator, `0% APR` EMI formula, half-up per-period rounding with final-installment residual cent reconciliation, lump-sum + extra-monthly prepayment simulator, repayment allocation (`PRINCIPAL_REDUCTION` & `AMORTIZED_INSTALLMENT`), rate/tenure validators, and `LENDER_PROJECTION_DISCLAIMER`.
- `server/db/types.ts`, `server/db/postgres.ts`, `server/db/sqlite.ts` — Added `getLoansForUser`, full loan metadata persistence/hydration (`mapLoanRow`), and upgraded `payLoanEmiAtomic` with `principalReduction`, `LOAN_ALREADY_CLOSED`, `ACCOUNT_ARCHIVED`, and `OVERPAYMENT_EXCEEDS_BALANCE` guards.
- `server/routes/loansRoutes.ts` — Rebuilt on authoritative DB queries, real income-derived DTI (`null` when no income recorded), `0%` weighted APR when empty, `GET /api/loans/:id/amortization`, `POST /api/loans/:id/prepayment-preview`, idempotent `POST /api/loans` and `POST /api/loans/:id/payment`, and full HTTP error mapping.
- `server/types.ts`, `src/types.ts`, `src/lib/api.ts` — Added `LoanRateType`, `PAID_OFF` status alignment, amortization/prepayment TypeScript contracts, and API client helpers.
- `src/components/debt/DebtTrackerView.tsx` — Rebuilt with Phase 06 dark/light primitives, Planning Projection Notice banner, 4 authentic KPI cards, `Fixed APR` / `Variable APR` badges, Amortization Schedule & Prepayment Simulator modal with Recharts remaining-principal curve (`isAnimationActive={false}`), Amortized vs. Principal Prepay modal with live split preview and Full Payoff shortcut, auto-synced maturity dates, and accessible delete dialog.
- `package.json` — Bumped version to `3.0.0-phase13` and added `"test:loans"`.
- `tests/unit/loans-amortization.test.ts` *(new)* — 7 unit tests covering rate/tenure validation, `0% APR` residual reconciliation, fixed vs. variable schedules, prepayment savings, and repayment allocation/overpayment blocking.
- `tests/integration/loans-repayment.test.ts` *(new)* — PostgreSQL integration test covering invalid APR/tenure rejection, `0% APR`, variable-rate schedules, authentic DTI (`null` before income, exact after), prepayment preview, amortized installment payment with exact linked-account debit, overpayment/archived-account rejection, early payoff auto-closure, duplicate payoff `409`, and cross-user IDOR (`404`).
- `tests/e2e/loans-debt.spec.ts` *(new)* — Playwright E2E flow across dark desktop, light desktop, amortization/prepayment modal, and mobile `390×844` zero-overflow verification.

## 5. Implementation Details
- **Minor-Unit Exact Amortization:** All principal, interest, EMI, and closing balances compute in integer cents (`toMinorUnits` / `fromMinorUnits`), with documented half-up monthly interest rounding and exact final-installment reconciliation guaranteeing `closingBalance === 0.00` and `sum(principal) === openingBalance`.
- **Backward Compatibility Preserved:** `POST /api/loans/:id/payment` accepts both `paymentAmount` and legacy `amount`, defaulting `paymentMode` to `'PRINCIPAL_REDUCTION'` so existing CRUD automation (`450000 - 12500 = 437500`) continues passing without modification while the UI defaults interest-bearing loans to `'AMORTIZED_INSTALLMENT'`.
- **Atomic Account Reconciliation:** `payLoanEmiAtomic` locks both the loan row and funding account row (`FOR UPDATE` in PostgreSQL), debits the funding account by the full `paymentAmount` (interest + principal), reduces `loans.outstanding_balance` by exact `principalReduction`, records the linked ledger transaction, audit event, and SHA-256 blockchain anchor atomically, and transitions the loan to `CLOSED` with `remaining_tenure_months = 0` upon full payoff.

## 6. Database Migration Details
- **Migration:** `013_loans_amortization_and_rate_model.sql`
- **Changes:** Idempotent `ALTER TABLE loans ADD COLUMN IF NOT EXISTS` for `loan_type`, `rate_type`, `start_date`, `maturity_date`, and `notes`; idempotent CHECK constraints `chk_loans_rate_type_valid` (`FIXED` | `VARIABLE`) and `chk_loans_interest_rate_bounds` (`0 <= interest_rate <= 100`).
- **SQLite Parity:** Matching columns added to `CREATE TABLE IF NOT EXISTS loans` and `alterStatements` in `server/db/sqlite.ts`.

## 7. Security Findings and Resolutions
- **IDOR Protection:** All loan routes (`GET`, `PUT/PATCH`, `DELETE`, `GET /amortization`, `POST /prepayment-preview`, `POST /payment`) scope queries strictly to `WHERE id = $1 AND user_id = $2` and return `404` for unauthorized IDs (verified in PostgreSQL integration tests).
- **Overpayment & Closed-Loan Replay Defense:** Row-locked transactional checks prevent negative balances, overpayments (`400 OVERPAYMENT_EXCEEDS_BALANCE`), debits against archived accounts (`409 ACCOUNT_ARCHIVED`), and post-closure payments (`409 LOAN_ALREADY_CLOSED`).
- **Idempotency:** Loan creation and payment endpoints enforce durable `Idempotency-Key` protection.

## 8. Exact Test Commands and Results
| Command / Suite | Result |
|---|---|
| `npm run format:check` | **PASS** |
| `npm run typecheck` (`tsc --noEmit`) | **PASS** (0 errors) |
| `npx eslint --quiet .` | **PASS** (0 errors) |
| `npm run build` | **PASS** (`vite build` + `esbuild`) |
| `npm run test:unit` | **PASS** (13 files, 54/54 tests) |
| `npm run test:api` | **PASS** (7/7 tests) |
| `npm run test:e2e` | **PASS** (16/16 Playwright specs) |
| `DATABASE_URL=... npm run test:loans` (PG 14.20) | **PASS** (1/1 comprehensive test) |
| `DATABASE_URL=... npm run test:recurring` (PG 14.20) | **PASS** (1/1) |
| `DATABASE_URL=... npm run test:planning` (PG 14.20) | **PASS** (2/2) |
| `DATABASE_URL=... npm run test:transactions` (PG 14.20) | **PASS** (2/2) |
| `DATABASE_URL=... npm run test:accounts` (PG 14.20) | **PASS** (1/1) |
| `DATABASE_URL=... npm run test:dashboard` (PG 14.20) | **PASS** (2/2) |
| `DATABASE_URL=... npm run test:privacy` (PG 14.20) | **PASS** (6/6) |
| `DATABASE_URL=... vitest run tests/integration/database-integrity.test.ts` | **PASS** (7/7) |
| `DATABASE_URL=... vitest run tests/integration/auth-security.test.ts` | **PASS** (6/6) |
| `DATABASE_URL=... vitest run tests/integration/api-security.test.ts` | **PASS** (6/6) |
| `DATABASE_URL=... npm run test:pg` | **PASS** (36/36) |
| `DATABASE_URL=... npm test` | **PASS** (35/35) |
| `DATABASE_URL=... npm run test:crud` | **PASS** (79/79) |
| `DATABASE_URL=... npm run test:vercel` | **PASS** (12/12) |

## 9. Browser Screenshots
All 4 captured screenshots in `docs/audits/screenshots/phase-13/` were visually inspected via `read_file`:
- `docs/audits/screenshots/phase-13/loans-amortization-dark.png` — Amortization & Prepayment Simulator modal showing `Variable APR · 8.5%`, explicit rate/rounding policies, prepayment savings (`$1,016.70`, `14 months`), KPI summary, and crisp remaining-principal curve.
- `docs/audits/screenshots/phase-13/loans-desktop-dark.png` — `1440×900` dark portfolio view showing Planning Projection Notice, 4 real KPIs (`$15,832.74`, `$673.51`, `7.86%`, `8.4% Healthy`), and both Variable-APR and 0%-APR cards.
- `docs/audits/screenshots/phase-13/loans-desktop-light.png` — `1440×900` light portfolio view with crisp contrast and equal card spacing.
- `docs/audits/screenshots/phase-13/loans-mobile-light.png` — `390×844` mobile layout with zero horizontal overflow.

Visual critique caught and fixed 2 real issues before completion: replaced a decorative `Sparkles` icon in the Prepayment Simulator header with `Calculator`, and auto-synced `maturityDate` with `tenureMonths` when adding new loans.

## 10. Remaining Risks
- Amortization projections assume standard monthly compounding (`APR / 12`) and do not model daily-reducing actual/365 bank day-count conventions, prepayment penalty fees, or lender-specific escrow charges; this is explicitly disclosed in both the UI banner and API responses.
- Variable-rate facilities project forward using the user's currently recorded APR until updated manually when their lender adjusts the benchmark rate.

## 11. Blockers and Unavailable Integrations
- Live external lender/credit-bureau payoff quote APIs are not integrated (out of scope and require paid third-party banking aggregators); manual loan entry and reconciliation are fully operational.

## 12. Acceptance Criteria Status
- [x] Reducing-balance amortization schedule with exact minor-unit rounding & final-installment reconciliation.
- [x] Zero-interest (`0% APR`) loans handled without `NaN` or division errors.
- [x] Fixed vs. variable rate assumptions persisted and disclosed prominently.
- [x] Early payoff and lump-sum/extra-monthly prepayment savings simulator operational.
- [x] Atomic repayments reconcile loan principal, linked account balance, transaction history, and audit ledger; overpayments, archived accounts, and closed loans are rejected.
- [x] Authentic income-derived DTI (`null` when no income exists) with zero fabricated fallback figures.
- [x] Full unit, PostgreSQL integration, acceptance, CRUD, Vercel, and Playwright E2E verification passing 100%.

## 13. Git Commit Hash
- Committed on `upgrade/13-debt-loans` as `feat(loans): complete debt tracking and repayment calculations` and fast-forward merged into local `main` (see `git log -1`).

## 14. Rollback Procedure
```bash
git checkout main
git reset --hard 4d1ab85
```
If rolling back the database schema on a fresh environment, drop constraints `chk_loans_rate_type_valid` and `chk_loans_interest_rate_bounds`, drop columns `loan_type`, `rate_type`, `start_date`, `maturity_date`, `notes` from `loans`, and remove version `'013'` from `schema_migrations`.

## 15. Recommended Next Phase
- Proceed to **Phase 14 (`upgrade/14-statement-import`)**: Secure CSV / bank statement ingestion, column mapping, duplicate detection, atomic/resumable import history, rollback, and spreadsheet formula-injection prevention on CSV exports.
