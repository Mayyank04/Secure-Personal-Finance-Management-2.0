import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import http from 'http';
import crypto from 'crypto';
import { chromium } from '@playwright/test';
import { PostgresAdapter } from '../server/db/postgres.js';
import { setDatabaseAdapter } from '../server/db/index.js';
import { db } from '../server/db.js';
import { app } from '../server.js';
import { blockchainAdapter } from '../server/blockchain.js';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
}

function measureBundleStats() {
  const assetsDir = path.resolve(process.cwd(), 'dist/client/assets');
  if (!fs.existsSync(assetsDir)) return null;
  const files = fs.readdirSync(assetsDir);
  let totalJsRaw = 0;
  let totalJsGzip = 0;
  let entryJsRaw = 0;
  let entryJsGzip = 0;
  const chunks: Array<{ name: string; rawKb: number; gzipKb: number }> = [];

  for (const f of files) {
    if (!f.endsWith('.js')) continue;
    const buf = fs.readFileSync(path.join(assetsDir, f));
    const gz = zlib.gzipSync(buf).length;
    totalJsRaw += buf.length;
    totalJsGzip += gz;
    if (f.startsWith('index-') && !f.startsWith('index.es-')) {
      entryJsRaw = buf.length;
      entryJsGzip = gz;
    }
    chunks.push({
      name: f,
      rawKb: Number((buf.length / 1024).toFixed(2)),
      gzipKb: Number((gz / 1024).toFixed(2)),
    });
  }
  chunks.sort((a, b) => b.rawKb - a.rawKb);
  return {
    jsChunkCount: chunks.length,
    entryJsRawKb: Number((entryJsRaw / 1024).toFixed(2)),
    entryJsGzipKb: Number((entryJsGzip / 1024).toFixed(2)),
    totalJsRawKb: Number((totalJsRaw / 1024).toFixed(2)),
    totalJsGzipKb: Number((totalJsGzip / 1024).toFixed(2)),
    topChunks: chunks.slice(0, 8),
  };
}

async function runExplain(adapter: PostgresAdapter, label: string, sql: string, params: unknown[]) {
  const rows = await adapter.query<Record<string, unknown>>(
    `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
    params
  );
  const rawPlan = rows[0]?.['QUERY PLAN'];
  const parsed = typeof rawPlan === 'string' ? JSON.parse(rawPlan) : rawPlan;
  const top = Array.isArray(parsed) ? parsed[0] : parsed;
  const execMs = Number((top?.['Execution Time'] ?? 0).toFixed(3));
  const planMs = Number((top?.['Planning Time'] ?? 0).toFixed(3));

  const nodeTypes: string[] = [];
  const collectNodes = (node: Record<string, unknown> | undefined) => {
    if (!node) return;
    if (typeof node['Node Type'] === 'string') {
      const idx = node['Index Name'] ? ` (${node['Index Name']})` : '';
      nodeTypes.push(`${node['Node Type']}${idx}`);
    }
    if (Array.isArray(node.Plans)) {
      for (const child of node.Plans) collectNodes(child as Record<string, unknown>);
    }
  };
  collectNodes(top?.Plan);

  return {
    label,
    planningMs: planMs,
    executionMs: execMs,
    usesSeqScan: nodeTypes.some((n) => n.startsWith('Seq Scan')),
    planSummary: nodeTypes.slice(0, 4).join(' -> '),
  };
}

async function main() {
  const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  if (!dbUrl || !dbUrl.startsWith('postgres')) {
    throw new Error('TEST_DATABASE_URL or DATABASE_URL (PostgreSQL) is required for benchmark.');
  }

  const label = process.env.BENCH_LABEL || 'baseline';
  const bundleStats = measureBundleStats();

  // 1. Initialize PostgreSQL + Seed realistic 2,000 transactions across 3 accounts + 15 sessions
  const coldInitStart = performance.now();
  const adapter = new PostgresAdapter(dbUrl);
  await adapter.init();
  setDatabaseAdapter(adapter);
  db.clearAll();
  await blockchainAdapter.loadFromDatabase();
  const coldInitMs = Number((performance.now() - coldInitStart).toFixed(2));

  // Seed user, 3 accounts, 2,000 transactions, 60 notifications, and 15 active sessions via fast SQL
  const userId = 'usr-perf-bench-01';
  const accIds = ['acc-perf-1', 'acc-perf-2', 'acc-perf-3'];
  const nowIso = new Date().toISOString();

  await adapter.execute(
    `INSERT INTO users (id, name, email, password_hash, salt, role, is_email_verified, mfa_enabled, created_at, updated_at)
     VALUES ($1, 'Perf Benchmark User', 'perf@cipherledger.test', 'argon2id$dummy', 'perf-salt-01', 'USER', 1, 0, $2, $2)
     ON CONFLICT (id) DO NOTHING;`,
    [userId, nowIso]
  );
  await adapter.execute(
    `INSERT INTO profiles (user_id, preferred_currency, onboarding_completed)
     VALUES ($1, 'USD', 1) ON CONFLICT (user_id) DO NOTHING;`,
    [userId]
  );
  for (let a = 0; a < accIds.length; a++) {
    await adapter.execute(
      `INSERT INTO accounts (id, user_id, name, institution, account_type, masked_identifier, currency, opening_balance, current_balance, available_balance, status, is_demo, created_at, updated_at)
       VALUES ($1, $2, $3, 'Meridian Bank', 'BANK', '****9901', 'USD', 25000, 25000, 25000, 'ACTIVE', 0, $4, $4)
       ON CONFLICT (id) DO NOTHING;`,
      [accIds[a], userId, `Perf Account ${a + 1}`, nowIso]
    );
  }

  // Insert 2,000 realistic transactions across 12 months
  const categories = ['Groceries', 'Food', 'Utilities', 'Rent', 'Travel', 'Shopping', 'Salary'];
  const txValues: string[] = [];
  const txParams: unknown[] = [];
  let pIdx = 1;
  for (let i = 0; i < 2000; i++) {
    const month = String((i % 12) + 1).padStart(2, '0');
    const day = String((i % 28) + 1).padStart(2, '0');
    const date = `2026-${month}-${day}`;
    const isIncome = i % 20 === 0;
    const cat = isIncome ? 'Salary' : categories[i % (categories.length - 1)];
    const amt = isIncome ? 4500 : Number((15 + (i % 180) + 0.37).toFixed(2));
    const accId = accIds[i % accIds.length];
    const hash = crypto.createHash('sha256').update(`perf-tx-${i}`).digest('hex');

    txValues.push(
      `($${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, 'Debit Card', 0.95, $${pIdx++}, 1, 1, $${pIdx++}, $${pIdx++})`
    );
    txParams.push(
      `tx-perf-${i}`,
      userId,
      accId,
      date,
      `Benchmark Ledger Entry #${i}`,
      `Benchmark Ledger Entry #${i}`,
      amt,
      isIncome ? 'INCOME' : 'EXPENSE',
      cat,
      `Merchant ${(i % 40) + 1}`,
      hash,
      nowIso,
      nowIso
    );

    if (txValues.length === 250 || i === 1999) {
      await adapter.execute(
        `INSERT INTO transactions (id, user_id, account_id, date, description, clean_description, amount, type, category, merchant, payment_method, ai_confidence, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
         VALUES ${txValues.join(', ')} ON CONFLICT (id) DO NOTHING;`,
        txParams
      );
      txValues.length = 0;
      txParams.length = 0;
      pIdx = 1;
    }
  }

  // Insert 60 notifications & 15 active sessions
  const sessionTokens: string[] = [];
  for (let s = 0; s < 15; s++) {
    const rawToken = `perf-session-token-${s}-${crypto.randomBytes(16).toString('hex')}`;
    sessionTokens.push(rawToken);
    await adapter.createSession({
      id: `sess-perf-${s}`,
      userId,
      token: rawToken,
      device: 'PerfLoadClient',
      ipAddress: '127.0.0.1',
      createdAt: nowIso,
      lastActiveAt: nowIso,
      expiresAt: Date.now() + 3600_000,
    });
  }

  for (let n = 0; n < 60; n++) {
    await adapter.saveNotificationIdempotent({
      id: `notif-perf-${n}`,
      userId,
      type: n % 2 === 0 ? 'BILL_REMINDER' : 'BUDGET_WARNING',
      title: `Perf Alert #${n}`,
      message: `Synthetic alert payload #${n}`,
      isRead: n % 3 !== 0,
      dedupeKey: `perf-alert-${n}`,
      timestamp: nowIso,
    });
  }

  await adapter.execute('ANALYZE;');

  // 2. Database EXPLAIN (ANALYZE, BUFFERS) on 5 hot production queries
  const sampleTokenHash = `sha256:${crypto.createHash('sha256').update(sessionTokens[0]).digest('hex')}`;
  const explainResults = [
    await runExplain(
      adapter,
      'Paginated ledger (LIMIT 50)',
      `SELECT * FROM transactions WHERE user_id = $1 ORDER BY date DESC, created_at DESC LIMIT 50 OFFSET 0`,
      [userId]
    ),
    await runExplain(
      adapter,
      'Account-scoped monthly report scan',
      `SELECT * FROM transactions WHERE user_id = $1 AND account_id = $2 AND date >= $3 AND date <= $4 ORDER BY date DESC`,
      [userId, accIds[0], '2026-06-01', '2026-06-30']
    ),
    await runExplain(
      adapter,
      'Active session token lookup',
      `SELECT * FROM sessions WHERE token = $1 AND revoked_at IS NULL LIMIT 1`,
      [sampleTokenHash]
    ),
    await runExplain(
      adapter,
      'Unread notifications inbox',
      `SELECT * FROM notifications WHERE user_id = $1 AND is_read = 0 ORDER BY timestamp DESC LIMIT 25`,
      [userId]
    ),
    await runExplain(
      adapter,
      'Blockchain record lineage lookup',
      `SELECT * FROM blockchain_records WHERE user_id = $1 AND record_id = $2 ORDER BY revision_number ASC`,
      [userId, 'tx-perf-10']
    ),
  ];

  // 3. Controlled Concurrent Load Test (15 concurrent sessions x 10 requests = 150 requests)
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const endpoints = [
    '/api/dashboard?preset=month',
    '/api/transactions?page=1&limit=25',
    '/api/reports/monthly?month=2026-06',
    '/api/notifications?filter=unread',
    '/api/accounts',
  ];

  const latencies: number[] = [];
  let errors = 0;
  const loadStart = performance.now();

  await Promise.all(
    sessionTokens.map(async (tok, idx) => {
      for (let r = 0; r < 10; r++) {
        const ep = endpoints[(idx + r) % endpoints.length];
        const t0 = performance.now();
        try {
          const res = await fetch(`${baseUrl}${ep}`, {
            headers: { Cookie: `cl_session=${tok}` },
          });
          if (!res.ok) errors += 1;
          await res.arrayBuffer();
        } catch {
          errors += 1;
        }
        latencies.push(performance.now() - t0);
      }
    })
  );

  const loadTotalMs = performance.now() - loadStart;
  latencies.sort((a, b) => a - b);

  // 4. Laboratory Browser Core Web Vitals (Chromium, Landing + Dashboard)
  // Serve dist/client via separate lightweight Express mount on same port? No — use static server
  const expressMod = await import('express');
  const staticApp = expressMod.default();
  const clientDistPath = path.resolve(process.cwd(), 'dist/client');
  staticApp.use(
    '/assets',
    expressMod.default.static(path.join(clientDistPath, 'assets'), {
      maxAge: '1y',
      immutable: true,
    })
  );
  staticApp.use(expressMod.default.static(clientDistPath));
  staticApp.use(app);
  const webServer = http.createServer(staticApp);
  await new Promise<void>((resolve) => webServer.listen(0, '127.0.0.1', resolve));
  const webPort = (webServer.address() as { port: number }).port;
  const webBase = `http://127.0.0.1:${webPort}`;

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const loadedScripts: Array<{ url: string; bytes: number }> = [];
  page.on('response', async (res) => {
    const u = res.url();
    if (u.includes('/assets/') && u.endsWith('.js')) {
      const body = await res.body().catch(() => Buffer.alloc(0));
      loadedScripts.push({ url: path.basename(u), bytes: body.length });
    }
  });

  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__perfMetrics = { lcp: 0, cls: 0, fcp: 0 };
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          (window as unknown as Record<string, { lcp: number }>).__perfMetrics.lcp = entry.startTime;
        }
      }).observe({ type: 'largest-contentful-paint', buffered: true });

      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as Array<PerformanceEntry & { hadRecentInput?: boolean; value?: number }>) {
          if (!entry.hadRecentInput) {
            (window as unknown as Record<string, { cls: number }>).__perfMetrics.cls += entry.value || 0;
          }
        }
      }).observe({ type: 'layout-shift', buffered: true });

      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.name === 'first-contentful-paint') {
            (window as unknown as Record<string, { fcp: number }>).__perfMetrics.fcp = entry.startTime;
          }
        }
      }).observe({ type: 'paint', buffered: true });
    } catch {
      // ignore unsupported observer
    }
  });

  await page.goto(webBase, { waitUntil: 'networkidle' });
  await page.waitForSelector('#main-content', { timeout: 10_000 });
  await page.waitForTimeout(300);

  const landingVitals = await page.evaluate(() => {
    const m = (window as unknown as Record<string, { lcp: number; cls: number; fcp: number }>).__perfMetrics;
    return {
      fcpMs: Number(m.fcp.toFixed(1)),
      lcpMs: Number(m.lcp.toFixed(1)),
      cls: Number(m.cls.toFixed(4)),
    };
  });
  const landingJsBytes = loadedScripts.reduce((s, x) => s + x.bytes, 0);
  const landingChunkNames = loadedScripts.map((x) => x.url);

  // Measure representative interactive responsiveness (INP proxy: click Sign In -> next paint)
  const interactionMs = await page.evaluate(async () => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Sign In')
    );
    if (!btn) return 0;
    const t0 = performance.now();
    btn.click();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return Number((performance.now() - t0).toFixed(2));
  });

  // Now measure authenticated Dashboard Web Vitals with 2,000 PostgreSQL transactions!
  await context.addCookies([
    {
      name: 'cl_session',
      value: sessionTokens[0],
      domain: '127.0.0.1',
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);

  const dashPage = await context.newPage();
  const dashScripts: Array<{ url: string; bytes: number }> = [];
  dashPage.on('response', async (res) => {
    const u = res.url();
    if (u.includes('/assets/') && u.endsWith('.js')) {
      const body = await res.body().catch(() => Buffer.alloc(0));
      dashScripts.push({ url: path.basename(u), bytes: body.length });
    }
  });
  await dashPage.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__perfMetrics = { lcp: 0, cls: 0, fcp: 0 };
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          (window as unknown as Record<string, { lcp: number }>).__perfMetrics.lcp = entry.startTime;
        }
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as Array<PerformanceEntry & { hadRecentInput?: boolean; value?: number }>) {
          if (!entry.hadRecentInput) {
            (window as unknown as Record<string, { cls: number }>).__perfMetrics.cls += entry.value || 0;
          }
        }
      }).observe({ type: 'layout-shift', buffered: true });
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.name === 'first-contentful-paint') {
            (window as unknown as Record<string, { fcp: number }>).__perfMetrics.fcp = entry.startTime;
          }
        }
      }).observe({ type: 'paint', buffered: true });
    } catch {
      // ignore
    }
  });

  await dashPage.goto(webBase, { waitUntil: 'networkidle' });
  await dashPage.waitForSelector('text=Financial Overview', { timeout: 15_000 });
  await dashPage.waitForTimeout(300);

  const dashboardVitals = await dashPage.evaluate(() => {
    const m = (window as unknown as Record<string, { lcp: number; cls: number; fcp: number }>).__perfMetrics;
    return {
      fcpMs: Number(m.fcp.toFixed(1)),
      lcpMs: Number(m.lcp.toFixed(1)),
      cls: Number(m.cls.toFixed(4)),
    };
  });
  const dashJsBytes = dashScripts.reduce((s, x) => s + x.bytes, 0);

  await browser.close();
  webServer.close();
  server.close();
  await adapter.close();

  const report = {
    label,
    measurementScope: 'LABORATORY_ISOLATED_MACBOOK_M4_POSTGRESQL_14',
    coldDbInitMs: coldInitMs,
    bundleStats,
    landingLabVitals: {
      ...landingVitals,
      interactionLatencyMs: interactionMs,
      initialJsLoadedKb: Number((landingJsBytes / 1024).toFixed(2)),
      loadedChunks: landingChunkNames,
    },
    dashboard2000TxLabVitals: {
      ...dashboardVitals,
      initialJsLoadedKb: Number((dashJsBytes / 1024).toFixed(2)),
    },
    postgresExplain2000Tx: explainResults,
    concurrentLoad15Sessions150Reqs: {
      totalRequests: latencies.length,
      errorCount: errors,
      totalDurationMs: Number(loadTotalMs.toFixed(1)),
      throughputReqPerSec: Number(((latencies.length / loadTotalMs) * 1000).toFixed(1)),
      p50Ms: percentile(latencies, 50),
      p95Ms: percentile(latencies, 95),
      p99Ms: percentile(latencies, 99),
    },
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
