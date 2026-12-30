# CipherLedger AI 3.0 — System Architecture

## 1. High-Level Architecture

CipherLedger AI 3.0 uses a decoupled full-stack TypeScript architecture designed to run identically as a standalone Node.js server (`dist/server/index.cjs`) or as a Vercel serverless API (`api/index.ts`) paired with a static React SPA/PWA (`dist/client`).

```
┌──────────────────────────────────────────────────────────────────────┐
│                   Browser Client (dist/client)                       │
│  React 19 + TypeScript + Tailwind CSS v4 + Recharts + Motion         │
│  Lazy modules: Tesseract.js (OCR), jsPDF (PDF), Recharts views       │
│  Service Worker (public/sw.js): static shell ONLY, zero API caching  │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │ HTTPS · HttpOnly Cookie (cl_session)
                                   │ + Double-Submit CSRF (X-CSRF-Token)
                                   │ + Idempotency-Key on financial writes
┌──────────────────────────────────▼───────────────────────────────────┐
│                 Express API Layer (server.ts / api/index.ts)         │
│  Middleware: Correlation ID -> Security Headers (CSP/HSTS) -> CORS   │
│  -> Body Limits -> Request Safety -> Authenticate -> Zod Validation  │
│  -> Controllers & Route Modules -> Domain Services -> Error Handler  │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │ IDatabaseAdapter (parameterized SQL)
        ┌──────────────────────────┴──────────────────────────┐
        ▼                                                     ▼
┌────────────────────────────────────────┐   ┌────────────────────────────────┐
│   PostgreSQL 14+ (Production Primary)  │   │  SQLite (sql.js, Dev/Test Only)│
│ • 19 versioned migrations (001–019)    │   │ • Isolated local dev & unit    │
│ • NUMERIC(18,2) monetary columns       │   │ • Prohibited in production     │
│ • RLS enabled on 23 tenant tables      │   │   (fail-closed HTTP 503)       │
│ • SELECT ... FOR UPDATE balance locks  │   └────────────────────────────────┘
│ • Advisory-locked append-only ledger   │
│ • TLS rejectUnauthorized: true default │
└────────────────────────────────────────┘
```

## 2. Backend Module Layout

- **`api/index.ts`** — Vercel serverless entry adapter wrapping the Express app; avoids eager full-DB memory hydration on cold starts.
- **`server/config/env.ts`** — Zod-validated environment configuration with production fail-closed checks (`SESSION_SECRET`, `DATABASE_URL`, exact `ALLOWED_ORIGINS`).
- **`server/core/`** — Structured redacted JSON logger (`logger.ts`), correlation-aware typed error hierarchy (`errors.ts`), integer minor-unit arithmetic (`money.ts`), outbound SSRF URL guard (`ssrf.ts`), and HTTP helpers (`http.ts`).
- **`server/middleware/`** — Request correlation IDs (`correlationId.ts`), strict CSP/HSTS/no-store headers & exact-origin CORS (`securityHeaders.ts`), cookie/CSRF double-submit enforcement (`cookiesAndCsrf.ts`), DB-backed session authentication (`authenticate.ts`), idempotency locking (`idempotency.ts`), route classification & safety (`requestSafety.ts`), Zod schema validation (`validate.ts`), and centralized safe error serialization (`errorHandler.ts`).
- **`server/db/`** — `IDatabaseAdapter` contract (`types.ts`), PostgreSQL adapter (`postgres.ts`), SQLite dev/test adapter (`sqlite.ts`), TLS verification builder (`tls.ts`), 19 embedded migrations (`migrations/index.ts`), migration runner (`runMigrations.ts`), and transactional logical backup/restore/reconciliation engine (`backupRestore.ts`).
- **`server/controllers/` & `server/routes/`** — Auth (`authController.ts`), dashboard/AI/analytics (`dashboardAiController.ts`), audit/security/privacy/backups (`blockchainSecurityController.ts`), private encrypted files (`privateFileController.ts`), health/FX (`healthController.ts`), isolated dev demo (`demoController.ts`), and domain routers for accounts, transactions, budgets, goals, bills, subscriptions, loans, statement imports, receipts, calendar, reports, notifications, and simulated KYC.
- **`server/services/`** — Pure business logic & domain services: dashboard aggregation, account lifecycle, budget/goal calculations, recurring schedules, loan amortization, statement CSV parsing, currency rates, calendar ICS generation, privacy-redacted AI assistant, statistical forecasting & `O(N log N)` leave-one-out anomaly detection, reports generation, durable notifications, PII redaction, AES-256-GCM private file storage, retention cleanup, and email delivery.

## 3. Data Integrity & Security Boundaries

1. **Financial Atomicity:** Balance-changing operations (`createTransactionAtomic`, `updateTransactionAtomic`, `deleteTransactionAtomic`, `createTransferAtomic`, `reverseTransactionAtomic`, `payBillAtomic`, `renewSubscriptionAtomic`, `payLoanEmiAtomic`, `contributeGoalAtomic`, `withdrawGoalAtomic`, `commitImportBatchAtomic`, `rollbackImportBatchAtomic`) execute inside PostgreSQL transactions using `SELECT ... FOR UPDATE` locks and SQL-side `NUMERIC(18,2)` arithmetic.
2. **Multi-Tenant Isolation:** Three layered defenses protect every tenant record:
   - Authenticated `req.userId` derived strictly from DB-validated session tokens (never request body/query).
   - Route/service ownership validation plus tenant-scoped SQL predicates (`WHERE id = $1 AND user_id = $2`).
   - PostgreSQL Row-Level Security (RLS) policies on all 23 tenant-owned tables.
3. **Cryptographic Key Hierarchy:**
   - Passwords: high-cost salted hashing (`server/security.ts`).
   - Sessions & tokens: CSPRNG opaque tokens stored as SHA-256 digests in PostgreSQL; instant DB revocation.
   - MFA secrets (`enc:v1:...`), sensitive KYC fields (`enc:pii:v1:...`), and private binary attachments (`CLPF1`): AES-256-GCM with HKDF-SHA256 domain-separated subkeys (`MFA_ENCRYPTION_KEY`, `DATA_ENCRYPTION_KEY`, `BACKUP_ENCRYPTION_KEY`).
   - Ledger checkpoints & encrypted backup archives: Ed25519 signatures backed by persistent `SIGNING_PRIVATE_KEY_PEM`.
4. **Local Append-Only Audit Hash Chain (`server/blockchain.ts`):**
   - Serialized via PostgreSQL advisory lock inside `appendLedgerBlockAtomic()`.
   - Stores canonical SHA-256 digests without PII, tracks append-only revision history (`revisionNumber`, `previousRecordHash`, `supersedesRecordId`), and supports signed checkpoints and an isolated synthetic tamper sandbox.
   - Explicitly labeled across UI and API as a **local PostgreSQL-backed hash chain** rather than a decentralized blockchain network.

## 4. Build & Artifact Separation

- `npm run build:client` (Vite) outputs static frontend bundles to `dist/client/` with route-level lazy chunks (`React.lazy`) and dynamic imports for heavy libraries (`jspdf`, `tesseract.js`).
- `npm run build:server` (esbuild) outputs the standalone Node.js server bundle to `dist/server/index.cjs`.
- `vercel.json` serves static files strictly from `dist/client` and routes `/api/*` to `api/index.ts`, guaranteeing server code, source maps, and `.env` files are never publicly downloadable.
