import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import pg from 'pg';
import { runPostgresMigrations } from './migrations/index.js';

const { Pool } = pg;

export const BACKUP_TABLES_IN_ORDER = [
  'users',
  'profiles',
  'sessions',
  'accounts',
  'import_batches',
  'transactions',
  'budgets',
  'goals',
  'goal_contributions',
  'bills',
  'subscriptions',
  'recurring_occurrences',
  'loans',
  'receipts',
  'notifications',
  'notification_preferences',
  'audit_events',
  'ai_category_feedback',
  'ai_anomaly_feedback',
  'ai_recommendation_history',
  'ai_action_proposals',
  'email_verification_tokens',
  'password_reset_tokens',
  'kyc_records',
  'blockchain_blocks',
  'blockchain_records',
  'ledger_checkpoints',
  'revoked_tokens',
  'mfa_challenge_tickets',
  'rate_limits',
  'idempotency_keys',
  'private_files',
  'exchange_rates',
] as const;

export interface MonetaryTableSummary {
  table: string;
  column: string;
  rowCount: number;
  sumDecimal: string;
}

export interface BackupArchive {
  manifest: {
    format: 'CIPHERLEDGER_PG_LOGICAL_BACKUP_V1';
    createdAt: string;
    migrationVersion: string;
    tableRowCounts: Record<string, number>;
    monetarySums: MonetaryTableSummary[];
    payloadSha256: string;
  };
  tables: Record<string, Record<string, unknown>[]>;
}

export interface ReconciliationReport {
  checkedAt: string;
  migrationVersion: string;
  nonNumericMonetaryColumns: { table: string; column: string; dataType: string }[];
  rlsTablesEnabled: string[];
  rlsTablesMissing: string[];
  crossTenantViolations: { relation: string; count: number }[];
  monetarySums: MonetaryTableSummary[];
  passed: boolean;
}

const MONETARY_SUM_SPECS: ReadonlyArray<{ table: string; column: string }> = [
  { table: 'accounts', column: 'opening_balance' },
  { table: 'accounts', column: 'current_balance' },
  { table: 'accounts', column: 'available_balance' },
  { table: 'import_batches', column: 'net_balance_delta' },
  { table: 'transactions', column: 'amount' },
  { table: 'budgets', column: 'total_budget' },
  { table: 'goals', column: 'target_amount' },
  { table: 'goals', column: 'current_amount' },
  { table: 'goal_contributions', column: 'amount' },
  { table: 'bills', column: 'amount' },
  { table: 'subscriptions', column: 'amount' },
  { table: 'recurring_occurrences', column: 'amount' },
  { table: 'loans', column: 'principal' },
  { table: 'loans', column: 'outstanding_balance' },
  { table: 'receipts', column: 'amount' },
];

const EXPECTED_RLS_TABLES = [
  'profiles',
  'sessions',
  'accounts',
  'import_batches',
  'transactions',
  'budgets',
  'goals',
  'goal_contributions',
  'bills',
  'subscriptions',
  'recurring_occurrences',
  'loans',
  'receipts',
  'notifications',
  'notification_preferences',
  'audit_events',
  'ai_category_feedback',
  'ai_anomaly_feedback',
  'ai_recommendation_history',
  'ai_action_proposals',
  'kyc_records',
  'idempotency_keys',
  'private_files',
];

function createPool(connectionString: string): pg.Pool {
  const isLocalhost =
    connectionString.includes('localhost') ||
    connectionString.includes('127.0.0.1') ||
    connectionString.includes('::1');
  const cleanUrl = connectionString.replace(/[?&]sslmode=[^&]+/g, '').replace(/\?$/, '');
  const useSsl = connectionString.includes('sslmode=require') || !isLocalhost;
  return new Pool({
    connectionString: cleanUrl,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    max: 3,
    connectionTimeoutMillis: 10000,
  });
}

export async function collectMonetarySums(client: pg.PoolClient): Promise<MonetaryTableSummary[]> {
  const summaries: MonetaryTableSummary[] = [];
  for (const spec of MONETARY_SUM_SPECS) {
    const existsRes = await client.query(`SELECT to_regclass($1) AS rel;`, [
      `public.${spec.table}`,
    ]);
    if (!existsRes.rows[0]?.rel) {
      summaries.push({
        table: spec.table,
        column: spec.column,
        rowCount: 0,
        sumDecimal: '0.00',
      });
      continue;
    }
    const res = await client.query(
      `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(${spec.column}::numeric), 0)::numeric(18,2)::text AS total FROM ${spec.table};`
    );
    summaries.push({
      table: spec.table,
      column: spec.column,
      rowCount: Number(res.rows[0]?.cnt || 0),
      sumDecimal: String(res.rows[0]?.total || '0.00'),
    });
  }
  return summaries;
}

export async function exportDatabaseBackup(
  connectionString: string,
  outputPath: string
): Promise<BackupArchive['manifest']> {
  const pool = createPool(connectionString);
  const client = await pool.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;');
    const migRes = await client.query(
      `SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1;`
    );
    const migrationVersion = String(migRes.rows[0]?.version || '000');

    const tables: Record<string, Record<string, unknown>[]> = {};
    const tableRowCounts: Record<string, number> = {};

    for (const table of BACKUP_TABLES_IN_ORDER) {
      const res = await client.query(`SELECT * FROM ${table};`);
      tables[table] = res.rows as Record<string, unknown>[];
      tableRowCounts[table] = res.rows.length;
    }

    const monetarySums = await collectMonetarySums(client);
    await client.query('COMMIT;');

    const payloadSha256 = crypto.createHash('sha256').update(JSON.stringify(tables)).digest('hex');

    const archive: BackupArchive = {
      manifest: {
        format: 'CIPHERLEDGER_PG_LOGICAL_BACKUP_V1',
        createdAt: new Date().toISOString(),
        migrationVersion,
        tableRowCounts,
        monetarySums,
        payloadSha256,
      },
      tables,
    };

    const dir = path.dirname(outputPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${outputPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(archive, null, 2), 'utf-8');
    fs.renameSync(tmpPath, outputPath);

    return archive.manifest;
  } catch (err) {
    await client.query('ROLLBACK;').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

export function verifyBackupManifest(backupPath: string): {
  valid: boolean;
  manifest?: BackupArchive['manifest'];
  error?: string;
} {
  if (!fs.existsSync(backupPath)) {
    return { valid: false, error: `Backup file not found: ${backupPath}` };
  }
  const parsed = JSON.parse(fs.readFileSync(backupPath, 'utf-8')) as BackupArchive;
  if (!parsed?.manifest || !parsed?.tables) {
    return { valid: false, error: 'Malformed backup archive structure.' };
  }
  if (parsed.manifest.format !== 'CIPHERLEDGER_PG_LOGICAL_BACKUP_V1') {
    return { valid: false, error: `Unsupported backup format: ${parsed.manifest.format}` };
  }
  const recomputed = crypto
    .createHash('sha256')
    .update(JSON.stringify(parsed.tables))
    .digest('hex');
  if (recomputed !== parsed.manifest.payloadSha256) {
    return { valid: false, error: 'Backup SHA-256 checksum mismatch: archive is corrupted.' };
  }
  return { valid: true, manifest: parsed.manifest };
}

export async function restoreDatabaseBackup(
  connectionString: string,
  backupPath: string
): Promise<{
  success: boolean;
  restoredRowCounts: Record<string, number>;
  monetarySumsMatched: boolean;
}> {
  const check = verifyBackupManifest(backupPath);
  if (!check.valid || !check.manifest) {
    throw new Error(check.error || 'Backup verification failed.');
  }

  const archive = JSON.parse(fs.readFileSync(backupPath, 'utf-8')) as BackupArchive;
  const pool = createPool(connectionString);
  const client = await pool.connect();

  try {
    await runPostgresMigrations(client);
    await client.query('BEGIN;');

    // Clear tables in reverse dependency order before restoring snapshot
    const reverseTables = [...BACKUP_TABLES_IN_ORDER].reverse();
    await client.query(`TRUNCATE TABLE ${reverseTables.join(', ')} CASCADE;`);

    const restoredRowCounts: Record<string, number> = {};
    for (const table of BACKUP_TABLES_IN_ORDER) {
      const rows = archive.tables[table] || [];
      restoredRowCounts[table] = rows.length;
      if (rows.length === 0) continue;

      const columns = Object.keys(rows[0]);
      const colSql = columns.map((c) => `"${c}"`).join(', ');
      const paramSql = columns.map((_, idx) => `$${idx + 1}`).join(', ');
      const insertSql = `INSERT INTO ${table} (${colSql}) VALUES (${paramSql});`;

      for (const row of rows) {
        const values = columns.map((c) => (row[c] === undefined ? null : row[c]));
        await client.query(insertSql, values);
      }
    }

    const postRestoreSums = await collectMonetarySums(client);
    const monetarySumsMatched = archive.manifest.monetarySums.every((expected) => {
      const actual = postRestoreSums.find(
        (s) => s.table === expected.table && s.column === expected.column
      );
      return (
        actual !== undefined &&
        actual.rowCount === expected.rowCount &&
        actual.sumDecimal === expected.sumDecimal
      );
    });

    if (!monetarySumsMatched) {
      throw new Error('Post-restore monetary reconciliation mismatch; rolling back restore.');
    }

    await client.query('COMMIT;');
    return { success: true, restoredRowCounts, monetarySumsMatched };
  } catch (err) {
    await client.query('ROLLBACK;').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

export async function reconcileDatabaseIntegrity(
  connectionString: string
): Promise<ReconciliationReport> {
  const pool = createPool(connectionString);
  const client = await pool.connect();

  try {
    const migRes = await client.query(
      `SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1;`
    );
    const migrationVersion = String(migRes.rows[0]?.version || '000');

    // 1. Verify zero floating-point monetary columns remain
    const colRes = await client.query(
      `SELECT table_name, column_name, data_type
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (
           (table_name = 'accounts' AND column_name IN ('opening_balance', 'current_balance', 'available_balance', 'credit_limit'))
           OR (table_name = 'transactions' AND column_name IN ('amount', 'original_amount', 'exchange_rate'))
           OR (table_name = 'exchange_rates' AND column_name = 'rate')
           OR (table_name = 'budgets' AND column_name = 'total_budget')
           OR (table_name = 'goals' AND column_name IN ('target_amount', 'current_amount', 'monthly_contribution'))
           OR (table_name = 'goal_contributions' AND column_name = 'amount')
           OR (table_name = 'bills' AND column_name = 'amount')
           OR (table_name = 'subscriptions' AND column_name IN ('amount', 'previous_amount'))
           OR (table_name = 'loans' AND column_name IN ('principal', 'outstanding_balance', 'interest_rate', 'emi_amount'))
           OR (table_name = 'receipts' AND column_name IN ('amount', 'tax_amount'))
         )
         AND data_type <> 'numeric';`
    );

    const nonNumericMonetaryColumns = colRes.rows.map((r) => ({
      table: String(r.table_name),
      column: String(r.column_name),
      dataType: String(r.data_type),
    }));

    // 2. Verify RLS enabled across all expected tenant-owned tables
    const rlsRes = await client.query(
      `SELECT relname, relrowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r';`
    );
    const rlsMap = new Map<string, boolean>(
      rlsRes.rows.map((r) => [String(r.relname), Boolean(r.relrowsecurity)])
    );
    const rlsTablesEnabled = EXPECTED_RLS_TABLES.filter((t) => rlsMap.get(t) === true);
    const rlsTablesMissing = EXPECTED_RLS_TABLES.filter((t) => rlsMap.get(t) !== true);

    // 3. Verify zero cross-tenant relational leaks
    const checks: ReadonlyArray<{ relation: string; sql: string }> = [
      {
        relation: 'transactions.account_id -> accounts.user_id',
        sql: `SELECT COUNT(*)::int AS cnt FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE t.user_id <> a.user_id;`,
      },
      {
        relation: 'bills.account_id -> accounts.user_id',
        sql: `SELECT COUNT(*)::int AS cnt FROM bills b JOIN accounts a ON a.id = b.account_id WHERE b.user_id <> a.user_id;`,
      },
      {
        relation: 'subscriptions.account_id -> accounts.user_id',
        sql: `SELECT COUNT(*)::int AS cnt FROM subscriptions s JOIN accounts a ON a.id = s.account_id WHERE s.user_id <> a.user_id;`,
      },
      {
        relation: 'goal_contributions.goal_id -> goals.user_id',
        sql: `SELECT COUNT(*)::int AS cnt FROM goal_contributions gc JOIN goals g ON g.id = gc.goal_id WHERE gc.user_id <> g.user_id;`,
      },
    ];

    const crossTenantViolations: { relation: string; count: number }[] = [];
    for (const c of checks) {
      const res = await client.query(c.sql);
      const cnt = Number(res.rows[0]?.cnt || 0);
      if (cnt > 0) {
        crossTenantViolations.push({ relation: c.relation, count: cnt });
      }
    }

    const monetarySums = await collectMonetarySums(client);

    const passed =
      nonNumericMonetaryColumns.length === 0 &&
      rlsTablesMissing.length === 0 &&
      crossTenantViolations.length === 0;

    return {
      checkedAt: new Date().toISOString(),
      migrationVersion,
      nonNumericMonetaryColumns,
      rlsTablesEnabled,
      rlsTablesMissing,
      crossTenantViolations,
      monetarySums,
      passed,
    };
  } finally {
    client.release();
    await pool.end();
  }
}

// CLI entrypoint: tsx server/db/backupRestore.ts <backup|restore|reconcile> [filePath]
if (process.argv[1]?.includes('backupRestore')) {
  const mode = process.argv[2];
  const filePath =
    process.argv[3] ||
    path.join(
      process.cwd(),
      'data',
      `pg-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
    );
  const dbUrl = process.env.DATABASE_URL?.trim();

  if (!dbUrl) {
    console.error('Error: DATABASE_URL must be configured.');
    process.exit(1);
  }

  (async () => {
    if (mode === 'backup') {
      const manifest = await exportDatabaseBackup(dbUrl, filePath);
      console.log(JSON.stringify({ action: 'backup', filePath, manifest }, null, 2));
    } else if (mode === 'restore') {
      const result = await restoreDatabaseBackup(dbUrl, filePath);
      console.log(JSON.stringify({ action: 'restore', filePath, result }, null, 2));
    } else if (mode === 'reconcile') {
      const report = await reconcileDatabaseIntegrity(dbUrl);
      console.log(JSON.stringify(report, null, 2));
      if (!report.passed) process.exit(1);
    } else {
      console.error('Usage: tsx server/db/backupRestore.ts <backup|restore|reconcile> [filePath]');
      process.exit(1);
    }
  })().catch((err) => {
    console.error('[backupRestore] Fatal error:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
