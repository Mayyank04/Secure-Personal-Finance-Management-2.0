# CipherLedger AI 3.0 — User Manual

## 1. Getting Started

1. **Create an Account:** Open the landing page and select **Get Started** to register with your name, email, strong password, and preferred operating currency (`INR`, `USD`, `EUR`, or `GBP`).
2. **Verify Email:** Follow the verification link delivered via the configured email provider. Verification tokens are never displayed in API responses.
3. **Complete Onboarding:** Set your monthly income range, primary spending categories, and privacy preferences across the 4-step onboarding guide (resumable across refreshes).
4. **Explore Safely:** Use the navigation sidebar (desktop) or floating bottom navigation bar (mobile), press `⌘K` / `Ctrl+K` for the Command Palette, toggle **Dark / Light Mode**, or toggle **Privacy Mode** to mask visible balances on shared screens.

---

## 2. Managing Accounts & Transactions

- **Accounts:** Add Bank Checking, Savings, Cash, Investment, or Credit Card accounts with opening balances and optional credit limits. Net worth updates automatically across liquid assets and credit/loan liabilities. Archiving an account prevents new postings while preserving historical records.
- **Transactions:** Record Income, Expense, Refund, or inter-account Transfers. Every balance update runs atomically so account balances and transaction ledgers stay reconciled.
- **Edits & Safe Reversals:** Edit transaction categories/descriptions inline or reverse posted transactions cleanly without losing audit lineage.
- **Statement Import:** Upload bank CSV statements via **Statement Import**. Review parsed rows, inspect duplicate warnings, commit the batch atomically, or roll back an entire import batch in one click if a wrong file was uploaded.

---

## 3. Planning, Obligations & Debt

- **Budgets:** Define monthly spending limits overall and per category with warning thresholds (`normal`, `high`, `critical`) and rollover visibility.
- **Savings Goals:** Track target dates and progress with linked account contributions, partial withdrawals, and full contribution histories.
- **Bills & Subscriptions:** Manage recurring monthly/quarterly/annual obligations. Paying a bill or renewing a subscription posts the linked transaction atomically and protects against accidental double payment.
- **Loans & Debt Tracker:** Track Home, Vehicle, Education, Personal, or Credit Card debt with amortization schedules, prepayment savings simulations (extra lump-sum or extra monthly payments), and linked EMI repayments.
- **Financial Calendar & Currency Converter:** View scheduled bills, renewals, EMIs, and posted activity on a monthly calendar, export `.ics` calendar feeds, and convert amounts using live/cached FX rates with source timestamps.

---

## 4. Fast Capture: Receipt OCR & Voice Entry

- **Receipt Scanner & Vault:** Upload PNG, JPEG, WebP, or PDF receipts (up to 5 MB). Client-side Tesseract.js OCR extracts merchant, date, and totals for your review before saving. Receipt attachments are encrypted at rest (`AES-256-GCM`) in the private file vault and served only via short-lived expiring download tokens.
- **Voice Expense Entry:** Speak or type natural expense notes (e.g., *"Paid 450 rupees for coffee at Blue Tokai"*). Low-confidence or noisy inputs are explicitly flagged for manual review — CipherLedger never fabricates amounts or merchants.

---

## 5. AI Assistant, Forecasts & Anomaly Detection

- **Grounded AI Assistant:** Ask natural questions about your spending, budgets, cash flow, or savings goals. CipherLedger grounds answers in your real database records and distinguishes observed facts from projections. External Gemini requests require your explicit **AI Personalization** and **Data Sharing** privacy consent and strip PII on the server before transmission.
- **Forecasts & Anomalies:** View projected cash flow, category trend forecasts, and statistically grounded spending anomalies (`MAD`/Z-score baselines) with plain-language explanations and thumbs-up/down feedback controls.

---

## 6. Audit Ledger, Reports & Notifications

- **Cryptographic Audit Ledger:** Inspect per-transaction SHA-256 verification proofs, append-only revision histories, full chain verification, signed ledger checkpoints, and an interactive **Tamper Simulation Sandbox** (isolated synthetic data that never alters your real accounts).
- **Reports & Exports:** Generate Monthly, Annual, Account Statement, Tax Summary, and Net Worth reports and export sanitized CSV or formatted PDF summaries.
- **Notifications:** Review bill reminders, budget warnings, and security alerts, mark items read, and configure alert preferences.

---

## 7. Security, Privacy & PWA Settings

- **Multi-Factor Authentication (MFA):** Enroll an RFC 6238 authenticator app (Google Authenticator, 1Password, Authy) using the generated QR code and store your single-use recovery codes offline.
- **Session Management:** Inspect active sessions and revoke individual devices or all other sessions immediately.
- **Encrypted Backups & Personal Data Export:** Download password-protected AES-256-GCM backups (signed with Ed25519), export a portable JSON copy of your personal data via expiring download ticket, or permanently erase your account (requires password and MFA confirmation if enabled).
- **Installable PWA:** Install CipherLedger AI as an app on desktop or mobile. The service worker caches static UI assets only and never caches `/api/*` responses or personal financial data.
