# CipherLedger AI 3.0 — Phase 00 UI & Component Inventory

**Audit Date:** 2026-12-30  
**Baseline Commit:** `e8cd3ad` | **Branch:** `upgrade/phase-00-audit`  
**Frontend Stack:** React `19.0.1`, Vite `6.2.3`, Tailwind CSS `v4.1.14`, Recharts `3.10.1`, Lucide React `0.546.0`, Motion `12.23.24`, Tesseract.js `7.0.0`, jsPDF `4.2.1`  
**Theme Status:** **Light-mode only (`0` `dark:` utility classes across all 42 `src/` files; `src/index.css` is 1 line: `@import "tailwindcss";`)** — contradicts `DESIGN.md` (which specifies a Dark-First `#0a0d14` obsidian palette with Indigo accents) and Master Directive Section 6 (Dark-First + Accessible Light Mode).

---

## 1. Pages & Navigation Tab Inventory (22 `NavigationTab` States in `src/App.tsx`)

> **Routing Note:** The app uses React state (`activeTab` in `AuthContext`) rather than URL routing (`window.location.pathname` / History API). Browser back/forward buttons, deep links (e.g., `/transactions`, `/privacy`), and page refreshes always reset to `'dashboard'` (authenticated) or `'landing'` (unauthenticated).

| # | Tab ID | Component | Lines | Primary API Calls | Verified Baseline UI Issues |
|---|---|---|---:|---|---|
| 1 | `landing` | `src/components/landing/LandingPage.tsx` | 183 | None | Light-only; 3-card feature row still present (`baseline-landing-1440.png`); static `"All Systems Operational"` badge (unverified) |
| 2 | `dashboard` | `src/components/dashboard/DashboardView.tsx` | 953 | `getDashboard` | **Mobile 360px/390px navbar overflow (`innerWidth: 468px`)**; `NEEDS_ATTENTION` badge clips & uses emerald green for score `44`; `"Across 8 recorded items"` uses truncated `recentTransactions.length`; hardcoded period context |
| 3 | `accounts` | `src/components/accounts/AccountsView.tsx` | 885 | `getAccounts`, `create/update/deleteAccount`, `getAccountTransactions`, sandbox APIs | Uses `window.confirm`; sandbox import doesn't persist to PostgreSQL |
| 4 | `transactions` | `src/components/transactions/TransactionsView.tsx` | 1,184 | `getTransactions`, CRUD, `importTransactions`, `previewCategorization`, `getAccounts` | **Right-side `Verify`/`Edit`/`Delete` action buttons clipped at 1440px** (`baseline-transactions-1440.png`); uses `window.confirm`; no loading/error banner on failed save/delete |
| 5 | `import` | `src/components/import/StatementImportView.tsx` | 386 | `previewCSV`, `confirmCSVImport`, `getAccounts` | Imported rows lost on PostgreSQL cold start (`importRoutes` skips PG) |
| 6 | `calendar` | `src/components/calendar/CalendarView.tsx` | 300 | `getCalendarEvents`, `downloadCalendarIcs` | Displays fabricated ₹95,000 salary event for all users; hardcoded `2026-08` default |
| 7 | `bills` | `src/components/bills/BillsView.tsx` | 652 | `getBills`, `create/update/delete/payBill`, `getAccounts` | Uses `window.confirm`; no double-pay disable guard if already paid |
| 8 | `subscriptions` | `src/components/subscriptions/SubscriptionsView.tsx` | 555 | `getSubscriptions`, CRUD, `updateSubscriptionStatus`, `getAccounts` | Uses `window.confirm`; separate from legacy `/api/recurring` used by `InsightsView` |
| 9 | `debt` | `src/components/debt/DebtTrackerView.tsx` | 674 | `getLoans`, CRUD, `recordLoanPayment`, `getAccounts` | Displays fabricated DTI based on hardcoded ₹120,000 income; uses `window.confirm` |
| 10 | `receipts` | `src/components/receipts/ReceiptsVaultView.tsx` | 695 | `getReceipts`, `upload/update/delete/link/unlinkReceipt`, `getAccounts`, `getTransactions` | Vault never persists to PostgreSQL; uses `window.confirm` |
| 11 | `assistant` | `src/components/assistant/AiAssistantView.tsx` | 370 | `sendChatMessage` | Renders LLM output directly; no uncertainty badge or PII consent notice |
| 12 | `budgets` | `src/components/budgets/BudgetsView.tsx` | 503 | `getBudgets`, `create/updateBudget`, `getDashboard` | No delete budget button wired; relies on `2026-08` dashboard data |
| 13 | `goals` | `src/components/goals/GoalsView.tsx` | 433 | `getGoals`, `createGoal`, `contributeToGoal` | No edit or delete goal controls in UI despite backend supporting both |
| 14 | `insights` | `src/components/insights/InsightsView.tsx` | 1,171 | `getInsights`, `getAnomalies`, `getForecast`, `simulateWhatIf`, `getBudget/GoalRecommendations`, `getCashFlowForecast`, `getRecurring`, `getModelMetrics`, `getAiTestSuite` | Hardcoded `"88/100"` & `"44% (₹37,800)"` display strings; `updateAnomalyAction` hits no-op endpoint |
| 15 | `analytics` | `src/components/analytics/AnalyticsView.tsx` | 153 | `getDashboard` | Minimal wrapper over dashboard metrics; light-only charts |
| 16 | `blockchain` | `src/components/blockchain/BlockchainAuditView.tsx` | 702 | `auditBlockchain`, `getBlockchainBlocks`, `getBlockchainStatus`, `verifyBlock`, `simulateTamper`, `resetTamper` | Describes local SHA-256 chain as Fabric channel / Raft consensus (`7` Fabric refs); exposes global blocks |
| 17 | `security` | `src/components/security/SecurityPrivacyView.tsx` | 1,315 | `getSecurityOverview` **(BROKEN 404→HTML!)**, `getSessions`, `getSecurityLogs`, MFA, Backup, Privacy, Tamper | **Live runtime `SyntaxError` on load**; displays false `"DESIGNED WITH SOC-2 & GDPR PRINCIPLES"`, `"Aegis Defensive Shield: 100/100"`, false `"PBKDF2-HMAC-SHA256"` / `"45 days"`, and Fabric Raft claims (`baseline-security-1440.png`); right tab clipped |
| 18 | `kyc` | `src/components/kyc/KycView.tsx` | 506 | `getKycStatus`, `submitKyc`, `reviewKyc`, `resetKyc` | Hardcodes fake `ocrExtractedData.confidence: 96.5`; renders reviewer approve/reject buttons for non-admin users (which correctly fail 403); uses `window.confirm` |
| 19 | `reports` | `src/components/reports/ReportsView.tsx` | 382 | `getMonthlyReport` | Claims 3-peer Raft quorum consensus (`ReportsView.tsx:374`); hardcoded `blockHeight: 42` from API |
| 20 | `settings` | `src/components/settings/SettingsView.tsx` | 346 | `exportUserData` ONLY | **FAKE CONTROLS:** `Save Security & App Preferences` is a no-op; MFA toggle flips React state only; `KYC LEVEL 2 (VERIFIED)` hardcoded; `Fabric Ledger Node: Raft (3/3 Nodes Active)` hardcoded; `"Export Full Encrypted JSON Backup"` exports plaintext JSON (`baseline-settings-1440.png`) |
| 21 | `terms` | `src/components/legal/TermsOfServiceView.tsx` | 112 | None | Contains legal counsel placeholders; references Hyperledger Fabric |
| 22 | `privacy` | `src/components/legal/PrivacyPolicyView.tsx` | 117 | None | Claims zero-PII and encrypted storage contradicted by `SEC-H08`/`SEC-H09`; references Hyperledger Fabric |

---

## 2. Shared Layout, Modals, Context & Utility Modules (20 Files)

| File | Lines | Role | Notable Audit Findings |
|---|---:|---|---|
| `src/App.tsx` | 229 | Root router & modal orchestrator | `isAddTxModalOpen` in `AuthContext` has **no global modal rendered in `App.tsx`**; light-only `bg-slate-50`; no ErrorBoundary |
| `src/context/AuthContext.tsx` | 393 | Auth, navigation, global modal & notification state | Stores session token in `localStorage` (`8` occurrences); no theme/dark-mode state; `isMfaEnabled` setter lets `SettingsView` toggle MFA client-side only |
| `src/lib/api.ts` | 924 | Fetch client (`ApiClient`) | Reads `localStorage` token; 3 dead/mismatched endpoints (`/api/security/overview`, `/api/auth/mfa/toggle`, `/api/blockchain/tamper-test`); no timeout/abort/retry/idempotency support |
| `src/lib/utils.ts` | 73 | Formatting (`formatCurrency`, `formatDate`, `truncateHash`, `CATEGORY_COLORS`) | Currency conversion not applied when switching currency selector — only changes symbol/locale while keeping raw numeric value! |
| `src/lib/ocr/tesseractService.ts` | 145 | Local browser Tesseract.js OCR worker | Real client-side OCR; downloads traineddata from external CDN on first scan |
| `src/lib/ocr/receiptParser.ts` | 376 | Client-side receipt text parser | Heuristic regex parser |
| `src/components/layout/Navbar.tsx` | 392 | Top sticky bar, search trigger, currency selector, notifications, profile menu | **Causes mobile 360px/390px horizontal overflow** (`baseline-dashboard-360.png`); displays static `"TLS 1.3 Active"` badge |
| `src/components/layout/Sidebar.tsx` | 214 | Left navigation sidebar & mobile drawer | 18 nav links; light-only; no dark-mode toggle |
| `src/components/layout/DemoBanner.tsx` | 85 | Demo mode indicator & reset button | References Hyperledger Fabric |
| `src/components/layout/GlobalQuickActionMenu.tsx` | 189 | Quick action popover (`+`) | Triggers receipt/voice/currency/navigation |
| `src/components/auth/AuthModal.tsx` | 371 | Login, Signup, MFA, Forgot Password modal | Prefills demo credentials in dev; stores unused `resetToken` from leaked API response; no Reset Password UI form |
| `src/components/onboarding/OnboardingModal.tsx` | 435 | Post-registration onboarding wizard | Calls `PATCH /api/profile/onboarding` which is memory-only on backend |
| `src/components/chat/AiAssistantDrawer.tsx` | 232 | Slide-over AI chat drawer | Duplicate chat UI logic alongside `AiAssistantView` |
| `src/components/transactions/ReceiptScannerModal.tsx` | 885 | Client Tesseract.js OCR scanner modal | Saves directly as transaction (`createTransaction`) rather than Receipt Vault |
| `src/components/transactions/VoiceExpenseModal.tsx` | 920 | Web Speech API voice entry modal | Graceful fallback when microphone unsupported; calls `/api/voice/parse` |
| `src/components/currency/CurrencyConverterModal.tsx` | 303 | Live/baseline FX calculator modal | Functional via `/api/exchange-rates` |
| `src/components/common/CommandMenu.tsx` | 241 | `⌘K` keyboard command palette | Functional keyboard navigation |
| `src/components/common/VerifyModal.tsx` | 272 | Transaction SHA-256 verification modal | Calls `/api/blockchain/verify`; references Fabric simulation |
| `src/components/common/ExplainModal.tsx` | 89 | AI score/insight explanation modal | Functional presentation modal |
| `src/components/common/ProductWalkthrough.tsx` | 182 | 5-step guided product tour | Navigates live tabs; not triggered automatically |
| `src/components/common/Skeleton.tsx` | 89 | Modular skeleton loaders | Light-only `bg-slate-200` pulse blocks |

---

## 3. Baseline Multi-Viewport & Visual Inspection Results

Measured live against built production bundle (`node dist/server.cjs`, `NODE_ENV=production`, disposable local PostgreSQL) using Headless Chrome CDP across all 6 target viewports:

| Target Viewport | Measured `innerWidth` | Measured `scrollWidth` | Result | Visual / Functional Notes |
|---|---:|---:|---|---|
| **360 × 800** | `468 px` | `468 px` | **FAIL (Mobile Zoom-Out Overflow)** | Navbar right icons/avatar overflow 360px viewport by `+108px`, forcing browser zoom-out (`docs/audits/screenshots/baseline-dashboard-360.png`) |
| **390 × 844** | `469 px` | `469 px` | **FAIL (Mobile Zoom-Out Overflow)** | Same navbar overflow (`+79px`) forcing viewport zoom-out (`docs/audits/screenshots/baseline-dashboard-390.png`) |
| **768 × 1024** | `768 px` | `768 px` | **PARTIAL** | No horizontal overflow; `NEEDS_ATTENTION` text clips inside emerald score box (`docs/audits/screenshots/baseline-dashboard-768.png`) |
| **1024 × 768** | `1024 px` | `1024 px` | **PASS (Layout)** | Desktop sidebar pins cleanly; no horizontal overflow |
| **1440 × 900** | `1440 px` | `1440 px` | **PARTIAL** | Dashboard fits cleanly (`baseline-dashboard-1440.png`); Transactions table clips Edit/Delete buttons off right edge (`baseline-transactions-1440.png`); Security view logs JSON parse error & clips tab strip (`baseline-security-1440.png`) |
| **1920 × 1080** | `1920 px` | `1920 px` | **PASS (Layout)** | Centered `max-w-7xl` container scales cleanly (`baseline-dashboard-1920.png`); light-only |

### Bundle Size & Accessibility Baseline
- **Client JS Bundle:** `dist/assets/index-DabdcZP6.js` is **2,592.78 kB** (`552.84 kB` gzipped) — **5× Vite's 500 kB chunk warning threshold** with zero lazy-loaded view chunks.
- **Dark Mode:** Not implemented (`0` `dark:` classes; `index.html` and `src/index.css` hardcode `bg-slate-50 text-slate-900`).
- **Accessibility:** No `axe-core` audit runner installed yet; multiple icon-only buttons lack `aria-label`; modals lack focus traps; `window.confirm()` used across 7 views; low-contrast `text-[9px]`/`text-[10px]` labels (`< 12px` rule violation); `prefers-reduced-motion` not implemented.
