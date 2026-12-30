import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.DATABASE_URL?.trim();
const isPostgresConfigured = Boolean(
  dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))
);

describe.skipIf(!isPostgresConfigured)(
  'Phase 11 — Budgets, Rollover, Savings Goals, Withdrawals & Concurrency (PostgreSQL)',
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

    async function registerUser(prefix: string) {
      const email = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@cipherledger.test`;
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: `${prefix} User`,
          email,
          password: 'PlanVault!2026',
          currency: 'USD',
        });
      expect(res.status).toBe(201);
      return { token: res.body.token as string, userId: res.body.user.id as string };
    }

    async function createAccount(
      token: string,
      opts: { name: string; accountType: string; currency?: string; openingBalance: number }
    ) {
      const res = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: opts.name,
          institution: 'Plan Bank',
          accountType: opts.accountType,
          currency: opts.currency || 'USD',
          openingBalance: opts.openingBalance,
        });
      expect(res.status).toBe(201);
      return res.body.account as { id: string; currentBalance: number };
    }

    it('derives budgets authoritatively from PostgreSQL transactions with period boundaries, refunds, transfers, deletions, FX disclosure, zero budgets, and rollover', async () => {
      const userA = await registerUser('bgt_pg_a');
      const userB = await registerUser('bgt_pg_b');

      const usdAcc = await createAccount(userA.token, {
        name: 'Operating Checking',
        accountType: 'BANK',
        currency: 'USD',
        openingBalance: 5000,
      });
      const usdSav = await createAccount(userA.token, {
        name: 'Reserve Savings',
        accountType: 'SAVINGS',
        currency: 'USD',
        openingBalance: 2000,
      });
      const eurAcc = await createAccount(userA.token, {
        name: 'Euro Travel',
        accountType: 'BANK',
        currency: 'EUR',
        openingBalance: 800,
      });

      // October budget: $1,000 cap
      const octBudgetRes = await request(app)
        .post('/api/budgets')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          month: '2026-10',
          totalBudget: 1000,
          rolloverEnabled: false,
          categoryBudgets: [{ category: 'Groceries', allocatedAmount: 400 }],
        });
      expect(octBudgetRes.status).toBe(201);

      // November budget: $500 base cap + rolloverEnabled: true
      const novBudgetRes = await request(app)
        .post('/api/budgets')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          month: '2026-11',
          totalBudget: 500,
          rolloverEnabled: true,
          alertThresholds: { normal: 80, high: 90, exceeded: 100 },
          categoryBudgets: [{ category: 'Groceries', allocatedAmount: 400 }],
        });
      expect(novBudgetRes.status).toBe(201);
      const novBudgetId = novBudgetRes.body.budget.id as string;

      // Zero-budget month (2026-09)
      const sepZeroRes = await request(app)
        .post('/api/budgets')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          month: '2026-09',
          totalBudget: 0,
          rolloverEnabled: false,
        });
      expect(sepZeroRes.status).toBe(201);

      // Oct expense: $700 -> $300 unspent rolls over into Nov ($500 + $300 = $800 effective cap)
      const txOct = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          accountId: usdAcc.id,
          description: 'October Rent',
          amount: 700,
          type: 'EXPENSE',
          category: 'Rent',
          date: '2026-10-15',
        });
      expect(txOct.status).toBe(201);

      // Nov expenses ($600 + $250 = $850), refund (-$100 -> net $750), transfer ($1000 excluded), EUR expense (€90 excluded & disclosed)
      const txNov1 = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          accountId: usdAcc.id,
          description: 'November Groceries Main',
          amount: 600,
          type: 'EXPENSE',
          category: 'Groceries',
          date: '2026-11-05',
        });
      expect(txNov1.status).toBe(201);

      const txNov2 = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          accountId: usdAcc.id,
          description: 'November Groceries Extra',
          amount: 250,
          type: 'EXPENSE',
          category: 'Groceries',
          date: '2026-11-12',
        });
      expect(txNov2.status).toBe(201);
      const txNov2Id = txNov2.body.transaction.id as string;

      const txNovRef = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          accountId: usdAcc.id,
          description: 'Groceries Return Refund',
          amount: 100,
          type: 'REFUND',
          category: 'Groceries',
          date: '2026-11-15',
        });
      expect(txNovRef.status).toBe(201);

      // Atomic transfer inside November — must NOT count toward budget!
      const trfRes = await request(app)
        .post('/api/transactions/transfer')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          fromAccountId: usdAcc.id,
          toAccountId: usdSav.id,
          amount: 1000,
          date: '2026-11-16',
        });
      expect(trfRes.status).toBe(201);

      // EUR expense inside November — must be excluded from USD cap and disclosed!
      const eurTxRes = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          accountId: eurAcc.id,
          description: 'Berlin Train Ticket',
          amount: 90,
          type: 'EXPENSE',
          category: 'Travel',
          date: '2026-11-18',
        });
      expect(eurTxRes.status).toBe(201);

      // Verify authoritative November budget metrics
      const getNov = await request(app)
        .get(`/api/budgets/${novBudgetId}`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(getNov.status).toBe(200);
      expect(getNov.body.budget.rolloverCarryIn).toBe(300);
      expect(getNov.body.budget.effectiveBudget).toBe(800);
      expect(getNov.body.budget.spentAmount).toBe(750); // 600 + 250 - 100
      expect(getNov.body.budget.remainingAmount).toBe(50);
      expect(getNov.body.budget.status).toBe('CRITICAL'); // 750/800 = 94% >= 90%
      expect(getNov.body.budget.categoryBudgets[0].status).toBe('EXCEEDED'); // 750 > 400
      expect(getNov.body.budget.excludedForeignCurrency).toEqual({
        count: 1,
        currencies: ['EUR'],
        totalByCurrency: { EUR: 90 },
      });

      // Deleting txNov2 ($250) must immediately reduce November spending to $500!
      const delTx = await request(app)
        .delete(`/api/transactions/${txNov2Id}`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(delTx.status).toBe(200);

      const getNovAfterDel = await request(app)
        .get(`/api/budgets/${novBudgetId}`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(getNovAfterDel.body.budget.spentAmount).toBe(500);
      expect(getNovAfterDel.body.budget.status).toBe('ON_TRACK'); // 500/800 = 63%

      // IDOR check: User B cannot read or delete User A's budget
      const idorBgt = await request(app)
        .get(`/api/budgets/${novBudgetId}`)
        .set('Authorization', `Bearer ${userB.token}`);
      expect(idorBgt.status).toBe(404);
    });

    it('enforces atomic goal contributions, withdrawals, overdraft prevention, concurrent writes, and zero net-worth/expense distortion', async () => {
      const userA = await registerUser('goal_pg_a');
      const userB = await registerUser('goal_pg_b');

      const acc = await createAccount(userA.token, {
        name: 'Primary Checking',
        accountType: 'BANK',
        currency: 'USD',
        openingBalance: 4000,
      });

      // Create goal with $1,000 target and $0 initial saved
      const createRes = await request(app)
        .post('/api/goals')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          title: 'Emergency Cash Reserve',
          targetAmount: 1000,
          currentAmount: 0,
          targetDate: '2027-06-30',
          monthlyContribution: 250,
          priority: 'HIGH',
          category: 'Emergency Fund',
          linkedAccountId: acc.id,
        });
      expect(createRes.status).toBe(201);
      const goalId = createRes.body.goal.id as string;

      // 1. Account-funded contribution ($300) must NOT inflate Dashboard monthlyExpenses!
      const contribRes = await request(app)
        .post(`/api/goals/${goalId}/contribute`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          amount: 300,
          accountId: acc.id,
          notes: 'Initial reserve transfer',
          date: '2026-12-10',
        });
      expect(contribRes.status).toBe(200);
      expect(contribRes.body.goal.currentAmount).toBe(300);
      expect(contribRes.body.updatedAccountBalance).toBe(3700);

      // Account reconciles to exact cent via ADJUSTMENT DEBIT
      const accHist = await request(app)
        .get(`/api/accounts/${acc.id}/history`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(accHist.body.reconciliation.isReconciled).toBe(true);
      expect(accHist.body.reconciliation.storedBalance).toBe(3700);

      // Dashboard monthlyExpenses MUST still be 0 (not distorted by saving!)
      const dashAfterContrib = await request(app)
        .get('/api/dashboard?period=ALL')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(dashAfterContrib.body.monthlyExpenses).toBe(0);
      expect(dashAfterContrib.body.totalNetWorth).toBe(3700); // Accounts only — never double-counts goal on top!

      // 2. Withdraw $100 back to account (ADJUSTMENT CREDIT — does NOT inflate monthlyIncome!)
      const withdrawRes = await request(app)
        .post(`/api/goals/${goalId}/withdraw`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          amount: 100,
          accountId: acc.id,
          notes: 'Unexpected car repair',
          date: '2026-12-12',
        });
      expect(withdrawRes.status).toBe(200);
      expect(withdrawRes.body.goal.currentAmount).toBe(200);
      expect(withdrawRes.body.updatedAccountBalance).toBe(3800);

      const dashAfterWithdraw = await request(app)
        .get('/api/dashboard?period=ALL')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(dashAfterWithdraw.body.monthlyIncome).toBe(0);

      // 3. Overdraft withdrawal ($500 > $200 available) rejected with 400 INSUFFICIENT_GOAL_BALANCE
      const overdraftRes = await request(app)
        .post(`/api/goals/${goalId}/withdraw`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ amount: 500 });
      expect(overdraftRes.status).toBe(400);
      expect(overdraftRes.body.code).toBe('INSUFFICIENT_GOAL_BALANCE');

      // 4. Concurrent contributions (5 parallel $160 earmarked deposits -> $200 + $800 = $1000 COMPLETED!)
      const concContribs = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          request(app)
            .post(`/api/goals/${goalId}/contribute`)
            .set('Authorization', `Bearer ${userA.token}`)
            .send({ amount: 160, notes: `Concurrent deposit #${i + 1}` })
        )
      );
      for (const r of concContribs) {
        expect(r.status).toBe(200);
      }

      const completedGet = await request(app)
        .get(`/api/goals/${goalId}`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(completedGet.status).toBe(200);
      expect(completedGet.body.goal.currentAmount).toBe(1000);
      expect(completedGet.body.goal.isCompleted).toBe(true);
      expect(completedGet.body.goal.status).toBe('COMPLETED');
      expect(completedGet.body.contributions).toHaveLength(7); // 1 + 1 + 5

      // 5. Concurrent overdraft-racing withdrawals: 3 parallel $400 withdrawals against $1000 ->
      // FOR UPDATE guarantees AT MOST 2 succeed ($200 left), 1 MUST fail with 400 INSUFFICIENT_GOAL_BALANCE!
      const raceWithdrawals = await Promise.all(
        Array.from({ length: 3 }, (_, i) =>
          request(app)
            .post(`/api/goals/${goalId}/withdraw`)
            .set('Authorization', `Bearer ${userA.token}`)
            .send({ amount: 400, notes: `Concurrent withdraw #${i + 1}` })
        )
      );
      const okWithdrawals = raceWithdrawals.filter((r) => r.status === 200);
      const rejectedWithdrawals = raceWithdrawals.filter((r) => r.status === 400);
      expect(okWithdrawals).toHaveLength(2);
      expect(rejectedWithdrawals).toHaveLength(1);
      expect(rejectedWithdrawals[0].body.code).toBe('INSUFFICIENT_GOAL_BALANCE');

      const finalGoal = await request(app)
        .get(`/api/goals/${goalId}`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(finalGoal.body.goal.currentAmount).toBe(200);

      // 6. Cross-tenant IDOR protection on withdraw
      const idorWithdraw = await request(app)
        .post(`/api/goals/${goalId}/withdraw`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ amount: 50 });
      expect(idorWithdraw.status).toBe(404);
    });
  }
);
