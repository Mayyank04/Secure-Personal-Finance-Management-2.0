# Least-Privilege PostgreSQL Roles & Row-Level Security (RLS) Guide

## Overview

CipherLedger AI separates database privileges between **schema migrations** and **application runtime execution**, and enables **PostgreSQL Row-Level Security (RLS)** on all 18 tenant-scoped tables via migration `007_idempotency_and_rls.sql`.

## Role Separation (`server/db/roles/least_privilege_roles.sql`)

| Role | Privileges | Bypass RLS | Purpose |
|---|---|---|---|
| `cipherledger_migrator` | Schema owner / DDL (`CREATE`, `ALTER`, `INDEX`) | Owner (migrations only) | Used strictly by CI/CD or DBA release pipeline (`npm run db:migrate`) |
| `cipherledger_app` | DML only (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) on application tables + `SELECT` on `schema_migrations` | **`NOBYPASSRLS`** | Used by Express / Vercel Serverless runtime (`DATABASE_URL`) |

## Tenant Context Enforcement

Migration `007` enables RLS on:
`profiles`, `sessions`, `accounts`, `transactions`, `budgets`, `goals`, `goal_contributions`, `bills`, `subscriptions`, `loans`, `receipts`, `notifications`, `audit_events`, `ai_category_feedback`, `ai_anomaly_feedback`, `ai_recommendation_history`, `kyc_records`, `idempotency_keys`.

Each table carries policy `tenant_isolation_<table>` checking:

```sql
USING (
  COALESCE(current_setting('app.current_user_id', true), '') = ''
  OR user_id = current_setting('app.current_user_id', true)
)
WITH CHECK (
  COALESCE(current_setting('app.current_user_id', true), '') = ''
  OR user_id = current_setting('app.current_user_id', true)
)
```

When backend operations execute inside `adapter.withTenantContext(userId, fn)`:
1. A PostgreSQL transaction starts (`BEGIN`).
2. `SELECT set_config('app.current_user_id', $1, true)` binds the tenant ID strictly to the current transaction (`is_local = true`), preventing cross-request leakage across pooled connections.
3. Under `cipherledger_app` (`NOBYPASSRLS`), PostgreSQL enforces tenant isolation even for queries that omit a `WHERE user_id = ...` clause, and blocks cross-tenant `INSERT`/`UPDATE`/`DELETE` mutations at the database engine level.

## Provisioning on Managed PostgreSQL (Supabase / Neon / RDS)

1. Connect as the database owner / administrator role.
2. Apply migrations using `npm run db:migrate`.
3. Execute `server/db/roles/least_privilege_roles.sql`.
4. Assign a strong random password to `cipherledger_app` out-of-band via `ALTER ROLE cipherledger_app WITH PASSWORD '...'`.
5. Configure the Vercel runtime `DATABASE_URL` to authenticate as `cipherledger_app` with `sslmode=require`, while keeping `cipherledger_migrator` credentials strictly in deployment migration secrets.
