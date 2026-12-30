import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../../server.js';
import { PostgresAdapter } from '../../server/db/postgres.js';
import { setDatabaseAdapter } from '../../server/db/index.js';
import { db } from '../../server/db.js';
import { blockchainAdapter } from '../../server/blockchain.js';
import { addCalendarDays } from '../../server/services/recurringService.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const hasPostgres = Boolean(TEST_DB_URL && TEST_DB_URL.startsWith('postgres'));

function asCookieList(raw: string | string[] | undefined): string[] {
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

async function registerUser(name: string, email: string) {
  const csrfRes = await request(app).get('/api/auth/csrf');
  const csrfCookies = asCookieList(csrfRes.headers['set-cookie']);
  const csrfToken = csrfRes.body.csrfToken;

  const regRes = await request(app)
    .post('/api/auth/register')
    .set('Cookie', csrfCookies)
    .set('X-Auth-Mode', 'cookie')
    .set('X-CSRF-Token', csrfToken)
    .send({
      name,
      email,
      password: 'AnalyticsPhase18!2026',
      currency: 'USD',
    });
  expect(regRes.status).toBe(201);

  const authCookies = asCookieList(regRes.headers['set-cookie']);
  return {
    userId: regRes.body.user.id as string,
    cookies: [...csrfCookies, ...authCookies],
    csrfToken: (regRes.body.csrfToken || csrfToken) as string,
  };
}

describe.skipIf(!hasPostgres)(
  'Phase 18 — Validated Forecasting, Explainable Anomalies & Shortage Diagnostics (PostgreSQL)',
  () => {
    let adapter: PostgresAdapter;

    beforeAll(async () => {
      adapter = new PostgresAdapter(TEST_DB_URL!);
      await adapter.init();
      setDatabaseAdapter(adapter);
      db.clearAll();
      await adapter.hydrateMemoryDb(db);
      await blockchainAdapter.loadFromDatabase();
    }, 30_000);

    afterAll(async () => {
      if (adapter) await adapter.close();
    });

    it('returns honest insufficient-data responses for sparse users without fabricating forecast errors or precision', async () => {
      const sparseUser = await registerUser(
        'Sparse User',
        `sparse_p18_${Date.now()}@cipherledger.test`
      );

      const forecastRes = await request(app)
        .get('/api/forecast?horizon=30D')
        .set('Cookie', sparseUser.cookies);
      expect(forecastRes.status).toBe(200);
      expect(forecastRes.body.insufficientData).toBe(true);
      expect(forecastRes.body.backtest.status).toBe('INSUFFICIENT_DATA');
      expect(forecastRes.body.backtest.mae).toBeNull();
      expect(forecastRes.body.modelMetrics.meanAbsoluteError).toBeNull();

      const metricsRes = await request(app)
        .get('/api/ai/model-metrics')
        .set('Cookie', sparseUser.cookies);
      expect(metricsRes.status).toBe(200);
      expect(metricsRes.body.anomalyDetection.status).toBe('UNMEASURED_NO_USER_LABELS');
      expect(metricsRes.body.anomalyDetection.measuredPrecision).toBeNull();
      expect(metricsRes.body.anomalyDetection.recall).toBeNull();

      const analyticsRes = await request(app)
        .get('/api/analytics/summary')
        .set('Cookie', sparseUser.cookies);
      expect(analyticsRes.status).toBe(200);
      expect(analyticsRes.body.insufficientData).toBe(true);
      expect(analyticsRes.body.measuredSavingsRatePct).toBeNull();
      expect(analyticsRes.body.emergencyRunwayMonths).toBeNull();
    });

    it('runs chronological 70/30 forecast backtesting, refund-netted LOO anomaly detection, persisted feedback & category correction, cross-tenant isolation, and shortage diagnosis', async () => {
      const userA = await registerUser('Alice P18', `alice_p18_${Date.now()}@cipherledger.test`);
      const userB = await registerUser('Bob P18', `bob_p18_${Date.now()}@cipherledger.test`);

      const accRes = await request(app)
        .post('/api/accounts')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          name: 'Primary Checking',
          institution: 'Meridian Bank',
          accountType: 'BANK',
          currency: 'USD',
          openingBalance: 12000,
        });
      expect(accRes.status).toBe(201);
      const accountId = accRes.body.account.id as string;

      // Seed 28 days of regular daily groceries ($30 weekdays, $110 weekends) ending yesterday
      const todayIso = new Date().toISOString().slice(0, 10);
      const startIso = addCalendarDays(todayIso, -29);
      for (let i = 0; i < 28; i++) {
        const d = addCalendarDays(startIso, i);
        const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
        const amt = dow === 0 || dow === 6 ? 110 : 30;
        const r = await request(app)
          .post('/api/transactions')
          .set('Cookie', userA.cookies)
          .set('X-CSRF-Token', userA.csrfToken)
          .send({
            description: dow === 0 || dow === 6 ? 'Weekend Market Groceries' : 'Daily Market Run',
            amount: amt,
            type: 'EXPENSE',
            category: 'Groceries',
            paymentMethod: 'Debit Card',
            merchant: 'Fresh Mart',
            accountId,
            date: d,
          });
        expect(r.status).toBe(201);
      }

      // Add monthly salary income
      const incRes = await request(app)
        .post('/api/transactions')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          description: 'Monthly Payroll Deposit',
          amount: 5400,
          type: 'INCOME',
          category: 'Salary',
          paymentMethod: 'Bank Transfer',
          merchant: 'Acme Corp',
          accountId,
          date: addCalendarDays(todayIso, -10),
        });
      expect(incRes.status).toBe(201);

      // Add 2 genuine Food outliers + 1 refunded Groceries outlier (should be suppressed!)
      for (let i = 0; i < 5; i++) {
        await request(app)
          .post('/api/transactions')
          .set('Cookie', userA.cookies)
          .set('X-CSRF-Token', userA.csrfToken)
          .send({
            description: `Cafe Lunch #${i + 1}`,
            amount: 16,
            type: 'EXPENSE',
            category: 'Food',
            paymentMethod: 'Debit Card',
            merchant: 'Corner Cafe',
            accountId,
            date: addCalendarDays(todayIso, -14 + i),
          });
      }

      const spike1Res = await request(app)
        .post('/api/transactions')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          description: 'Unrecognized Wire Dining Charge',
          amount: 420,
          type: 'EXPENSE',
          category: 'Food',
          paymentMethod: 'Debit Card',
          merchant: 'Unknown Terminal',
          accountId,
          date: addCalendarDays(todayIso, -3),
        });
      expect(spike1Res.status).toBe(201);
      const spike1Id = spike1Res.body.transaction.id as string;

      const spike2Res = await request(app)
        .post('/api/transactions')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          description: 'Flight Ticket Misfiled As Food',
          amount: 390,
          type: 'EXPENSE',
          category: 'Food',
          paymentMethod: 'Debit Card',
          merchant: 'Delta Air',
          accountId,
          date: addCalendarDays(todayIso, -2),
        });
      expect(spike2Res.status).toBe(201);
      const spike2Id = spike2Res.body.transaction.id as string;

      // Refunded outlier in Groceries (should NOT appear in anomalies)
      const refundedChargeRes = await request(app)
        .post('/api/transactions')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          description: 'Duplicate Grocery Pre-Auth',
          amount: 780,
          type: 'EXPENSE',
          category: 'Groceries',
          paymentMethod: 'Debit Card',
          merchant: 'Fresh Mart',
          accountId,
          date: addCalendarDays(todayIso, -4),
        });
      expect(refundedChargeRes.status).toBe(201);

      const refundRes = await request(app)
        .post('/api/transactions')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          description: 'Refund Duplicate Grocery Pre-Auth',
          amount: 780,
          type: 'REFUND',
          category: 'Groceries',
          paymentMethod: 'Debit Card',
          merchant: 'Fresh Mart',
          accountId,
          date: addCalendarDays(todayIso, -2),
        });
      expect(refundRes.status).toBe(201);

      // 1. Validate chronological 70/30 forecast backtesting
      const forecastRes = await request(app)
        .get('/api/forecast?horizon=30D')
        .set('Cookie', userA.cookies);
      expect(forecastRes.status).toBe(200);
      expect(forecastRes.body.insufficientData).toBe(false);
      expect(forecastRes.body.backtest.status).toBe('MEASURED');
      expect(forecastRes.body.backtest.trainEndDate < forecastRes.body.backtest.testStartDate).toBe(
        true
      );
      expect(forecastRes.body.backtest.mae).toBeTypeOf('number');
      expect(forecastRes.body.backtest.rmse).toBeTypeOf('number');
      expect(forecastRes.body.backtest.smape).toBeTypeOf('number');
      expect(forecastRes.body.dailyPoints).toHaveLength(30);

      // 2. Verify LOO anomalies flag spike1 & spike2 while suppressing the refunded charge
      const anomRes = await request(app).get('/api/anomalies').set('Cookie', userA.cookies);
      expect(anomRes.status).toBe(200);
      expect(anomRes.body.refundAdjustedCount).toBeGreaterThanOrEqual(1);
      const flaggedTxIds = anomRes.body.anomalies.map(
        (a: { transactionId: string }) => a.transactionId
      );
      expect(flaggedTxIds).toContain(spike1Id);
      expect(flaggedTxIds).toContain(spike2Id);
      expect(flaggedTxIds).not.toContain(refundedChargeRes.body.transaction.id);

      // 3. Cross-tenant isolation: User B cannot act on User A's anomaly
      const crossUserAction = await request(app)
        .post(`/api/anomalies/anom-${spike1Id}/action`)
        .set('Cookie', userB.cookies)
        .set('X-CSRF-Token', userB.csrfToken)
        .send({ status: 'DISMISSED' });
      expect(crossUserAction.status).toBe(404);

      // 4. User A reports spike1 suspicious & corrects category of spike2 to Travel
      const reportRes = await request(app)
        .post(`/api/anomalies/anom-${spike1Id}/action`)
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ status: 'CONFIRMED_SUSPICIOUS', notes: 'Card terminal unrecognized' });
      expect(reportRes.status).toBe(200);
      expect(reportRes.body.status).toBe('REPORTED');

      const correctRes = await request(app)
        .post(`/api/anomalies/anom-${spike2Id}/action`)
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ status: 'CORRECTED_CATEGORY', correctedCategory: 'Travel' });
      expect(correctRes.status).toBe(200);
      expect(correctRes.body.updatedTransaction.category).toBe('Travel');

      // 5. Simulate server cold restart (clear in-memory cache + rehydrate from PostgreSQL)
      db.clearAll();
      await adapter.hydrateMemoryDb(db);

      const postRestartAnom = await request(app).get('/api/anomalies').set('Cookie', userA.cookies);
      expect(postRestartAnom.status).toBe(200);
      const persistedSpike1 = postRestartAnom.body.anomalies.find(
        (a: { transactionId: string }) => a.transactionId === spike1Id
      );
      expect(persistedSpike1?.status).toBe('REPORTED');

      // Verify measured precision in /api/ai/model-metrics is now 100% (1 suspicious / 1 binary label)
      const metricsAfter = await request(app)
        .get('/api/ai/model-metrics')
        .set('Cookie', userA.cookies);
      expect(metricsAfter.status).toBe(200);
      expect(metricsAfter.body.anomalyDetection.status).toBe('MEASURED_FROM_USER_FEEDBACK');
      expect(metricsAfter.body.anomalyDetection.measuredPrecision).toBe(100);
      expect(metricsAfter.body.anomalyDetection.measuredFalsePositiveRate).toBe(0);
      expect(metricsAfter.body.anomalyDetection.correctedCategoryCount).toBe(1);

      // 6. Cash-flow shortage diagnosis: schedule a large upcoming bill exceeding remaining balance
      const billDue = addCalendarDays(todayIso, 6);
      const billRes = await request(app)
        .post('/api/bills')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          name: 'Annual Tax Settlement',
          merchant: 'Treasury Dept',
          amount: 25000,
          category: 'Bills',
          dueDate: billDue,
          frequency: 'ANNUAL',
          accountId,
        });
      expect(billRes.status).toBe(201);

      const cfRes = await request(app).get('/api/cashflow/forecast').set('Cookie', userA.cookies);
      expect(cfRes.status).toBe(200);
      expect(cfRes.body.shortage.detected).toBe(true);
      expect(cfRes.body.shortage.lowestProjectedBalance).toBeLessThan(0);
      expect(cfRes.body.shortage.shortfallAmount).toBeGreaterThan(0);
      expect(
        cfRes.body.shortage.drivers.some((d: { title: string }) =>
          d.title.includes('Annual Tax Settlement')
        )
      ).toBe(true);

      // 7. Authoritative multi-month analytics summary
      const analyticsRes = await request(app)
        .get('/api/analytics/summary')
        .set('Cookie', userA.cookies);
      expect(analyticsRes.status).toBe(200);
      expect(analyticsRes.body.insufficientData).toBe(false);
      expect(analyticsRes.body.months.length).toBeGreaterThanOrEqual(1);
      expect(analyticsRes.body.categoryDistribution.length).toBeGreaterThanOrEqual(2);
      expect(analyticsRes.body.measuredSavingsRatePct).toBeTypeOf('number');
      expect(analyticsRes.body.emergencyRunwayMonths).toBeTypeOf('number');
    }, 30_000);
  }
);
