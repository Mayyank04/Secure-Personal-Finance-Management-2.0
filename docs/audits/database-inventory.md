# CipherLedger AI 3.0 — Phase 00 Database Inventory

**Audit Date:** 2026-12-30  
**Baseline Commit:** `e8cd3ad` | **Branch:** `upgrade/phase-00-audit`  
**Authoritative Target Engine:** PostgreSQL (verified locally on PostgreSQL `14.20`, Homebrew, port `5432`)  
**Remote Cloud Provider Status:** Supabase project `awrigilzoolikjbvzvgc` (`aws-0-ap-south-1.pooler.supabase.com:5432`) is **externally paused** due to free-tier inactivity; `.env.example` and `server.ts` error strings inconsistently mention both Neon and Supabase, and `@neondatabase/serverless` is installed in `package.json` but unused by `PostgresAdapter` (which uses `pg.Pool`).

---

## 1. Persistence Architecture & Adapter Layer Inventory

| File | Lines | Role | Critical Architectural Issues |
|---|---:|---|---|
| `server/db/index.ts` | 81 | Provider resolver (`postgresql` vs `sqlite`) & singleton proxy | Enforces PostgreSQL in production (`NODE_ENV=production` or `VERCEL`); falls back to SQLite in dev when `DATABASE_URL` unset |
| `server/db/types.ts` | 160 | `IDatabaseAdapter` contract | Delete methods accept `(id: string)` without `userId`; no idempotency or row-locking primitives |
| `server/db/postgres.ts` | 2,311 | PostgreSQL adapter (`pg.Pool`) | `rejectUnauthorized: false` TLS bypass (`:75`); non-locking read-modify-write balances; overwrites credit card `available_balance`; `payLoanEmiAtomic` omits `status` update; `syncFromMemoryDb` crashes with `23505` on email collision; `hydrateUserTenantData` does not evict deleted records |
| `server/db/sqlite.ts` | 2,585 | SQLite adapter (`sql.js` WASM + disk export) | Uses `REAL` float money; `healthCheck()` hardcodes `migrationVersion: '002'`; async `setTimeout(..., 100)` save risks data loss on abrupt exit |
| `server/database.ts` | 1,589 | Legacy `SQLiteDatabase` (`persistentSqlite`) | **Duplicated SQLite layer** alongside `SqliteAdapter`! Still imported and called directly by `server.ts`, `receiptsRoutes.ts`, `importRoutes.ts`, `sandboxRoutes.ts`, `notificationsRoutes.ts` |
| `server/db.ts` | 1,402 | In-memory `Database` Maps singleton (`db`) | Acts as hidden secondary state cache; `seedDemoAccount()` runs `clearAll()` wiping all tenants; hardcodes `currentMonth = '2026-08'`; contains dead weak `hashPassword` (10k SHA-256) |
| `server/db/migrations/index.ts` | 468 | Embedded migrations `001`–`005` + runner | **No rollback (`down`) migrations**; all monetary columns are `DOUBLE PRECISION`; timestamps stored as `VARCHAR(64)` instead of `TIMESTAMPTZ`; booleans stored as `INTEGER` (`0`/`1`); standalone `.sql` files in `server/db/migrations/` only exist for `001`, `002`, `005` (missing `003`, `004` — drift from embedded TS!) |
| `server/db/runMigrations.ts` | ~65 | CLI runner (`npm run db:migrate`) | Applies forward migrations only |
| `server/db/migrateSqliteToPg.ts` | ~150 | One-off SQLite → PostgreSQL migration script | Not automated or tested against numeric schema |

---

## 2. Complete Schema & Table Inventory (25 Tables Across Migrations `001`–`005`)

| # | Table | Migration | Monetary Columns (ALL `DOUBLE PRECISION`!) | Constraints & Foreign Keys | Indexes | Audit Findings |
|---|---|---|---|---|---|---|
| 1 | `schema_migrations` | `001` | — | PK `version` | PK | No checksum / down-migration tracking |
| 2 | `users` | `001` | — | PK `id`, `UNIQUE(email)` | PK, unique email | `mfa_secret` stored plaintext; `created_at`/`updated_at` are `VARCHAR(64)`; missing `token_version`, `last_used_totp_step`, `pending_mfa_secret` |
| 3 | `profiles` | `001` | — | PK `user_id`, FK → `users(id) ON DELETE CASCADE` | PK | JSON stored as `TEXT` instead of `JSONB` |
| 4 | `sessions` | `001` | — | PK `id`, `UNIQUE(token)`, FK → `users(id) ON DELETE CASCADE` | `idx_sessions_token`, `idx_sessions_user` | Raw bearer token stored unhashed (should store SHA-256 token hash); `expires_at` is `BIGINT` ms epoch |
| 5 | `accounts` | `001` | `opening_balance`, `current_balance`, `available_balance`, `credit_limit` | PK `id`, FK → `users(id) ON DELETE CASCADE` | `idx_accounts_user` | **No `CHECK` constraints** on `account_type`/`status`/`credit_limit > 0`; `DOUBLE PRECISION` |
| 6 | `transactions` | `001` | `amount` (`ai_confidence` also `DOUBLE PRECISION`) | PK `id`, FK → `users(id) ON DELETE CASCADE` | `idx_tx_user`, `idx_tx_date`, `idx_tx_category`, `idx_tx_user_date`, `idx_tx_user_category`, `idx_tx_user_type`, `idx_tx_account` | **Missing FKs** on `account_id`, `receipt_id`, `bill_id`; no `CHECK (amount > 0)`; no `idempotency_key` column/unique index |
| 7 | `budgets` | `001` | `total_budget` | PK `id`, FK → `users(id) ON DELETE CASCADE` | `idx_budgets_user`, `idx_budgets_user_month` | No `UNIQUE(user_id, month)` constraint; no `CHECK (total_budget >= 0)`; JSON as `TEXT` |
| 8 | `goals` | `001` | `target_amount`, `current_amount`, `monthly_contribution` | PK `id`, FK → `users(id) ON DELETE CASCADE` | `idx_goals_user`, `idx_goals_user_priority` | No `CHECK (target_amount > 0 AND current_amount >= 0)` |
| 9 | `goal_contributions` | `001` | `amount` | PK `id`, FKs → `goals(id)`, `users(id)` | PK only (no `user_id`/`goal_id` index) | Table exists in schema, **never written by `goalsRoutes.ts`** (`POST /:id/contribute` skips inserting into `goal_contributions`!) |
| 10 | `bills` | `001` | `amount` | PK `id`, FK → `users(id) ON DELETE CASCADE` | `idx_bills_user`, `idx_bills_user_due` | Missing FKs on `account_id`, `linked_transaction_id`; no `CHECK (amount > 0)` |
| 11 | `subscriptions` | `001` | `amount`, `previous_amount` | PK `id`, FK → `users(id) ON DELETE CASCADE` | `idx_subs_user`, `idx_subs_user_renewal` | Missing FKs on `account_id`, `linked_transaction_id`; no `CHECK (amount > 0)` |
| 12 | `loans` | `001` | `principal`, `outstanding_balance`, `interest_rate`, `emi_amount` | PK `id`, FK → `users(id) ON DELETE CASCADE` | `idx_loans_user`, `idx_loans_user_due` | Missing `loan_type`, `start_date`, `maturity_date`, `notes` columns (hardcoded/lost on Postgres read at `loansRoutes.ts:24-31`!) |
| 13 | `receipts` | `001` | `amount`, `tax_amount` (`ocr_confidence` `DOUBLE PRECISION`) | PK `id`, FK → `users(id) ON DELETE CASCADE` | `idx_receipts_user` | **`receiptsRoutes.ts` never reads/writes this PostgreSQL table** (`SEC-H12`) |
| 14 | `notifications` | `001` | — | PK `id`, FK → `users(id) ON DELETE CASCADE` | `idx_notifs_user` | **`notificationsRoutes.ts` never reads/writes this PostgreSQL table** (`SEC-H12`) |
| 15 | `audit_events` | `001` | — | PK `id`, FK → `users(id) ON DELETE CASCADE` | `idx_audit_events_user_time` | `GET /api/security/logs` reads memory only, never queries this table |
| 16 | `ai_category_feedback` | `001` | — | PK `id`, FK → `users(id)` | PK only | Schema exists, **never written by `server.ts` / `ai_ml.ts`** (uses in-memory array) |
| 17 | `ai_anomaly_feedback` | `001` | — | PK `id`, FK → `users(id)` | PK only | Schema exists, **never written by `server.ts` / `ai_ml.ts`** |
| 18 | `ai_recommendation_history` | `001` | — | PK `id`, FK → `users(id)` | PK only | Schema exists, **never written anywhere** |
| 19 | `email_verification_tokens` | `001` | — | PK `token`, FK → `users(id)` | PK only | Stores raw token unhashed |
| 20 | `password_reset_tokens` | `001` | — | PK `token`, FK → `users(id)` | PK only | Stores raw token unhashed |
| 21 | `kyc_records` | `001` | — | PK `id`, `UNIQUE(user_id)`, FK → `users(id)` | `idx_kyc_user_id` | Stores `document_number` in plaintext (`SEC-H09`); raw `document_image_uri` |
| 22 | `blockchain_blocks` | `002` | — | PK `block_number` | PK | Global non-tenant table; concurrent workers collide on `block_number` (caused `test:crud` Merkle failure!) |
| 23 | `blockchain_records` | `002` | — | PK `id`, FK → `blockchain_blocks(block_number)` | `idx_blockchain_records_record_id`, `_block`, `_tx_id` | **No `user_id` column** — cannot enforce tenant isolation in SQL! |
| 24 | `revoked_tokens` | `003` | — | PK `token` (no FK, no `expires_at` TTL cleanup) | `idx_revoked_tokens_user` | Unbounded table growth; stores raw tokens unhashed; bypassed by remote session revocation |
| 25 | `mfa_challenge_tickets` & `rate_limits` | `004` | — | PK `ticket` (FK → `users`), PK `key` (`rate_limits`) | `idx_mfa_tickets_user` | `rate_limits` unused by login/register/MFA/AI/upload; non-atomic SELECT+UPDATE |

---

## 3. Data Integrity, Isolation & Concurrency Gaps

1. **Row-Level Security (RLS):** Zero PostgreSQL RLS policies are defined or enabled on any table. Tenant isolation relies solely on application-level `WHERE user_id = $1` checks, which are bypassed in `SEC-C04`, `SEC-C05`, and `SEC-M05`.
2. **Duplicate Database Layers:** Three parallel persistence paths (`PostgresAdapter`, `SqliteAdapter`, `SQLiteDatabase` in `server/database.ts`) plus mutable `db` Maps (`server/db.ts`) cause split-brain state, 0-row resurrection bugs, and lost writes.
3. **No Concurrency Control:** Zero `SELECT ... FOR UPDATE` row locks, zero optimistic locking (`version` columns), and zero `Idempotency-Key` uniqueness constraints exist across balance-mutating endpoints.
4. **Migration Drift:** `server/db/migrations/` contains SQL files for `001`, `002`, and `005` only, while `003` and `004` exist only embedded in `server/db/migrations/index.ts`, with zero rollback (`down`) scripts.
5. **Confirmed Schema Loss on Read (`loans`):** `loans` table omits `loan_type`, `start_date`, `maturity_date`, and `notes`, causing `loansRoutes.ts:24-31` to overwrite every loan's `loanType` to `'PERSONAL_LOAN'` and synthesize a fake `maturityDate = today + 5 years` on every PostgreSQL read!
