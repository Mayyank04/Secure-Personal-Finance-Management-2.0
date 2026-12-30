# CipherLedger AI 3.0 — Phase 00 Security Findings Report

**Audit Date:** 2026-12-30  
**Baseline Commit:** `e8cd3ad` (`main`) | **Audit Branch:** `upgrade/phase-00-audit`  
**Security Baselines:** OWASP ASVS v4.0.3 & OWASP API Security Top 10 (2023)  
**Status:** Read-only assessment completed (no application code altered in Phase 00)

---

## Executive Summary

| Severity | Count | Primary Themes |
|---|---:|---|
| **Critical** | 10 | Public exposure of backend bundle & source map (`dist/server.cjs*`), password reset & verification token leaks in API responses, multi-tenant IDOR/BOLA across transactions/receipts/sandbox/blockchain verification, unauthenticated backup validation & unsigned restore bypass, persistent storage bypass for account deletion/password change/session revocation, critical `vite` & `proxy-addr` dependency CVEs |
| **High** | 12 | `localStorage` session token storage + query-string token acceptance, `DOUBLE PRECISION` floating-point money, unconditional `X-Forwarded-For` IP trust, broken CORS wildcard/suffix & protocol validation, MFA client-supplied secret + non-constant-time TOTP + no OTP replay guard, in-memory security state across Vercel serverless instances, PostgreSQL TLS `rejectUnauthorized: false`, plaintext KYC document numbers & unvalidated image URIs, raw PII sent to Gemini API without consent check, broken `/api/security/overview` & unauthenticated demo endpoints |
| **Medium** | 8 | Hardcoded backup encryption key, ephemeral Ed25519 keys regenerated per cold start, missing `Content-Security-Policy` & `Strict-Transport-Security` headers, non-constant-time HMAC signature checks & predictable token payloads, missing `AND user_id = $2` defense-in-depth on SQL deletes, `DELETE /api/kyc/reset` available to all users, unvalidated receipt base64 truncation & SVG/XSS upload risk, `seedDemoAccount()` wiping all tenants in memory |
| **Low** | 4 | Dead weak 10k-iteration PBKDF2-SHA256 method in `server/db.ts`, Swagger UI loaded from external CDN without SRI, ICS calendar CRLF injection hazard, prefilled demo credentials in `AuthModal` dev mode |
| **Total** | **34** | **All 14 mandatory Phase 00 investigation areas audited with line-level evidence** |

---

## Critical Findings

### SEC-C01 — Public Exposure of Compiled Backend Server Bundle and Full Source Map
- **Severity:** Critical | **OWASP:** API8:2023 Security Misconfiguration, ASVS V14.2
- **Files:** `package.json:8`, `vercel.json:4`, `server.ts:2712-2716`
- **Evidence:**
  - `package.json:8` runs `esbuild server.ts --bundle --platform=node --format=cjs --packages=external --sourcemap --outfile=dist/server.cjs`, writing `dist/server.cjs` (715,298 bytes) and `dist/server.cjs.map` (1,186,972 bytes, containing full unminified TypeScript source code for `server.ts` and `server/*`) directly into `dist/`.
  - `vercel.json:4` sets `"outputDirectory": "dist"` (Vercel serves static assets in `outputDirectory` prior to SPA rewrites).
  - `server.ts:2713` mounts `app.use(express.static(distPath))` over the same `dist/` directory.
  - **Live Local Proof (`NODE_ENV=production`):**
    - `GET http://127.0.0.1:4011/server.cjs` → **HTTP 200 OK** (`715,298 bytes`)
    - `GET http://127.0.0.1:4011/server.cjs.map` → **HTTP 200 OK** (`1,186,972 bytes`)
- **Impact:** Any unauthenticated user can download the entire backend codebase, hardcoded fallback secrets (`DEFAULT_BACKUP_SECRET`, `aegis_fintech_session_hmac_secret_2026`), internal route definitions, SQL queries, and security logic directly from the live origin.
- **Remediation:** Separate frontend static output (`dist/client`) from backend server output (`dist/server`), disable public source maps for backend bundles (or keep outside static roots), update `vercel.json` `outputDirectory` to `dist/client`, and add a CI regression test asserting `/server.cjs` and `/server.cjs.map` are never present in the public static directory.

### SEC-C02 — Password Reset Token Returned Directly in Unauthenticated API Response
- **Severity:** Critical | **OWASP:** API2:2023 Broken Authentication, ASVS V2.5
- **Files:** `server.ts:1309-1356`, `src/lib/api.ts:154`, `src/components/auth/AuthModal.tsx:89-93`
- **Evidence:**
  - `POST /api/auth/forgot-password` generates a valid 32-byte `resetToken`, persists it in `password_reset_tokens`, and immediately returns it in the JSON body (`server.ts:1352`: `resetToken: resetToken || undefined`).
- **Impact:** Complete **zero-interaction account takeover** of any user whose email address is known: an attacker calls `POST /api/auth/forgot-password`, reads `resetToken` from the HTTP response, and immediately calls `POST /api/auth/reset-password` to set a new password. Also enables **account enumeration** because `resetToken` is present only when the account exists.
- **Remediation:** Never return `resetToken` in HTTP responses or server logs. Store only a SHA-256 hash of the reset token in PostgreSQL, deliver the raw token exclusively via an out-of-band transactional email provider (or gated local dev test sink unavailable in production), and return an identical response shape and timing regardless of whether the email exists.

### SEC-C03 — Email Verification Tokens Returned Directly in API Responses
- **Severity:** Critical | **OWASP:** API2:2023 Broken Authentication, ASVS V2.5
- **Files:** `server.ts:747`, `server.ts:1495`, `src/lib/api.ts:112`, `src/lib/api.ts:175`
- **Evidence:**
  - `POST /api/auth/register` (`server.ts:747`) returns `verificationToken: verifyToken` in JSON.
  - `POST /api/auth/resend-verification` (`server.ts:1495`) returns `verificationToken: verifyToken` in JSON.
- **Impact:** Completely defeats email ownership verification: any caller can register any victim's email address and immediately call `POST /api/auth/verify-email` with the returned token.
- **Remediation:** Remove `verificationToken` from both API responses, store hashed verification tokens in PostgreSQL, and deliver verification links out-of-band.

### SEC-C04 — Cross-Tenant IDOR / BOLA on Account Mutation via Transactions, Receipts, and Sandbox Import
- **Severity:** Critical | **OWASP:** API1:2023 Broken Object Level Authorization, ASVS V4.2
- **Files:** `server/routes/transactionsRoutes.ts:242-246`, `server/routes/transactionsRoutes.ts:624`, `server/routes/receiptsRoutes.ts:183`, `server/routes/sandboxRoutes.ts:84`
- **Evidence:**
  - `transactionsRoutes.ts:242-246`: When `adapter.getAccountForUser(accountId, userId)` returns `null` (because `accountId` belongs to another tenant), code falls back to `db.accounts.get(accountId)` **without checking `targetAccount.userId === userId`**, then executes `createTransactionAtomic` updating `data.account.userId`'s account!
  - `receiptsRoutes.ts:183`: `const targetAccount = accountId ? db.accounts.get(accountId) : ...` performs no ownership check before deducting balance via `db.updateAccountBalance(targetAccount.id, ...)`.
  - `sandboxRoutes.ts:84`: `let targetAccount = accountId ? db.accounts.get(accountId) : ...` performs no ownership check before crediting/debiting `targetAccount`.
  - `transactionsRoutes.ts:624`: `POST /api/transactions/import` accepts arbitrary `raw.accountId` without verifying ownership.
- **Impact:** Any authenticated attacker can debit or credit another user's financial accounts or link fraudulent transactions to another user's account ID.
- **Remediation:** Remove all unverified in-memory `db.accounts.get()` fallbacks; require every `accountId` reference to be resolved exclusively through parameterized SQL `WHERE id = $1 AND user_id = $2` inside the active PostgreSQL transaction, returning HTTP 404/403 on mismatch.

### SEC-C05 — Cross-Tenant IDOR and Global Data Leakage on Audit Ledger Verification Endpoints
- **Severity:** Critical | **OWASP:** API1:2023 BOLA, API3:2023 Broken Object Property Level Authorization
- **Files:** `server.ts:2048-2076`, `server.ts:2208-2269`
- **Evidence:**
  - `POST /api/blockchain/verify` (`server.ts:2208`) and `GET /api/blockchain/verify-tx/:id` (`server.ts:2241`) look up `db.transactions.get(id)` with **zero check that `tx.userId === req.userId`**, and return `canonicalPayload` containing the victim's `userId`, `date`, `amount`, `type`, `category`, and `merchant`.
  - `GET /api/blockchain/audit` (`server.ts:2048`) and `GET /api/blockchain/blocks` (`server.ts:2060`) return global records/blocks across all tenants.
  - `GET /api/blockchain/verify-block/:blockNumber` (`server.ts:2265`) has **no `authenticate` middleware** at all.
- **Impact:** Any authenticated user who guesses or obtains a transaction ID can read another user's private transaction details (`canonicalPayload`) and all users' ledger activity metadata.
- **Remediation:** Enforce `tx.userId === req.userId` on all transaction verification endpoints, scope audit history and blocks strictly to the authenticated user (or admin role), require authentication on block verification, and omit PII from cross-tenant block metadata.

### SEC-C06 — Unauthenticated Backup Validation Oracle and Unverified Unencrypted Backup Restore Bypass
- **Severity:** Critical | **OWASP:** API2:2023, API5:2023, ASVS V6.2
- **Files:** `server.ts:2398-2553`, `server/security.ts:261-294`
- **Evidence:**
  - `POST /api/security/backup/validate` (`server.ts:2398`) has **no `authenticate` middleware**. When `passphrase` is omitted, `decryptAES256GCM` falls back to the hardcoded `DEFAULT_BACKUP_SECRET = 'aegis-fintech-master-vault-encryption-key-2026'` (`server/security.ts:261`), returning `parsed.user?.email`, `transactionCount`, `budgetCount`, and `accountCount` to any unauthenticated caller.
  - `POST /api/security/backup/restore` (`server.ts:2483`) accepts **unencrypted base64 payloads** whenever `backupContainer.encryptionMeta` is omitted, **never checks the Ed25519 signature**, and checks `if (parsed.userId && parsed.userId !== userId)` (bypassed if `parsed.userId` is omitted!). It also overwrites `db.*` in memory without persisting to PostgreSQL.
- **Impact:** Unauthenticated decryption oracle for default-key backups; forged/tampered plaintext backup injection; complete data loss of restored records on serverless cold start.
- **Remediation:** Require authentication on `/validate`, require a user-supplied passphrase or managed KMS key (delete hardcoded `DEFAULT_BACKUP_SECRET`), reject unencrypted payloads in `/restore`, enforce mandatory cryptographic signature verification, validate schema via Zod, and persist restores atomically in PostgreSQL.

### SEC-C07 — Critical Auth & Account Mutations Bypass PostgreSQL Persistence and Session Revocation
- **Severity:** Critical | **OWASP:** API2:2023, ASVS V3.3
- **Files:** `server.ts:441-461`, `server.ts:1264-1307`, `server.ts:1402-1408`, `server.ts:1527-1627`, `server.ts:1924-1969`, `server.ts:2588-2635`
- **Evidence:**
  - `POST /api/auth/password/change` (`server.ts:1264`) mutates `db.users` and `db.sessions` **in memory only** — never writes the new password hash or session deletions to PostgreSQL.
  - `POST /api/security/mfa/verify` (`server.ts:1527`) and `POST /api/security/mfa/disable` (`server.ts:1590`) only call `persistentSqlite.syncFromMemoryDb(db)` — never call `adapter.updateUser()` in PostgreSQL!
  - `DELETE /api/security/sessions/:id` (`server.ts:1924`), `POST /api/security/sessions/revoke-all` (`server.ts:1949`), and `POST /api/auth/reset-password` (`server.ts:1402`) do **not** record revoked tokens in `revoked_tokens`. Because `authenticate` (`server.ts:441-461`) re-hydrates a fresh session from any valid HMAC token missing from `sessions` (unless present in `revoked_tokens`), **revoked remote sessions and pre-reset tokens remain valid until 24-hour expiry!**
  - `DELETE /api/account/delete` (`server.ts:2609`) calls `persistentSqlite.deleteUserAccountPermanently(userId)` instead of `adapter.deleteUserAccountPermanently(userId)` — a "permanently deleted" user survives in PostgreSQL and returns on next cold start!
- **Impact:** Revoked sessions continue working; password changes and MFA toggles vanish across Vercel cold starts; deleted user accounts remain stored in PostgreSQL (violating privacy/erasure guarantees).
- **Remediation:** Persist every auth mutation directly through `IDatabaseAdapter` (PostgreSQL) inside transactions; remove automatic session resurrection in `authenticate`; require every session token to exist as an active row in PostgreSQL `sessions` (plus `revoked_tokens` / `token_version` invalidation on password change, reset, revoke-all, and account deletion).

### SEC-C08 — Critical Supply-Chain Vulnerabilities in Installed Dependencies (`npm audit`)
- **Severity:** Critical | **OWASP:** API8:2023, ASVS V14.2
- **Files:** `package.json`, `package-lock.json`
- **Evidence:** Running `npm ci && npm audit` reported **19 vulnerabilities (2 Critical, 11 High, 6 Moderate)**:
  - **Critical:** `vite` (`^6.2.3`, direct dependency — arbitrary filesystem read outside `server.fs.allow`, cross-origin script execution via custom middleware, network-exposed dev server RCE), `proxy-addr` (transitive via `express` — IP spoofing via IPv4-mapped IPv6).
  - **High:** `@vercel/node` (direct), `body-parser`, `dompurify` (DOM XSS via `jspdf`), `es-toolkit` (template code injection), `path-to-regexp` (ReDoS), `undici` (request smuggling, TLS validation bypass, CRLF/cookie injection), `ws`, `@fastify/busboy`, `brace-expansion`, `tar` (`node-tar`).
  - **Moderate:** `ajv`, `glob`, `minimatch`, `qs`, `semver`, `@vercel/static-config`.
- **Impact:** Known exploitable CVEs in HTTP parsing, DOM sanitization, proxy IP handling, and dev/build toolchain.
- **Remediation:** Upgrade `vite`, `express` (and `proxy-addr`/`body-parser`), `jspdf`/`dompurify`, `@vercel/node`, and transitive dependencies in Phase 01/02, remove duplicate `bun.lock`, and gate CI with `npm audit --audit-level=high`.

### SEC-C09 — Client-Supplied MFA Secret Accepted During MFA Activation
- **Severity:** Critical | **OWASP:** API2:2023, ASVS V2.8
- **Files:** `server.ts:1538-1565`, `src/lib/api.ts:547`
- **Evidence:**
  - `POST /api/security/mfa/verify` reads `const { code, secret, recoveryCodes } = req.body;` and executes `const targetSecret = secret || (user as any).pendingMfaSecret;`.
  - It also accepts client-supplied `recoveryCodes` and saves `(user as any).pendingMfaSecret` only in process memory during `/setup`.
- **Impact:** An attacker with temporary session access can enroll an arbitrary attacker-chosen TOTP secret and attacker-chosen recovery codes without calling `/setup`; simultaneously, legitimate users on multi-instance Vercel serverless fail `/verify` if `/setup` hit a different worker.
- **Remediation:** Persist `pending_mfa_secret` (encrypted at rest) and hashed `pending_recovery_codes` with a short TTL in PostgreSQL during `/setup`; strictly ignore any `secret` or `recoveryCodes` provided in `req.body` on `/verify`; require current password re-authentication before enabling MFA.

### SEC-C10 — Non-Transactional, Race-Prone Financial Mutations & Corrupted Credit Card Balances
- **Severity:** Critical | **OWASP:** API6:2023 Unrestricted Access to Sensitive Business Flows, ASVS V11.1
- **Files:** `server/db/postgres.ts:655-942`, `server/routes/transactionsRoutes.ts:360-560`, `server/routes/billsRoutes.ts:276-349`, `server/routes/loansRoutes.ts:295-378`
- **Evidence:**
  - `createTransactionAtomic`, `payBillAtomic`, `payLoanEmiAtomic` compute `newBalance = account.currentBalance - amount` in Node.js **outside any `SELECT ... FOR UPDATE` lock**, then overwrite `current_balance = $1, available_balance = $2`.
  - Concurrent requests cause lost balance updates (classic TOCTOU race condition).
  - `payBillAtomic` and `POST /api/bills/:id/pay` do not check if `bill.status === 'PAID'` — duplicate requests double-debit accounts.
  - `billsRoutes.ts:281-282` and `loansRoutes.ts:309-310` assign raw snake_case SQL rows (`current_balance`) to `targetAccount` when `accountId` is omitted, making `targetAccount.currentBalance - amount` evaluate to `NaN`, and `.catch(...)` swallows the DB failure while returning HTTP 200!
  - `transactionsRoutes.ts` `PATCH /:id` and `DELETE /:id` do not use atomic transactions at all.
- **Impact:** Financial balance corruption, double-spend / double-payment under retry or concurrency, silent write failures returning HTTP 200.
- **Remediation:** Execute all monetary mutations inside PostgreSQL transactions using `SELECT ... FOR UPDATE`, SQL-side arithmetic (`current_balance = current_balance + $delta`), proper credit card `available_balance = GREATEST(0, credit_limit + current_balance)`, idempotency keys (`Idempotency-Key` header + unique DB constraint), and state-transition guards (`WHERE status != 'PAID'`).

---

## High Findings

### SEC-H01 — Session Tokens Stored in `localStorage` and Accepted via URL Query String
- **Severity:** High | **OWASP:** ASVS V3.4, V3.5, API2:2023
- **Files:** `src/lib/api.ts:24, 833`, `src/context/AuthContext.tsx:124, 149, 165, 184, 198, 213, 230, 245`, `server.ts:418`
- **Evidence:**
  - Session bearer tokens are persisted in `localStorage` under `'fintech_session_token'`.
  - `server.ts:418` accepts session tokens in URL query parameters (`(req.query.token as string)`).
- **Impact:** Any XSS vulnerability (including via transitive `dompurify` CVEs or unescaped AI/markdown output) immediately exfiltrates the session token. Query-string tokens leak into Vercel access logs, browser history, proxies, and `Referer` headers.
- **Remediation:** Migrate browser sessions to `HttpOnly; Secure; SameSite=Lax` (or `Strict`) cookies paired with double-submit / synchronizer-token CSRF protection; remove `req.query.token` support completely.

### SEC-H02 — PostgreSQL `DOUBLE PRECISION` Used for All Monetary Columns
- **Severity:** High | **OWASP:** Financial Integrity / Master Directive Section 4
- **Files:** `server/db/migrations/index.ts:62-215`, `server/database.ts:154-275`, `server/db/sqlite.ts`
- **Evidence:** All financial amounts (`opening_balance`, `current_balance`, `available_balance`, `credit_limit`, `amount`, `total_budget`, `target_amount`, `current_amount`, `monthly_contribution`, `principal`, `outstanding_balance`, `interest_rate`, `emi_amount`, `tax_amount`, `previous_amount`) use `DOUBLE PRECISION` in PostgreSQL and `REAL` in SQLite, paired with JS IEEE-754 floating-point math.
- **Impact:** Binary floating-point rounding drift (`0.1 + 0.2 !== 0.3`) across repeated ledger updates, reconciliation mismatches, and invalid canonical hash calculations across serialized float representations.
- **Remediation:** Migrate all monetary columns to `NUMERIC(18, 4)` (or explicit `BIGINT` minor units) with `CHECK` constraints, and perform exact decimal/minor-unit arithmetic in the domain service layer.

### SEC-H03 — Unconditional Trust of Spoofable `X-Forwarded-For` and `X-Real-IP` Headers
- **Severity:** High | **OWASP:** API4:2023 Unrestricted Resource Consumption, ASVS V13.1
- **Files:** `server.ts:72-84`
- **Evidence:** Custom middleware reads `req.headers['x-forwarded-for'].split(',')[0].trim()` unconditionally and overwrites `req.ip` without configuring Express `trust proxy`.
- **Impact:** Any attacker can spoof `X-Forwarded-For: <random-ip>` per request to completely bypass IP-based rate limiting on login, registration, MFA challenge, password reset, and CSV import, and forge `last_login_ip` / audit log IP addresses.
- **Remediation:** Delete custom `Object.defineProperty(req, 'ip', ...)` middleware; configure `app.set('trust proxy', 1)` strictly behind Vercel/known single reverse proxy; apply rate limiting by both trusted proxy IP and normalized account identifier (email/userId).

### SEC-H04 — Permissive CORS Wildcard, Subdomain Suffix Bug, and Missing Scheme Verification
- **Severity:** High | **OWASP:** API8:2023 Security Misconfiguration, ASVS V14.5
- **Files:** `server.ts:127-165`, `.env.example:40`
- **Evidence:**
  - `.env.example:40` sets `ALLOWED_ORIGINS=...,https://*.vercel.app` — granting credentialed CORS access (`Access-Control-Allow-Credentials: true`) to **every** Vercel deployment worldwide (including attacker-hosted `https://evil.vercel.app`).
  - `server.ts:138-142`: `suffix = allowed.slice(allowed.indexOf('*.') + 1)` yields `".vercel.app"`, then `parsed.hostname.endsWith(suffix.slice(1))` checks `endsWith("vercel.app")` — matching **unaffiliated domains like `https://evilvercel.app`** and **ignoring protocol (`http://`)**!
  - `server.ts:136, 152-155`: If `allowed === '*'`, it reflects arbitrary `Origin` WITH `Access-Control-Allow-Credentials: true` (classic credentialed CORS bypass).
- **Impact:** Cross-origin attackers can read authenticated API responses and execute cross-origin authenticated requests when cookies or credentials are enabled.
- **Remediation:** Enforce exact origin allowlist matching (`protocol + host + port`), forbid `*.vercel.app` in production, never reflect `*` alongside `Access-Control-Allow-Credentials: true`, and validate `Origin` strictly.

### SEC-H05 — In-Memory Security State Fails Across Vercel Serverless Instances
- **Severity:** High | **OWASP:** API4:2023, ASVS V3.1
- **Files:** `server/security.ts:226-250`, `server.ts:323-330, 560, 771, 959, 1502, 1530, 1748, 1790`, `server/blockchain.ts:50-51, 242-286`
- **Evidence:**
  - `authRateLimiter`, `mfaRateLimiter`, `aiRateLimiter`, `uploadRateLimiter` use in-memory `Map` instances (`server/security.ts:227`) despite a PostgreSQL `rate_limits` table existing in migration `004`. (Only `/api/auth/forgot-password` calls `adapter.checkRateLimit`, and even that fails open on error and has a non-atomic SELECT+UPDATE race.)
  - `pendingMfaSecret` and `pendingRecoveryCodes` live only on in-memory `User` object (`server.ts:1513-1514`).
  - `revokedTokens`, `mfaChallengeTickets`, `passwordResetTokens`, `emailVerificationTokens` duplicate state in process memory.
  - `BlockchainAdapter` builds block heights and `previousHash` from process-local `this.blocks[]` — directly causing the **confirmed `test:crud` failure (78/79, `Ledger cryptographic Merkle integrity is 100% valid` FAILED)** when sequential runs/workers write overlapping block numbers!
- **Impact:** Brute-force rate limits reset across serverless containers; MFA enrollment breaks across instances; concurrent serverless writes corrupt the hash chain.
- **Remediation:** Persist all rate limits (using atomic PostgreSQL `INSERT ... ON CONFLICT DO UPDATE` with fail-closed option for auth), pending MFA state, tokens, and hash-chain sequencing strictly in PostgreSQL with row locking.

### SEC-H06 — Custom TOTP Verification Uses Non-Constant-Time Compare and Lacks OTP Replay Protection
- **Severity:** High | **OWASP:** ASVS V2.8
- **Files:** `server/security.ts:90-103`, `server.ts:1001, 1554, 2604`
- **Evidence:**
  - `verifyTOTP` (`server/security.ts:98`) compares OTP strings with `expected === cleanToken` (not `crypto.timingSafeEqual`).
  - No `last_used_totp_step` or replay table exists — the same 6-digit TOTP code can be replayed unlimited times across the 90-second (`±1` step) window.
  - `generateLocalQrDataUriSync` (`server/security.ts:153-196`) generates a **fake QR-like pattern from a SHA-256 hash**, not a valid QR matrix (unused by `server.ts` which uses async `qrcode`, but exported as a hazardous utility).
- **Impact:** Captured OTP codes can be replayed within 90 seconds; timing side-channel in comparison; invalid QR fallback.
- **Remediation:** Use `crypto.timingSafeEqual` on fixed-length buffers; store `last_used_totp_step` (monotonic integer) per user in PostgreSQL and reject any `step <= last_used_totp_step`; remove fake `generateLocalQrDataUriSync`.

### SEC-H07 — PostgreSQL TLS Certificate Validation Disabled (`rejectUnauthorized: false`)
- **Severity:** High | **OWASP:** ASVS V9.2
- **Files:** `server/db/postgres.ts:75`
- **Evidence:** `ssl: useSsl ? { rejectUnauthorized: false } : undefined` disables TLS certificate verification for all non-localhost PostgreSQL connections.
- **Impact:** Exposes database credentials and all personal financial data in transit to man-in-the-middle (MITM) attacks on cloud networks.
- **Remediation:** Default to `rejectUnauthorized: true` in production with configurable CA bundle (`PGSSLROOTCERT` / `DATABASE_CA_CERT`) and explicit documented opt-in flag only if a provider requires custom CA pinning.

### SEC-H08 — Raw PII and Financial Data Sent to External AI Provider Without Redaction or Consent Enforcement
- **Severity:** High | **OWASP:** LLM02/LLM06 Sensitive Information Disclosure, Master Directive Section 7
- **Files:** `server.ts:1746-1821`, `server/ai_ml.ts:820-1155`
- **Evidence:**
  - `queryFinancialAssistant` (`server/ai_ml.ts:1104-1145`) transmits `userName`, exact account balances, monthly income/expenses, anomalies, savings goals, and 15 raw transaction descriptions directly to Google Gemini without redacting names, emails, card/account numbers, or checking `profile.privacySettings.aiPersonalizationConsent`!
  - `parseReceiptData` (`server/ai_ml.ts:820-890`) transmits raw base64 receipt images and raw OCR text (containing names, GSTIN, addresses, phone numbers, card digits) to Gemini.
  - `parseVoiceExpense` (`server/ai_ml.ts:977-1020`) interpolates raw `"${transcript}"` directly into the LLM prompt (prompt injection risk).
  - Placeholder guard `apiKey !== 'MY_GEMINI_API_KEY'` fails to exclude `.env.example`'s `'your_gemini_api_key_here'`.
  - Offline fallbacks fabricate fake values (`merchant = 'Cafe Coffee Day'`, `totalAmount = 450` in `parseReceiptData`; `amount = 250` in `parseVoiceExpense`).
- **Impact:** Unauthorized PII disclosure to third-party AI APIs, privacy consent bypass, prompt injection, and fabricated financial entries.
- **Remediation:** Enforce `aiPersonalizationConsent` server-side before any external AI call; build a deterministic PII redaction/pseudonymization layer stripping names, emails, phones, addresses, account/card/tax IDs; isolate untrusted text from system instructions; never fabricate fallback amounts or merchants; validate and sanitize all AI JSON/text outputs before display.

### SEC-H09 — Plaintext Government ID Storage and Unvalidated Document URIs in KYC Workflow
- **Severity:** High | **OWASP:** ASVS V6.2, V12.1, API3:2023
- **Files:** `server/routes/kycRoutes.ts:34-36, 61-63, 116-127, 173`, `server/db/migrations/index.ts:276`
- **Evidence:**
  - `kyc_records.document_number` stores full plaintext Passport / Aadhaar / PAN / National ID numbers in PostgreSQL and returns them unmasked on `GET /api/kyc/status`, `GET /api/kyc`, `POST /api/kyc/submit`, and `PATCH /api/kyc` whenever `status !== 'VERIFIED'`.
  - `documentImageUri` accepts arbitrary strings (e.g., `javascript:...`, `data:image/svg+xml,...`, internal `http://169.254.169.254/...` URLs) with no protocol, MIME-type, magic-byte, or size validation.
- **Impact:** High-severity PII breach if database is exposed; potential stored XSS or SSRF via malicious `documentImageUri`.
- **Remediation:** Store only a salted SHA-256/HMAC hash + masked last-4 (`masked_document_number`) or envelope-encrypted ciphertext using an env-managed KMS/KEK key; never return full document numbers after submission; strictly validate uploaded images by MIME allowlist (`image/png`, `image/jpeg`, `image/webp`), magic bytes, and size limits.

### SEC-H10 — Unauthenticated Demo Tampering / Reset Endpoints & Broken Production Guard
- **Severity:** High | **OWASP:** API5:2023 Broken Function Level Authorization
- **Files:** `server.ts:2099-2190, 2637-2644`
- **Evidence:**
  - `POST /api/demo/simulate-tamper`, `POST /api/demo/reset-tamper`, and `POST /api/demo/reset` have **no `authenticate` middleware**.
  - Their guard `if (process.env.DEMO_MODE === 'false' || process.env.NODE_ENV === 'production')` defaults to **ALLOWED** whenever `DEMO_MODE` is unset in non-production/preview deployments (unsafe fail-open default).
  - `POST /api/demo/reset-tamper` (`server.ts:2170`) for non-demo users **re-hashes tampered transactions as valid** instead of restoring original amounts!
- **Impact:** Unauthenticated mutation/reset of application data in staging/preview environments; corrupting audit evidence by legitimizing tampered amounts.
- **Remediation:** Require explicit `process.env.DEMO_MODE === 'true' && !isProd` opt-in, enforce authentication and demo-user scoping (`req.userId === DEMO_USER_ID`), and isolate tamper simulation strictly to a non-destructive read-only verification simulator or demo sandbox user.

### SEC-H11 — Broken `/api/security/overview` Contract & SPA Wildcard Returning 200 HTML for Unknown `/api/*`
- **Severity:** High | **OWASP:** API9:2023 Improper Inventory Management
- **Files:** `src/lib/api.ts:436-446`, `src/components/security/SecurityPrivacyView.tsx:144`, `server.ts:2301, 2714`
- **Evidence:**
  - `SecurityPrivacyView` calls `api.getSecurityOverview()` → `GET /api/security/overview`, which does **not** exist in `server.ts` (only `GET /api/security` exists).
  - Live Headless Chrome proof: `Failed to load security overview: SyntaxError: Unexpected token '<', "<!doctype "... is not valid JSON` — `app.get('*', ...)` (`server.ts:2714`) returned HTTP 200 HTML for an unknown `/api/*` path!
  - Similarly, `src/lib/api.ts:195` (`POST /api/auth/mfa/toggle`) and `src/lib/api.ts:418` (`POST /api/blockchain/tamper-test`) reference non-existent backend routes.
- **Impact:** Security & Privacy Center fails to load real security telemetry while still rendering a hardcoded `"100/100 COMPLIANCE"` shield; unknown `/api/*` routes return HTML instead of JSON 404.
- **Remediation:** Add an explicit `app.all('/api/*', ...)` 404 JSON catch-all before the SPA static fallback; reconcile `/api/security/overview` vs `/api/security` and remove dead client API methods.

### SEC-H12 — PostgreSQL Persistence Bypassed by Receipts, CSV Import, Sandbox, Notifications, Privacy, Onboarding, and Recurring Routes
- **Severity:** High | **OWASP:** Data Integrity & Availability
- **Files:** `server/routes/receiptsRoutes.ts`, `server/routes/importRoutes.ts`, `server/routes/sandboxRoutes.ts`, `server/routes/notificationsRoutes.ts`, `server.ts:1629, 1851, 1875, 1971, 2277`
- **Evidence:** All listed endpoints mutate only in-memory `db.*` Maps and `persistentSqlite.syncFromMemoryDb(db)` — completely bypassing `getDatabaseAdapter()` (PostgreSQL). Furthermore, `accountsRoutes`, `transactionsRoutes`, `budgetsRoutes`, `goalsRoutes`, `billsRoutes`, `subscriptionsRoutes`, `loansRoutes` fall back to `db.*` in-memory Maps whenever PostgreSQL returns `0` rows (`if (list.length === 0) list = db.get...`), which can resurrect deleted rows on warm serverless instances!
- **Impact:** Silent data loss on Vercel cold starts for receipts, CSV imports, notification read states, privacy consents, session timeouts, and onboarding; stale data resurrection after deleting a user's last record.
- **Remediation:** Eliminate the in-memory `db` singleton as a read/write authority; route 100% of queries and mutations exclusively through parameterized repository methods on `IDatabaseAdapter`.

---

## Medium Findings

| ID | Finding | Location | Evidence & Impact | Remediation |
|---|---|---|---|---|
| **SEC-M01** | Hardcoded Backup Encryption Secret | `server/security.ts:261` | `DEFAULT_BACKUP_SECRET = 'aegis-fintech-master-vault-encryption-key-2026'` hardcoded in source (and exposed via `dist/server.cjs`). Any backup exported without a custom passphrase can be decrypted by anyone. | Require user passphrase (≥12 chars) or env-configured `BACKUP_ENCRYPTION_KEY`; fail closed if missing. |
| **SEC-M02** | Ephemeral Ed25519 Authority Keys | `server/security.ts:302` | `serverAuthorityKeys = generateEd25519KeyPair()` regenerates on every cold start; signatures cannot be verified across serverless invocations or restarts. | Load persistent Ed25519 key pair from environment secret (`SIGNING_PRIVATE_KEY_PEM`) with key ID (`kid`) rotation support. |
| **SEC-M03** | Missing `Content-Security-Policy` & `Strict-Transport-Security` Headers | `server.ts:167-174` | Live check confirmed `content-security-policy: null`, `strict-transport-security: null` (despite `README.md` claiming strict CSP). Sets deprecated `X-XSS-Protection: 1; mode=block`. | Add strict CSP (nonces/hashes, no `unsafe-inline` scripts), HSTS (`max-age=31536000; includeSubDomains`), and remove deprecated `X-XSS-Protection`. |
| **SEC-M04** | Non-Constant-Time HMAC Token Compare & No Nonce (`jti`) | `server.ts:351-411` | `sig !== expectedSig` uses standard string comparison; token payload `${userId}.${expiresAt}` lacks random `jti`, producing identical tokens within the same ms. | Use `crypto.timingSafeEqual` on decoded Buffers; add random 16-byte `jti` to every token/session. |
| **SEC-M05** | Missing `AND user_id = $2` Defense-in-Depth on SQL Deletes | `server/db/postgres.ts:944, 1265-1293` | `deleteTransaction`, `deleteAccount`, `deleteBill`, `deleteSubscription`, `deleteLoan`, `deleteGoal`, `deleteBudget`, `deleteReceipt`, `deleteNotification` execute `DELETE FROM <table> WHERE id = $1;` without `AND user_id = $2`. | Require `userId` parameter on all adapter delete methods and enforce `WHERE id = $1 AND user_id = $2`. |
| **SEC-M06** | `POST /api/kyc/reset` Unrestricted in Production | `server/routes/kycRoutes.ts:287-300` | Any authenticated user can wipe their `kyc_records` row (including `REJECTED` compliance records) in production. | Restrict `/api/kyc/reset` strictly to `DEMO_MODE === 'true' && !isProd` or admin compliance role. |
| **SEC-M07** | Receipt Upload Lacks MIME/Magic-Byte Validation & Silently Truncates Base64 | `server/routes/receiptsRoutes.ts:86`, `server.ts:98` | Global `express.json({ limit: '10mb' })` allows 10 MB JSON bodies on all routes; `imageBase64.slice(0, 500000)` silently corrupts images and accepts arbitrary MIME types (including SVG XSS). | Set strict default JSON limit (`256kb`–`1mb`), apply dedicated upload limits + magic-byte validation (`png`/`jpeg`/`webp`/`pdf`) on receipt/KYC endpoints only. |
| **SEC-M08** | `db.seedDemoAccount()` Calls `this.clearAll()` Wiping All Tenants in Memory | `server/db.ts:95`, `server.ts:469, 1116, 2166, 2641` | Triggering demo seed clears all in-memory Maps (`users`, `sessions`, `transactions`) for every tenant sharing the process. | Remove shared mutable in-memory `db` Maps and scope demo seeding strictly to `usr-demo-fintech-01` rows in DB. |

---

## Low Findings

| ID | Finding | Location | Evidence & Impact | Remediation |
|---|---|---|---|---|
| **SEC-L01** | Dead Weak 10,000-Iteration PBKDF2-SHA256 Method | `server/db.ts:70-72` | `Database.hashPassword` uses 10,000 iterations of SHA-256 (below OWASP recommendations); unused but risk of accidental invocation. | Delete dead method; centralize password hashing in auth service (PBKDF2-SHA512 ≥210,000 iterations or Argon2id). |
| **SEC-L02** | Swagger UI Loaded From Unpinned CDN Without SRI | `server/openapi.ts:721-733` | Loads `https://unpkg.com/swagger-ui-dist@5.18.2/...` without `integrity` SRI hashes; also exposes `/api/docs` unauthenticated with `AegisFinance` branding. | Add SRI hashes or bundle local swagger assets; optionally gate `/api/docs` in production. |
| **SEC-L03** | ICS Calendar Export Unescaped Newlines (CRLF Injection) | `server/routes/calendarRoutes.ts:144-169` | Bill/subscription names and merchants are interpolated directly into RFC 5545 `SUMMARY:`/`DESCRIPTION:` lines without escaping `\r`, `\n`, `;`, `,`. | Escape CRLF and RFC 5545 special characters in all ICS property values. |
| **SEC-L04** | Prefilled Demo Credentials in `AuthModal` | `src/components/auth/AuthModal.tsx:27-30` | Hardcodes `'alex.morgan@fintech-demo.com'` and `'DemoPassword@2026'` when `DEV` or `VITE_DEMO_MODE === 'true'`. | Move demo login exclusively behind an explicit "Explore Demo Account" button instead of pre-filling password inputs. |

---

## Verification of All 14 Mandatory Phase 00 Investigation Areas

| # | Mandatory Investigation Area | Verified Result | Finding ID(s) |
|---|---|---|---|
| 1 | Password reset tokens returned by `server.ts` | **CONFIRMED CRITICAL** (`server.ts:1352` returns raw `resetToken`) | `SEC-C02` |
| 2 | Email verification tokens returned during registration & resend | **CONFIRMED CRITICAL** (`server.ts:747, 1495` return raw `verificationToken`) | `SEC-C03` |
| 3 | Session tokens stored in `src/lib/api.ts` `localStorage` | **CONFIRMED HIGH** (`src/lib/api.ts:24, 833`, `AuthContext.tsx` + `req.query.token` at `server.ts:418`) | `SEC-H01` |
| 4 | PostgreSQL `DOUBLE PRECISION` financial columns | **CONFIRMED HIGH** (`server/db/migrations/index.ts` — 18+ monetary columns) | `SEC-H02` |
| 5 | Forwarded IP header trust | **CONFIRMED HIGH** (`server.ts:72-84` unconditionally trusts `X-Forwarded-For`[0] & `X-Real-IP`) | `SEC-H03` |
| 6 | CORS wildcard and suffix matching | **CONFIRMED HIGH** (`server.ts:127-165` + `.env.example` `https://*.vercel.app` + dotless suffix + scheme bypass) | `SEC-H04` |
| 7 | In-memory security state across Vercel instances | **CONFIRMED HIGH** (rate limiters, pending MFA, `BlockchainAdapter` blocks causing `test:crud` failure) | `SEC-H05`, `SEC-C07` |
| 8 | Demo tampering endpoints | **CONFIRMED HIGH** (`server.ts:2099, 2158, 2637` unauthenticated, fail-open guard, `reset-tamper` legitimizes tampered amounts) | `SEC-H10`, `SEC-M08` |
| 9 | Database user isolation | **CONFIRMED CRITICAL** (IDOR on `transactionsRoutes:244`, `receiptsRoutes:183`, `sandboxRoutes:84`, `/api/blockchain/verify*`; no SQL `user_id` guard on delete methods; no PostgreSQL RLS) | `SEC-C04`, `SEC-C05`, `SEC-M05` |
| 10 | Custom TOTP and QR generation | **CONFIRMED CRITICAL/HIGH** (client-supplied `secret` accepted in `/mfa/verify`, non-constant-time `===`, no OTP replay tracking, fake SHA-256 QR sync generator) | `SEC-C09`, `SEC-H06` |
| 11 | Production database persistence | **CONFIRMED CRITICAL/HIGH** (8+ routes/auth endpoints bypass PostgreSQL; 0-row fallback resurrects stale memory; `NaN` balances on omitted `accountId`; paused remote Supabase) | `SEC-C07`, `SEC-C10`, `SEC-H12` |
| 12 | AI provider data exposure | **CONFIRMED HIGH** (raw `userName`, transactions, receipt images/text, transcripts sent to Gemini without PII redaction or `aiPersonalizationConsent` check; fabricated fallbacks) | `SEC-H08` |
| 13 | KYC and receipt storage | **CONFIRMED HIGH** (plaintext gov ID numbers in DB/API, unvalidated `documentImageUri`, unvalidated base64 receipts stored only in memory/SQLite) | `SEC-H09`, `SEC-H12`, `SEC-M06`, `SEC-M07` |
| 14 | Potentially publicly served backend artifacts | **CONFIRMED CRITICAL — LIVE PROOF** (`GET /server.cjs` → 200 OK 715 KB; `GET /server.cjs.map` → 200 OK 1.18 MB inside Vercel `dist/`) | `SEC-C01` |
