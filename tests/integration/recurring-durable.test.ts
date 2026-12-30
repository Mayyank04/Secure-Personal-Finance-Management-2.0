import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.DATABASE_URL?.trim();
const isPostgresConfigured = Boolean(
  dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))
);

describe.skipIf(!isPostgresConfigured)(
  'Phase 12 — Durable Recurring Scheduler, Idempotent Occurrences & Payment Reconciliation (PostgreSQL)',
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
          password: 'RecurVault!2026',
          currency: 'USD',
        });
      expect(res.status).toBe(201);
      return { token: res.body.token as string, userId: res.body.user.id as string };
    }

    async function createAccount(token: string, openingBalance: number) {
      const res = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Operating Checking',
          institution: 'Mercury Bank',
          accountType: 'BANK',
          currency: 'USD',
          openingBalance,
        });
      expect(res.status).toBe(201);
      return res.body.account as { id: string };
    }

    it('guarantees idempotent duplicate/concurrent scheduler execution, planned-vs-completed separation, month-end/leap-year settlement, and cancellation', async () => {
      const userA = await registerUser('rec_pg_a');
      const userB = await registerUser('rec_pg_b');
      const acc = await createAccount(userA.token, 2000);

      // 1. Create a MONTHLY bill anchored on day 31 (2026-01-31 -> next cycle 2026-02-28!)
      const billRes = await request(app)
        .post('/api/bills')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          name: 'Apartment Fiber Internet',
          merchant: 'Sonic Fiber',
          amount: 120,
          category: 'Utilities',
          dueDate: '2026-01-31',
          frequency: 'MONTHLY',
          anchorDay: 31,
          timezone: 'America/New_York',
          reminderDaysBefore: 5,
          accountId: acc.id,
        });
      expect(billRes.status).toBe(201);
      const billId = billRes.body.bill.id as string;

      // 2. Create an ACTIVE subscription starting on 2028-01-31 (leap year -> next cycle 2028-02-29!)
      const subRes = await request(app)
        .post('/api/subscriptions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          name: 'GitHub Team',
          merchant: 'GitHub',
          amount: 24,
          frequency: 'MONTHLY',
          nextBillingDate: '2028-01-31',
          anchorDay: 31,
          timezone: 'UTC',
          accountId: acc.id,
        });
      expect(subRes.status).toBe(201);
      const subId = subRes.body.subscription.id as string;

      // 3. Duplicate & Concurrent Scheduler Execution MUST be strictly idempotent!
      const schedRun1 = await request(app)
        .post('/api/bills/run-scheduler')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ timeZone: 'America/New_York', horizonDays: 45 });
      expect(schedRun1.status).toBe(200);
      const countAfterRun1 = schedRun1.body.totalOccurrences as number;
      expect(countAfterRun1).toBeGreaterThanOrEqual(2);

      // Run 5 concurrent duplicate scheduler executions -> ZERO new occurrences created!
      const concurrentRuns = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(app)
            .post('/api/bills/run-scheduler')
            .set('Authorization', `Bearer ${userA.token}`)
            .send({ timeZone: 'America/New_York', horizonDays: 45 })
        )
      );
      for (const r of concurrentRuns) {
        expect(r.status).toBe(200);
        expect(r.body.createdCount).toBe(0);
        expect(r.body.totalOccurrences).toBe(countAfterRun1);
      }

      // 4. Planned / Overdue reminders MUST NOT alter account balance or Dashboard expenses!
      const dashBeforePay = await request(app)
        .get('/api/dashboard?period=ALL')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(dashBeforePay.status).toBe(200);
      expect(dashBeforePay.body.monthlyExpenses).toBe(0);
      expect(dashBeforePay.body.totalNetWorth).toBe(2000);

      // 5. Settle Bill Atomically -> debits account by $120, schedules next occurrence 2026-02-28!
      const payRes = await request(app)
        .post(`/api/bills/${billId}/pay`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ accountId: acc.id, paymentDate: '2026-01-31' });
      expect(payRes.status).toBe(200);
      expect(payRes.body.bill.status).toBe('PAID');
      expect(payRes.body.nextScheduledDate).toBe('2026-02-28');
      expect(payRes.body.transactionId).toBeTruthy();

      // Re-paying already paid bill returns 409 BILL_ALREADY_PAID
      const dupPay = await request(app)
        .post(`/api/bills/${billId}/pay`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ accountId: acc.id });
      expect(dupPay.status).toBe(409);
      expect(dupPay.body.code).toBe('BILL_ALREADY_PAID');

      // 6. Renew leap-year Subscription Atomically -> debits $24, advances 2028-01-31 -> 2028-02-29!
      const renewRes = await request(app)
        .post(`/api/subscriptions/${subId}/renew`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ accountId: acc.id, renewalDate: '2028-01-31' });
      expect(renewRes.status).toBe(200);
      expect(renewRes.body.nextRenewalDate).toBe('2028-02-29');
      expect(renewRes.body.updatedAccountBalance).toBe(1856); // 2000 - 120 - 24

      // Attempting to settle the exact same 2028-01-31 cycle again returns 409 OCCURRENCE_ALREADY_PAID
      const dupRenew = await request(app)
        .post(`/api/subscriptions/${subId}/renew`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ accountId: acc.id, renewalDate: '2028-01-31' });
      expect(dupRenew.status).toBe(409);
      expect(dupRenew.body.code).toBe('OCCURRENCE_ALREADY_PAID');

      // Verify account reconciles to exact cent ($1,856) and Dashboard reflects $144 settled expenses
      const accHist = await request(app)
        .get(`/api/accounts/${acc.id}/history`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(accHist.body.reconciliation.isReconciled).toBe(true);
      expect(accHist.body.reconciliation.storedBalance).toBe(1856);

      const dashAfterSettle = await request(app)
        .get('/api/dashboard?period=ALL')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(dashAfterSettle.body.monthlyExpenses).toBe(144); // 120 + 24

      // 7. Cancelling subscription cancels its planned 2028-02-29 occurrence and blocks renewal
      const cancelRes = await request(app)
        .patch(`/api/subscriptions/${subId}/status`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ status: 'CANCELLED' });
      expect(cancelRes.status).toBe(200);

      const renewCancelled = await request(app)
        .post(`/api/subscriptions/${subId}/renew`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ accountId: acc.id });
      expect(renewCancelled.status).toBe(409);
      expect(renewCancelled.body.code).toBe('SUBSCRIPTION_NOT_ACTIVE');

      // 8. Cross-tenant IDOR protection
      const idorPay = await request(app)
        .post(`/api/bills/${billId}/pay`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({});
      expect(idorPay.status).toBe(404);

      const idorRenew = await request(app)
        .post(`/api/subscriptions/${subId}/renew`)
        .set('Authorization', `Bearer ${userB.token}`)
        .send({});
      expect(idorRenew.status).toBe(404);
    });
  }
);
