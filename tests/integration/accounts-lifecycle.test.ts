import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.DATABASE_URL?.trim();
const isPostgresConfigured = Boolean(
  dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))
);

describe.skipIf(!isPostgresConfigured)(
  'Phase 09 — Accounts Lifecycle, Archiving, Idempotency & Reconciliation (PostgreSQL)',
  () => {
    let app: typeof import('../../server.js').app;
    let closeDatabase: typeof import('../../server/db/index.js').closeDatabase;
    let getDatabaseAdapter: typeof import('../../server/db/index.js').getDatabaseAdapter;

    beforeAll(async () => {
      const dbMod = await import('../../server/db/index.js');
      closeDatabase = dbMod.closeDatabase;
      getDatabaseAdapter = dbMod.getDatabaseAdapter;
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
          password: 'AccountsVault!2026',
          currency: 'USD',
        });
      expect(res.status).toBe(201);
      return { token: res.body.token as string, userId: res.body.user.id as string };
    }

    it('enforces full lifecycle across savings, credit card, asset, liability, idempotency, archiving, reconciliation, and cross-tenant isolation', async () => {
      const userA = await registerUser('acc_life_a');
      const userB = await registerUser('acc_life_b');

      // 1. Idempotent creation of Savings account (USD)
      const createKey = `acc-create-${Date.now()}`;
      const savRes1 = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', createKey)
        .send({
          name: 'High Yield Savings',
          institution: 'Ally Bank',
          accountType: 'SAVINGS',
          currency: 'USD',
          openingBalance: 2500.5,
        });
      expect(savRes1.status).toBe(201);
      const savId = savRes1.body.account.id as string;

      // Replaying exact Idempotency-Key returns same account without duplicate creation
      const savRes2 = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', createKey)
        .send({
          name: 'High Yield Savings',
          institution: 'Ally Bank',
          accountType: 'SAVINGS',
          currency: 'USD',
          openingBalance: 2500.5,
        });
      expect(savRes2.status).toBe(201);
      expect(savRes2.body.account.id).toBe(savId);

      // 2. Create Credit Card with signed opening balance owed & credit limit
      const ccRes = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          name: 'Sapphire Reserve',
          institution: 'Chase',
          accountType: 'CREDIT_CARD',
          currency: 'USD',
          openingBalance: -350.25,
          creditLimit: 5000,
        });
      expect(ccRes.status).toBe(201);
      expect(ccRes.body.account.currentBalance).toBe(-350.25);
      expect(ccRes.body.account.availableBalance).toBe(4649.75);

      // 3. Create multi-currency Asset (EUR) & Liability (USD)
      const assetRes = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          name: 'Euro Treasury Bond',
          institution: 'EU Broker',
          accountType: 'ASSET',
          currency: 'EUR',
          openingBalance: 1000,
        });
      expect(assetRes.status).toBe(201);

      const liabRes = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          name: 'Tax Payable Reserve',
          institution: 'Internal Revenue',
          accountType: 'LIABILITY',
          currency: 'USD',
          openingBalance: -500,
        });
      expect(liabRes.status).toBe(201);

      // 4. Reject arbitrary direct currentBalance overwrite on PATCH
      const directBalPatch = await request(app)
        .patch(`/api/accounts/${savId}`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ currentBalance: 999999 });
      expect(directBalPatch.status).toBe(400);
      expect(directBalPatch.body.code).toBe('DIRECT_BALANCE_EDIT_FORBIDDEN');

      // 5. Link real transaction and verify chronological history & reconciliation
      const txRes = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          accountId: savId,
          description: 'Interest Payout',
          merchant: 'Ally Bank',
          amount: 125.25,
          type: 'INCOME',
          category: 'Investment',
          date: '2026-12-15',
          paymentMethod: 'Bank Transfer',
        });
      expect(txRes.status).toBe(201);

      const histRes = await request(app)
        .get(`/api/accounts/${savId}/history`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(histRes.status).toBe(200);
      expect(histRes.body.reconciliation.isReconciled).toBe(true);
      expect(histRes.body.reconciliation.expectedBalance).toBe(2625.75);
      expect(histRes.body.history).toHaveLength(2);

      // 6. Inject simulated DB balance drift and verify idempotent reconciliation heals + supports statement adjustment
      const adapter = getDatabaseAdapter();
      await adapter.execute(
        `UPDATE accounts SET current_balance = 2000.00 WHERE id = $1 AND user_id = $2;`,
        [savId, userA.userId]
      );
      const driftCheck = await request(app)
        .get(`/api/accounts/${savId}/history`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(driftCheck.body.reconciliation.isReconciled).toBe(false);
      expect(driftCheck.body.reconciliation.discrepancy).toBe(625.75);

      const reconKey = `acc-recon-${Date.now()}`;
      const reconRes1 = await request(app)
        .post(`/api/accounts/${savId}/reconcile`)
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', reconKey)
        .send({ targetStatementBalance: 2700, note: 'Year-end bank statement match' });
      expect(reconRes1.status).toBe(200);
      expect(reconRes1.body.reconciledBalance).toBe(2700);
      expect(reconRes1.body.adjustmentTransaction).toBeTruthy();
      expect(reconRes1.body.adjustmentTransaction.amount).toBe(74.25);

      // Replaying reconciliation with same Idempotency-Key must NOT create a second adjustment
      const reconRes2 = await request(app)
        .post(`/api/accounts/${savId}/reconcile`)
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', reconKey)
        .send({ targetStatementBalance: 2700, note: 'Year-end bank statement match' });
      expect(reconRes2.status).toBe(200);
      expect(reconRes2.body.adjustmentTransaction.id).toBe(reconRes1.body.adjustmentTransaction.id);

      // 7. Archive Savings account -> excluded from active net worth AND blocks new transactions
      const archiveRes = await request(app)
        .post(`/api/accounts/${savId}/archive`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(archiveRes.status).toBe(200);
      expect(archiveRes.body.account.status).toBe('CLOSED');

      const txOnArchived = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          accountId: savId,
          description: 'Blocked Write',
          merchant: 'Test',
          amount: 50,
          type: 'EXPENSE',
          category: 'Other',
          date: '2026-12-20',
          paymentMethod: 'Bank Transfer',
        });
      expect(txOnArchived.status).toBe(409);
      expect(txOnArchived.body.code).toBe('ACCOUNT_ARCHIVED');

      const listWithArchived = await request(app)
        .get('/api/accounts?includeArchived=true')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(listWithArchived.status).toBe(200);
      expect(listWithArchived.body.archivedAccountCount).toBe(1);
      // Archived 2700 excluded; active assets = 1000 EUR; liabilities = 350.25 + 500 = 850.25
      expect(listWithArchived.body.totalAssets).toBe(1000);
      expect(listWithArchived.body.totalLiabilities).toBe(850.25);
      expect(listWithArchived.body.hasMultipleCurrencies).toBe(true);
      expect(listWithArchived.body.liveBankConnectivity).toBe(false);

      // Unarchive restores balance to active net worth
      const unarchiveRes = await request(app)
        .post(`/api/accounts/${savId}/unarchive`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(unarchiveRes.status).toBe(200);
      expect(unarchiveRes.body.account.status).toBe('ACTIVE');

      // 8. Cross-tenant IDOR protection: User B blocked across every endpoint
      for (const call of [
        request(app).get(`/api/accounts/${savId}`).set('Authorization', `Bearer ${userB.token}`),
        request(app)
          .get(`/api/accounts/${savId}/history`)
          .set('Authorization', `Bearer ${userB.token}`),
        request(app)
          .post(`/api/accounts/${savId}/archive`)
          .set('Authorization', `Bearer ${userB.token}`),
        request(app)
          .post(`/api/accounts/${savId}/reconcile`)
          .set('Authorization', `Bearer ${userB.token}`)
          .send({}),
      ]) {
        const res = await call;
        expect(res.status).toBe(404);
      }
    });
  }
);
