# CipherLedger AI 3.0 — Phase 00 Feature Matrix

**Audit Date:** 2026-12-30  
**Baseline Commit:** `e8cd3ad` | **Branch:** `upgrade/phase-00-audit`

### Classification Legend
- **working** — Verified end-to-end with real persistence and accurate behavior in local PostgreSQL testing.
- **partially working** — Core happy path functions, but has confirmed persistence gaps, edge-case bugs, security defects, fabricated fields, or missing CRUD actions.
- **broken** — Fails during normal operation, hits non-existent API routes, performs no-op mutations, or fails automated verification.
- **unverified** — Code exists, but no automated or live test verified full end-to-end execution in Phase 00.
- **externally blocked** — Dependent on external cloud credentials/services currently unavailable or paused.

---

## Complete Feature Classification Matrix

| Domain | Feature | Classification | Evidence & Confirmed Gaps |
|---|---|---|---|
| **Auth** | User Registration (`POST /api/auth/register`) | **partially working** | Persists user + profile atomically in PG (`test:vercel` 12/12, `test:login` 20/20), **but** leaks `verificationToken` (`SEC-C03`) and uses spoofable in-memory rate limit (`SEC-H03`, `SEC-H05`) |
| **Auth** | User Login & Session Validation (`/login`, `/me`, `/logout`) | **partially working** | Passes `test:login` (20/20) and cold-start rehydration (`npm test` 35/35), **but** stores token in `localStorage` (`SEC-H01`), accepts `?token=`, and HMAC auto-recreates deleted sessions (`SEC-C07`) |
| **Auth** | Password Change (`/api/auth/password/change`) | **broken** | Only updates in-memory `db.users` and deletes in-memory `db.sessions`; completely lost on PostgreSQL cold start (`SEC-C07`) |
| **Auth** | Forgot & Reset Password (`/forgot-password`, `/reset-password`) | **broken** | Returns raw `resetToken` in unauthenticated API response (`SEC-C02`); `AuthModal` has no UI form to submit a reset token; fails to revoke active tokens in `revoked_tokens` |
| **Auth** | Email Verification (`/verify-email`, `/resend-verification`) | **partially working** | Token consumption works in DB, **but** tokens are leaked directly in API responses (`SEC-C03`) and no email transport exists |
| **Auth** | MFA Setup, Verify, Challenge & Disable (TOTP + Recovery Codes) | **broken** | Setup/verify/disable never persist to PostgreSQL (`SEC-C07`); `/mfa/verify` accepts client-supplied `secret` (`SEC-C09`); no OTP replay protection (`SEC-H06`); `SettingsView` MFA toggle is fake client-only state |
| **Auth** | Remote Session Management (`/api/security/sessions*`) | **broken** | Reads/deletes memory only; does not insert into `revoked_tokens`, so revoked tokens continue authenticating (`SEC-C07`) |
| **Auth** | Permanent Account Deletion (`DELETE /api/account/delete`) | **broken** | Deletes only SQLite + memory, leaving user and all records intact in PostgreSQL (`SEC-C07`) |
| **Accounts** | Accounts CRUD & Balance Summary | **partially working** | Persists in PG (`test:crud`), dependent-record delete safeguard (`409`) works; **but** uses `DOUBLE PRECISION` (`SEC-H02`), 0-row memory fallback, and `GET /:id/transactions` reads memory only |
| **Transactions** | Transactions CRUD, Filtering, Pagination & CSV/JSON Export | **partially working** | Create/read/filter/paginate/export work; **but** CRITICAL IDOR on `accountId` fallback (`SEC-C04`), `PATCH`/`DELETE` non-atomic, no `FOR UPDATE` locks (`SEC-C10`), credit card `available_balance` corrupted, Edit/Delete UI buttons clipped at 1440px |
| **Transactions** | Statement CSV Preview & Import (`/api/import/*`, `/api/transactions/import`) | **partially working** | CSV parsing & duplicate preview work, **but** `/api/import/csv-confirm` never writes to PostgreSQL (`SEC-H12`) and `/api/transactions/import` skips balance updates and swallows DB errors |
| **Transactions** | Bank / UPI Synthetic Sandbox (`/api/sandbox/*`) | **partially working** | Clearly labeled synthetic demo, **but** CRITICAL IDOR on `accountId` (`SEC-C04`), hardcoded `2026-08` dates, and never writes imported transactions to PostgreSQL |
| **Dashboard** | Financial Overview, KPIs & Charts | **partially working** | Renders real demo/user sums, **but** `server/db.ts` hardcodes `currentMonth = '2026-08'` & `monthKeys`, `"Across 8 recorded items"` miscounts expenses, score `44` styled emerald, mobile 360px/390px navbar overflows |
| **Budgets** | Monthly Budgets & Category Progress | **partially working** | CRUD passes in `test:crud`; **but** progress reads memory transactions, object vs array shape mismatch on `categoryBudgets`, no delete control in UI |
| **Goals** | Savings Goals & Contributions | **partially working** | CRUD & contribute pass in `test:crud`; **but** `goal_contributions` table never populated, atomic tx error swallowed, UI lacks edit/delete controls |
| **Bills** | Bills CRUD & One-Click Pay Settlement | **partially working** | Passes `test:crud` when `accountId` supplied; **but** omitted `accountId` causes `NaN` balance bug (`billsRoutes.ts:281`), allows double-paying `PAID` bills, swallows atomic errors |
| **Subscriptions** | Recurring Subscriptions & Burn Analytics | **partially working** | CRUD & status toggles persist in PG (`test:crud`); **but** duplicates legacy memory-only `/api/recurring` system and uses `DOUBLE PRECISION` |
| **Debt / Loans** | Loans CRUD & EMI Payments | **partially working** | Basic CRUD & EMI decrement pass in `test:crud`; **but** DTI uses hardcoded ₹120,000 income, `0%` APR gives `NaN` EMI, omitted `accountId` gives `NaN` balance, `loanType`/`startDate`/`maturityDate` lost in PG, `status='CLOSED'` not written in `payLoanEmiAtomic` |
| **Calendar** | Financial Calendar & `.ics` Export | **partially working** | Aggregates bills/subs/loans and exports ICS, **but** fabricates a fake ₹95,000 salary event for all users, hardcodes `2026-08`, reads memory only, and lacks ICS CRLF escaping |
| **Receipts** | Client-Side Tesseract.js Receipt OCR (`ReceiptScannerModal`) | **unverified** (browser OCR) / **partially working** (server parser) | Client Tesseract worker compiles cleanly (`npm run build`), not exercised with a live receipt image in Phase 00; server `/api/receipt/scan` fabricates ₹450 Cafe Coffee Day fallback and sends unredacted images to Gemini (`SEC-H08`) |
| **Receipts** | Receipt Vault (`/api/receipts/*`) | **broken** | Never persists to PostgreSQL (`SEC-H12`); CRITICAL IDOR on `/link` `accountId` (`SEC-C04`); silently truncates base64 at 500k chars (`SEC-M07`) |
| **Voice** | Voice Expense Parsing (`/api/voice/parse`, `VoiceExpenseModal`) | **partially working** | Passes 27/27 checks in `server/voice_acceptance_test.ts`; **but** fabricates `amount=250` fallback and exposes raw transcript to Gemini prompt injection (`SEC-H08`) |
| **AI / ML** | Categorization, Anomaly Detection, Forecasting & What-If | **partially working** | Deterministic local algorithms pass `test_suite.ts` (20/20); **but** `POST /api/anomalies/:id/action` is a no-op, AI feedback bleeds across tenants in global memory array, `InsightsView` has hardcoded `"88/100"` / `"44% (₹37,800)"` UI figures |
| **AI / ML** | AI Financial Assistant (`/api/chat`) | **partially working** (local) / **externally blocked** (Gemini) | Local grounded engine works; live Gemini 3.7 Flash path is externally blocked (`GEMINI_API_KEY` not configured in local `.env`) and leaks unredacted PII ignoring `aiPersonalizationConsent` (`SEC-H08`) |
| **Audit Chain** | Cryptographic Hash Chain & Verification (`/api/blockchain/*`) | **broken** | **Failed `test:crud` check 74/79 (`Ledger cryptographic Merkle integrity is 100% valid` FAILED)** due to in-memory block sequence collisions across runs; CRITICAL cross-tenant IDOR on `/verify` & `/verify-tx/:id` (`SEC-C05`); inaccurately marketed as Hyperledger Fabric / Raft consensus |
| **Security Center** | Security, Privacy & Compliance Center (`SecurityPrivacyView`) | **broken** | Live runtime crash (`GET /api/security/overview` returns HTML `index.html` → `SyntaxError`); displays false `"100/100 COMPLIANCE"`, `"SOC-2 & GDPR"`, `"PBKDF2-HMAC-SHA256"`, `"45 days"`; backup validate unauthenticated (`SEC-C06`) |
| **Settings** | System Settings & Preferences (`SettingsView`) | **broken** | Save Preferences is a no-op; MFA button toggles React state only; KYC badge & Fabric node status hardcoded; "Encrypted JSON Backup" exports plaintext JSON |
| **KYC** | Identity Verification Simulation (`/api/kyc/*`) | **partially working** | Admin-only review & self-approval 403 guard pass `test:crud`; **but** stores & returns plaintext document numbers (`SEC-H09`), unvalidated `documentImageUri`, hardcoded 96.5% OCR confidence, and unrestricted `/reset` |
| **Reports** | Monthly Financial Reports & PDF Export (`ReportsView`) | **partially working** | Generates monthly summary & SHA-256 seal, **but** defaults to `2026-08`, hardcodes `blockHeight: 42`, and claims 3-peer Raft quorum |
| **Notifications** | Alerts & Notifications (`/api/notifications/*`) | **broken** (in PG prod) | Works in memory only; never persists read/delete/create state to PostgreSQL (`SEC-H12`) |
| **Currency** | Multi-Currency Display & FX Converter | **partially working** | Converter modal works (live FX API or Aug 2026 cached fallback); **but** global currency switcher changes symbol only without converting stored balances |
| **UI / Theme** | Dark-First Theme & Accessible Light Mode | **broken** (missing) | Zero dark mode implementation (`0` `dark:` classes across 42 files); `DESIGN.md` and UI are out of sync |
| **Legal** | Terms of Service & Privacy Policy | **partially working** | Accessible views exist; require legal entity/DPO review, accurate local hash-chain wording, and truthful data-protection claims |
| **Cloud DB & Deploy** | Remote Supabase PostgreSQL & Live Vercel Production | **externally blocked** | Remote Supabase project `awrigilzoolikjbvzvgc` is paused; production deployment not modified or destructively tested in Phase 00 |
