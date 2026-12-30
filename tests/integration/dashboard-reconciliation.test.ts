import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.DATABASE_URL?.trim();
const isPostgresConfigured = Boolean(
  dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))
);

describe.skipIf(!isPostgresConfigured)(
  'Phase 08 — Authoritative PostgreSQL Financial Dashboard Integration',
  () => {
    let app: typeof import('../../server.js').app;
    let closeDatabase: typeof import('../../server/db/index.js').closeDatabase;

    beforeAll(async () => {
      const dbMod = await import('../../server/db/index.js');
      closeDatabase = dbMod.closeDatabase;
      await dbMod.initDatabase();
      const serverMod = await import('../../server.js');
      app = serverMod.app;
    });

    afterAll(async () => {
      await closeDatabase?.();
    });

    async function registerFreshUser(
      prefix: string,
      currency: 'INR' | 'USD' | 'EUR' | 'GBP' = 'USD'
    ) {
      const email = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@cipherledger.test`;
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: `${prefix} User`,
          email,
          password: 'DashVault!2026',
          currency,
        });
      expect(res.status).toBe(201);
      return {
        token: res.body.token as string,
        userId: res.body.user.id as string,
      };
    }

    it('returns zero balances, no fabricated budget, and NO_DATA health score for a brand-new PostgreSQL user', async () => {
      const { token } = await registerFreshUser('dash_new', 'USD');

      const res = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.currency).toBe('USD');
      expect(res.body.totalNetWorth).toBe(0);
      expect(res.body.availableBalance).toBe(0);
      expect(res.body.monthlyIncome).toBe(0);
      expect(res.body.monthlyExpenses).toBe(0);
      expect(res.body.hasBudget).toBe(false);
      expect(res.body.totalBudget).toBe(0);
      expect(res.body.financialHealth.status).toBe('NO_DATA');
      expect(res.body.isEmptyPeriod).toBe(true);
    });

    it('reconciles populated PostgreSQL accounts, transactions, budget, bill, and loan; enforces account filter IDOR and date validation', async () => {
      const userA = await registerFreshUser('dash_pop_a', 'USD');
      const userB = await registerFreshUser('dash_pop_b', 'EUR');

      // Create two accounts (multi-currency: USD & EUR) for User A
      const accUsdRes = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          name: 'US Operating Checking',
          institution: 'Mercury Test',
          accountType: 'BANK',
          currency: 'USD',
          openingBalance: 1000,
        });
      expect(accUsdRes.status).toBe(201);
      const usdAccId = accUsdRes.body.account.id as string;

      const accEurRes = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          name: 'EU Reserve',
          institution: 'Wise Test',
          accountType: 'BANK',
          currency: 'EUR',
          openingBalance: 500,
        });
      expect(accEurRes.status).toBe(201);

      const today = new Date().toISOString().slice(0, 10);
      const currentMonth = today.slice(0, 7);

      // Record exact decimal income & expense linked to US account
      const txInc = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          accountId: usdAccId,
          description: 'Client Invoice Payment',
          merchant: 'Acme Corp',
          amount: 2500.5,
          type: 'INCOME',
          category: 'Salary',
          date: today,
          paymentMethod: 'Bank Transfer',
        });
      expect(txInc.status).toBe(201);

      const txExp = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          accountId: usdAccId,
          description: 'Whole Foods Groceries',
          merchant: 'Whole Foods',
          amount: 450.25,
          type: 'EXPENSE',
          category: 'Groceries',
          date: today,
          paymentMethod: 'Debit Card',
        });
      expect(txExp.status).toBe(201);

      // Configure monthly budget
      const bgtRes = await request(app)
        .post('/api/budgets')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          month: currentMonth,
          totalBudget: 1200,
        });
      expect(bgtRes.status).toBe(201);

      // Add unpaid bill
      const billRes = await request(app)
        .post('/api/bills')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          name: 'Cloud Hosting',
          merchant: 'Cloud Inc',
          amount: 99.5,
          category: 'Utilities',
          dueDate: today,
          frequency: 'MONTHLY',
        });
      expect(billRes.status).toBe(201);

      // Verify full reconciled dashboard
      const dashAll = await request(app)
        .get('/api/dashboard?period=MTD')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(dashAll.status).toBe(200);
      // US account balance = 1000 + 2500.50 - 450.25 = 3050.25; EU account = 500
      expect(dashAll.body.totalAssets).toBe(3550.25);
      expect(dashAll.body.totalNetWorth).toBe(3550.25);
      expect(dashAll.body.monthlyIncome).toBe(2500.5);
      expect(dashAll.body.monthlyExpenses).toBe(450.25);
      expect(dashAll.body.netSavings).toBe(2050.25);
      expect(dashAll.body.hasBudget).toBe(true);
      expect(dashAll.body.totalBudget).toBe(1200);
      expect(dashAll.body.budgetRemaining).toBe(749.75);
      expect(dashAll.body.upcomingBillsTotal).toBe(99.5);
      expect(dashAll.body.hasMultipleCurrencies).toBe(true);
      expect(dashAll.body.reconciliation.netWorthEqualsAssetsMinusLiabilities).toBe(true);

      // Filter to US account only -> single currency USD, exact US balance 3050.25
      const dashUsd = await request(app)
        .get(`/api/dashboard?period=MTD&accountId=${usdAccId}`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(dashUsd.status).toBe(200);
      expect(dashUsd.body.currency).toBe('USD');
      expect(dashUsd.body.hasMultipleCurrencies).toBe(false);
      expect(dashUsd.body.totalNetWorth).toBe(3050.25);

      // Empty custom period -> 0 income & expenses, isEmptyPeriod true
      const dashEmpty = await request(app)
        .get('/api/dashboard?period=CUSTOM&startDate=2024-01-01&endDate=2024-01-31')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(dashEmpty.status).toBe(200);
      expect(dashEmpty.body.isEmptyPeriod).toBe(true);
      expect(dashEmpty.body.monthlyIncome).toBe(0);
      expect(dashEmpty.body.monthlyExpenses).toBe(0);

      // Invalid custom date range -> 400
      const dashInvalid = await request(app)
        .get('/api/dashboard?period=CUSTOM&startDate=2026-12-31&endDate=2026-01-01')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(dashInvalid.status).toBe(400);

      // Cross-tenant IDOR protection: User B cannot filter dashboard by User A's accountId
      const dashIdor = await request(app)
        .get(`/api/dashboard?accountId=${usdAccId}`)
        .set('Authorization', `Bearer ${userB.token}`);
      expect(dashIdor.status).toBe(404);
    });
  }
);
