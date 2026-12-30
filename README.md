# CipherLedger AI 3.0 — Secure Personal Finance Management System

<div align="center">

![Version](https://img.shields.io/badge/Version-3.0.0-0f172a?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6?style=flat-square)
![React](https://img.shields.io/badge/React-19.0-0ea5e9?style=flat-square)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-19%20Migrations%20%2B%20RLS-336791?style=flat-square)
![npm audit](https://img.shields.io/badge/npm%20audit-0%20Vulnerabilities-10b981?style=flat-square)
![WCAG](https://img.shields.io/badge/Accessibility-WCAG%202.2%20AA-10b981?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-64748b?style=flat-square)

**A PostgreSQL-backed personal finance platform combining exact monetary accounting, multi-account net-worth tracking, explainable financial analytics, privacy-redacted AI assistance, and a local SHA-256 append-only audit hash chain.**

[Architecture](docs/ARCHITECTURE.md) · [Deployment Guide](docs/DEPLOYMENT_GUIDE.md) · [Env Reference](docs/ENV_REFERENCE.md) · [User Manual](docs/USER_MANUAL.md) · [Release Notes 3.0](docs/RELEASE_NOTES_3.0.md) · [Known Limitations](docs/KNOWN_LIMITATIONS.md) · [Design System](DESIGN.md)

</div>

---

## Visual Showcase

Screenshots captured from the running application using synthetic demonstration data:

### Unified Net Worth & Liquidity Dashboard
![CipherLedger AI Operational Dashboard](docs/screenshots/dashboard.png)

### Transaction Management & Audit Anchoring
![Transactions Ledger Table](docs/screenshots/transactions.png)

### Category Budgets & Savings Goals
![Category Budgets and Savings Goals](docs/screenshots/budgets-goals.png)

### Explainable AI Financial Insights
![AI Financial Insights](docs/screenshots/ai-insights.png)

### Local SHA-256 Audit Ledger
![Cryptographic Audit Ledger](docs/screenshots/audit-ledger.png)

### Responsive Mobile & PWA Experience
![Responsive Mobile Viewport](docs/screenshots/mobile-view.png)

---

## What CipherLedger AI 3.0 Delivers

### Financial Core & Accounting Integrity
- **Exact Monetary Storage (`NUMERIC(18,2)`):** All monetary columns in PostgreSQL use fixed-point `NUMERIC(18,2)` paired with server-side minor-unit arithmetic (`server/core/money.ts`) and atomic SQL transactions (`SELECT ... FOR UPDATE`).
- **Multi-Account Net Worth:** Checking, savings, cash, investment, and credit card accounts with credit utilization tracking, archival safeguards, and atomic balance conservation.
- **Atomic Transactions, Transfers & Reversals:** Double-entry paired inter-account transfers, `Idempotency-Key` duplicate prevention, refund/reversal flows, and reconciliation checks.
- **Budgets, Rollover & Savings Goals:** Monthly category budgets with alert thresholds plus savings goals supporting linked account contributions, withdrawals, and contribution history.
- **Durable Recurring Bills & Subscriptions:** Idempotent billing occurrence schedules preventing duplicate payments under concurrency, plus renewal pricing alerts.
- **Debt & Loan Amortization:** Fixed/variable loan schedules, extra lump-sum/monthly prepayment simulations, and linked EMI repayment accounting.
- **Statement Import & Rollback:** CSV statement parsing with UTF-8 BOM handling, formula-injection neutralization, duplicate detection, and atomic batch rollback.
- **Secure Receipt Vault & Voice Entry:** Client-side Tesseract.js OCR with magic-byte validated AES-256-GCM encrypted private file storage and deterministic voice-transcript parsing with manual review.
- **Currency Conversion & Calendar Export:** Transparent exchange-rate metadata and RFC 5545-escaped iCalendar (`.ics`) exports.
- **Authoritative Reports & Durable Notifications:** Scoped monthly, annual, account, tax-summary, and net-worth reports with PDF/CSV exports and idempotent persistent notifications.

### Security, Privacy & Cryptographic Audit
- **Hardened Authentication & MFA:** Argon2id/high-cost password hashing, `HttpOnly; SameSite=Lax` opaque session cookies with double-submit CSRF protection (`cl_csrf` / `X-CSRF-Token`), RFC 6238 TOTP (`otpauth`) with AES-256-GCM encrypted secrets, atomic TOTP replay rejection, single-use salted recovery codes, and out-of-band email verification & password recovery.
- **Multi-Tenant Isolation:** Row-Level Security (RLS) across 23 tenant-owned PostgreSQL tables, route-level ownership checks, and tenant-scoped SQL deletes (`WHERE id = $1 AND user_id = $2`).
- **PostgreSQL TLS & Outbound SSRF Protection:** Non-localhost PostgreSQL connections enforce `rejectUnauthorized: true` by default (`server/db/tls.ts`); outbound webhook URLs are validated against loopback, RFC1918, IPv4-mapped IPv6, and cloud metadata targets (`server/core/ssrf.ts`).
- **Privacy & Data Protection:** Server-side PII redaction and explicit consent gating before any external AI API call, AES-256-GCM encrypted private files with short-lived download tickets, configurable retention cleanup, personal data export, and permanent account erasure.
- **Local Append-Only SHA-256 Audit Chain:** Serialized via database advisory locks (`appendLedgerBlockAtomic`) with canonical hash verification, signed checkpoints, and an isolated synthetic tamper sandbox that never modifies real financial records. *(This is a local cryptographic hash chain stored in PostgreSQL, not a decentralized blockchain network.)*
- **Zero Public Backend Exposure:** Separated build outputs emit frontend assets to `dist/client` and backend bundles to `dist/server`; zero `.cjs`, `.map`, or `.env` files are served publicly.

### UI/UX, Accessibility & Performance
- **Dark-First Fintech Design System (`DESIGN.md`):** Coherent dark (`#090D12`) and light themes, tabular numerals, command palette, privacy balance masking, and responsive layouts verified across `360px`–`1920px`.
- **WCAG 2.2 AA & Privacy-Hardened PWA:** Verified across Chromium, Firefox, and WebKit with `@axe-core/playwright` (`0` critical/serious violations), plus a service worker (`public/sw.js`) strictly caching static assets only (zero `/api/*` or financial document caching).
- **Optimized Bundle & Database Performance:** Route-level code splitting (`294 kB` / `46 kB` gzip entry bundle, `0` chunks over `500 kB`), lazy loading of `jspdf`/`tesseract.js`/`@google/genai`, and composite PostgreSQL indexes (`019_performance_scalability_indexes.sql`).

---

## Prerequisites & Local Quickstart

- **Node.js:** `>= 20` (tested on Node `22.x`)
- **npm:** `>= 10` (canonical lockfile: `package-lock.json`)
- **PostgreSQL:** `14+` (recommended for production parity; SQLite fallback is supported for isolated local development only when `DATABASE_URL` is unset)

```bash
# 1. Clone repository
git clone https://github.com/Mayyank04/Secure-Personal-Finance-Management-2.0.git
cd Secure-Personal-Finance-Management-2.0

# 2. Install exact dependencies
npm ci

# 3. Configure environment
cp .env.example .env
# Edit .env with your local PostgreSQL DATABASE_URL and a 32+ char SESSION_SECRET

# 4. Run PostgreSQL migrations (19 versioned migrations)
npm run db:migrate

# 5. Start development server
npm run dev
```

For production builds:

```bash
npm run build
npm start
```

---

## Verification & Quality Gates

All automated suites run locally against isolated disposable PostgreSQL databases and local builds:

```bash
npm run typecheck           # Strict TypeScript check (tsc --noEmit)
npm run lint                # ESLint across src/, server/, tests/
npm run format:check        # Prettier verification
npm audit                   # Dependency vulnerability audit (0 vulnerabilities)
npm run test:unit           # 23 Vitest unit & static SAST hygiene suites (123 tests)
npm run test:api            # Supertest API foundation & contract smoke suite
npm run build               # Separated client (dist/client) + server (dist/server) build
npm run test:pentest        # Adversarial PostgreSQL penetration test suite
npm run test:dr             # PostgreSQL backup, wipe, restore & HTTP 503 outage DR test
npm run test:release-journey # Complete 19-journey multi-user PostgreSQL acceptance test
npm run test:e2e            # 24 Chromium Playwright E2E + axe-core WCAG 2.2 AA specs
npm run test:e2e:cross-browser # Chromium + Firefox + WebKit WCAG 2.2 AA & PWA checks
```

Database operations CLI:

```bash
npm run db:migrate          # Apply pending PostgreSQL migrations idempotently
npm run db:backup -- ./backups/snapshot.json
npm run db:restore -- ./backups/snapshot.json
npm run db:reconcile        # Verify NUMERIC columns, RLS coverage & monetary sums
```

---

## Documentation Index

- [System Architecture](docs/ARCHITECTURE.md)
- [Deployment Guide](docs/DEPLOYMENT_GUIDE.md)
- [Environment Variable Reference](docs/ENV_REFERENCE.md)
- [User Manual](docs/USER_MANUAL.md)
- [Release Notes (v3.0.0)](docs/RELEASE_NOTES_3.0.md)
- [Known Limitations & Compliance Disclaimers](docs/KNOWN_LIMITATIONS.md)
- [Operations: Deployment & Environments](docs/operations/DEPLOYMENT_AND_ENVIRONMENTS.md)
- [Operations: Incident Response & DR](docs/operations/INCIDENT_RESPONSE_AND_DR.md)
- [Phase 00–25 Audit Reports](docs/audits/)

## Legal Notice

CipherLedger AI is an academic/demonstration personal finance software platform. It is not a regulated bank, broker, licensed financial advisor, or certified KYC provider. See [Known Limitations](docs/KNOWN_LIMITATIONS.md) and the in-app Terms of Service and Privacy Policy pages.
