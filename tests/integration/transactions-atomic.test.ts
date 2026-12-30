import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.DATABASE_URL?.trim();
const isPostgresConfigured = Boolean(
  dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))
);

describe.skipIf(!isPostgresConfigured)(
  'Phase 10 — Atomic Transactions, Deadlock-Free Transfers, Reversals & Concurrency (PostgreSQL)',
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
          password: 'TxVaultSecure!2026',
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
          institution: 'Test Bank',
          accountType: opts.accountType,
          currency: opts.currency || 'USD',
          openingBalance: opts.openingBalance,
        });
      expect(res.status).toBe(201);
      return res.body.account as { id: string; currentBalance: number };
    }

    it('enforces idempotency, validation, tenant isolation, archived account guards, and rollback semantics', async () => {
      const userA = await registerUser('tx_guard_a');
      const userB = await registerUser('tx_guard_b');

      const accA = await createAccount(userA.token, {
        name: 'Primary Checking',
        accountType: 'BANK',
        openingBalance: 1000,
      });
      const accEur = await createAccount(userA.token, {
        name: 'Euro Savings',
        accountType: 'SAVINGS',
        currency: 'EUR',
        openingBalance: 500,
      });
      const accB = await createAccount(userB.token, {
        name: 'Tenant B Vault',
        accountType: 'BANK',
        openingBalance: 2000,
      });

      // 1. Reject invalid / zero / negative amounts
      for (const badAmount of [0, -25, 'NaN']) {
        const badRes = await request(app)
          .post('/api/transactions')
          .set('Authorization', `Bearer ${userA.token}`)
          .send({
            description: 'Invalid Amount Test',
            amount: badAmount,
            type: 'EXPENSE',
            accountId: accA.id,
          });
        expect(badRes.status).toBe(400);
      }

      // 2. Reject single-leg TRANSFER via POST /api/transactions
      const singleLegTrf = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          description: 'Improper Single-Leg Transfer',
          amount: 100,
          type: 'TRANSFER',
          accountId: accA.id,
        });
      expect(singleLegTrf.status).toBe(400);
      expect(singleLegTrf.body.code).toBe('USE_TRANSFER_ENDPOINT');

      // 3. Reject unauthorized cross-tenant accountId on transaction and transfer
      const idorTx = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          description: 'IDOR Expense',
          amount: 50,
          type: 'EXPENSE',
          accountId: accB.id,
        });
      expect(idorTx.status).toBe(404);

      const idorTrf = await request(app)
        .post('/api/transactions/transfer')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          fromAccountId: accA.id,
          toAccountId: accB.id,
          amount: 50,
        });
      expect(idorTrf.status).toBe(404);

      // 4. Reject cross-currency transfer & same-account transfer with zero balance drift
      const fxTrf = await request(app)
        .post('/api/transactions/transfer')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          fromAccountId: accA.id,
          toAccountId: accEur.id,
          amount: 100,
        });
      expect(fxTrf.status).toBe(400);
      expect(fxTrf.body.code).toBe('CURRENCY_MISMATCH');

      const selfTrf = await request(app)
        .post('/api/transactions/transfer')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          fromAccountId: accA.id,
          toAccountId: accA.id,
          amount: 100,
        });
      expect(selfTrf.status).toBe(400);
      expect(selfTrf.body.code).toBe('SAME_ACCOUNT_TRANSFER');

      // 5. Idempotency-Key deduplication prevents duplicate balance mutations; payload mismatch returns 409
      const idemKey = `tx-idem-${Date.now()}`;
      const create1 = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', idemKey)
        .send({
          description: 'Coffee Roasters',
          amount: 18.5,
          type: 'EXPENSE',
          category: 'Food',
          accountId: accA.id,
          date: '2026-12-10',
        });
      expect(create1.status).toBe(201);

      const create2 = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', idemKey)
        .send({
          description: 'Coffee Roasters',
          amount: 18.5,
          type: 'EXPENSE',
          category: 'Food',
          accountId: accA.id,
          date: '2026-12-10',
        });
      expect(create2.status).toBe(201);
      expect(create2.body.transaction.id).toBe(create1.body.transaction.id);

      const conflictReplay = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', idemKey)
        .send({
          description: 'Different Payload Same Key',
          amount: 99.0,
          type: 'EXPENSE',
          accountId: accA.id,
          date: '2026-12-10',
        });
      expect(conflictReplay.status).toBe(409);

      // Verify balance deducted exactly ONCE (1000 - 18.50 = 981.50)
      const hist = await request(app)
        .get(`/api/accounts/${accA.id}/history`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(hist.status).toBe(200);
      expect(hist.body.reconciliation.storedBalance).toBe(981.5);
      expect(hist.body.reconciliation.isReconciled).toBe(true);

      // 6. Archived account rejects transfers
      const archiveRes = await request(app)
        .post(`/api/accounts/${accEur.id}/archive`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(archiveRes.status).toBe(200);

      const archivedTrf = await request(app)
        .post('/api/transactions/transfer')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          fromAccountId: accA.id,
          toAccountId: accEur.id,
          amount: 10,
        });
      expect(archivedTrf.status).toBe(409);
      expect(archivedTrf.body.code).toBe('ACCOUNT_ARCHIVED');
    });

    it('handles atomic transfers, dashboard exclusion, refunds, adjustments, safe reversals, and deadlock-free concurrent transfers', async () => {
      const user = await registerUser('tx_conc');

      const acc1 = await createAccount(user.token, {
        name: 'Operating Checking',
        accountType: 'BANK',
        openingBalance: 5000,
      });
      const acc2 = await createAccount(user.token, {
        name: 'Reserve Savings',
        accountType: 'SAVINGS',
        openingBalance: 2000,
      });

      // 1. Record income (+1500), expense (-300), refund (+75), and credit adjustment (+25)
      const incRes = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${user.token}`)
        .send({
          description: 'Payroll Deposit',
          amount: 1500,
          type: 'INCOME',
          category: 'Salary',
          accountId: acc1.id,
          date: '2026-12-05',
        });
      expect(incRes.status).toBe(201);

      const expRes = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${user.token}`)
        .send({
          description: 'Electronics Purchase',
          amount: 300,
          type: 'EXPENSE',
          category: 'Shopping',
          accountId: acc1.id,
          date: '2026-12-06',
        });
      expect(expRes.status).toBe(201);
      const expenseId = expRes.body.transaction.id as string;

      const refRes = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${user.token}`)
        .send({
          description: 'Partial Electronics Refund',
          amount: 75,
          type: 'REFUND',
          category: 'Shopping',
          accountId: acc1.id,
          date: '2026-12-07',
        });
      expect(refRes.status).toBe(201);

      const adjRes = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${user.token}`)
        .send({
          description: 'Fee Rebate Adjustment',
          amount: 25,
          type: 'ADJUSTMENT',
          adjustmentDirection: 'CREDIT',
          category: 'Other',
          accountId: acc1.id,
          date: '2026-12-08',
        });
      expect(adjRes.status).toBe(201);
      // acc1 is now 5000 + 1500 - 300 + 75 + 25 = 6300; acc2 = 2000; Net Worth = 8300

      // 2. Atomic Transfer (1000 from acc1 -> acc2)
      const trfKey = `trf-idem-${Date.now()}`;
      const trfRes = await request(app)
        .post('/api/transactions/transfer')
        .set('Authorization', `Bearer ${user.token}`)
        .set('Idempotency-Key', trfKey)
        .send({
          fromAccountId: acc1.id,
          toAccountId: acc2.id,
          amount: 1000,
          date: '2026-12-09',
          description: 'Monthly Reserve Sweep',
        });
      expect(trfRes.status).toBe(201);
      expect(trfRes.body.fromAccountBalance).toBe(5300);
      expect(trfRes.body.toAccountBalance).toBe(3000);
      const outTxId = trfRes.body.outgoingTransaction.id as string;

      // Idempotent transfer replay does NOT move funds twice
      const trfReplay = await request(app)
        .post('/api/transactions/transfer')
        .set('Authorization', `Bearer ${user.token}`)
        .set('Idempotency-Key', trfKey)
        .send({
          fromAccountId: acc1.id,
          toAccountId: acc2.id,
          amount: 1000,
          date: '2026-12-09',
          description: 'Monthly Reserve Sweep',
        });
      expect(trfReplay.status).toBe(201);
      expect(trfReplay.body.transferGroupId).toBe(trfRes.body.transferGroupId);

      // Single-leg amount edit on a transfer must be rejected with 400 TRANSFER_EDIT_RESTRICTED
      const badTrfEdit = await request(app)
        .patch(`/api/transactions/${outTxId}`)
        .set('Authorization', `Bearer ${user.token}`)
        .send({ amount: 9999 });
      expect(badTrfEdit.status).toBe(400);
      expect(badTrfEdit.body.code).toBe('TRANSFER_EDIT_RESTRICTED');

      // 3. Dashboard overview strictly excludes transfer & adjustment from income/expenses
      const dashRes = await request(app)
        .get('/api/dashboard?period=ALL')
        .set('Authorization', `Bearer ${user.token}`);
      expect(dashRes.status).toBe(200);
      expect(dashRes.body.monthlyIncome).toBe(1500);
      expect(dashRes.body.monthlyExpenses).toBe(225); // 300 - 75 refund
      expect(dashRes.body.totalNetWorth).toBe(8300);

      // 4. Safe Reversal on EXPENSE + double-reversal rejection (409 ALREADY_REVERSED)
      const revExp = await request(app)
        .post(`/api/transactions/${expenseId}/reverse`)
        .set('Authorization', `Bearer ${user.token}`)
        .send({ reason: 'Merchant cancelled order' });
      expect(revExp.status).toBe(201);
      expect(revExp.body.updatedAccounts[0].currentBalance).toBe(5600); // 5300 + 300

      const doubleRev = await request(app)
        .post(`/api/transactions/${expenseId}/reverse`)
        .set('Authorization', `Bearer ${user.token}`)
        .send({ reason: 'Duplicate reversal attempt' });
      expect(doubleRev.status).toBe(409);
      expect(doubleRev.body.code).toBe('ALREADY_REVERSED');

      // 5. Safe Reversal on paired TRANSFER restores BOTH accounts atomically
      const revTrf = await request(app)
        .post(`/api/transactions/${outTxId}/reverse`)
        .set('Authorization', `Bearer ${user.token}`)
        .send({ reason: 'Reverse reserve sweep' });
      expect(revTrf.status).toBe(201);
      expect(revTrf.body.reversedTransactionIds).toHaveLength(2);
      expect(revTrf.body.reversalTransactions).toHaveLength(2);
      // acc1: 5600 + 1000 = 6600; acc2: 3000 - 1000 = 2000

      // 6. Concurrent opposite-direction transfers (A -> B and B -> A) + concurrent expenses!
      // Ascending row-lock ordering MUST prevent deadlocks and keep exact final balances.
      const concurrentOps = [
        // 3 transfers A -> B of $50 each (-150 A, +150 B)
        ...Array.from({ length: 3 }, (_, i) =>
          request(app)
            .post('/api/transactions/transfer')
            .set('Authorization', `Bearer ${user.token}`)
            .send({
              fromAccountId: acc1.id,
              toAccountId: acc2.id,
              amount: 50,
              date: '2026-12-10',
              description: `Concurrent A->B #${i + 1}`,
            })
        ),
        // 3 transfers B -> A of $30 each (+90 A, -90 B)
        ...Array.from({ length: 3 }, (_, i) =>
          request(app)
            .post('/api/transactions/transfer')
            .set('Authorization', `Bearer ${user.token}`)
            .send({
              fromAccountId: acc2.id,
              toAccountId: acc1.id,
              amount: 30,
              date: '2026-12-10',
              description: `Concurrent B->A #${i + 1}`,
            })
        ),
        // 4 concurrent expenses on A of $10 each (-40 A)
        ...Array.from({ length: 4 }, (_, i) =>
          request(app)
            .post('/api/transactions')
            .set('Authorization', `Bearer ${user.token}`)
            .send({
              description: `Concurrent Expense #${i + 1}`,
              amount: 10,
              type: 'EXPENSE',
              category: 'Food',
              accountId: acc1.id,
              date: '2026-12-10',
            })
        ),
      ];

      const results = await Promise.all(concurrentOps);
      for (const r of results) {
        expect(r.status).toBe(201);
      }

      // Expected: acc1 = 6600 - 150 + 90 - 40 = 6500; acc2 = 2000 + 150 - 90 = 2060
      const [h1, h2] = await Promise.all([
        request(app)
          .get(`/api/accounts/${acc1.id}/history`)
          .set('Authorization', `Bearer ${user.token}`),
        request(app)
          .get(`/api/accounts/${acc2.id}/history`)
          .set('Authorization', `Bearer ${user.token}`),
      ]);
      expect(h1.status).toBe(200);
      expect(h2.status).toBe(200);
      expect(h1.body.reconciliation.storedBalance).toBe(6500);
      expect(h1.body.reconciliation.isReconciled).toBe(true);
      expect(h2.body.reconciliation.storedBalance).toBe(2060);
      expect(h2.body.reconciliation.isReconciled).toBe(true);

      // 7. Paired transfer DELETE removes both legs and restores both accounts cleanly
      const delTrfRes = await request(app)
        .post('/api/transactions/transfer')
        .set('Authorization', `Bearer ${user.token}`)
        .send({
          fromAccountId: acc1.id,
          toAccountId: acc2.id,
          amount: 200,
          date: '2026-12-11',
          description: 'Transfer To Delete',
        });
      expect(delTrfRes.status).toBe(201);
      const delOutId = delTrfRes.body.outgoingTransaction.id as string;

      const delRes = await request(app)
        .delete(`/api/transactions/${delOutId}`)
        .set('Authorization', `Bearer ${user.token}`);
      expect(delRes.status).toBe(200);
      expect(delRes.body.deletedTransactionIds).toHaveLength(2);

      const [h1AfterDel, h2AfterDel] = await Promise.all([
        request(app)
          .get(`/api/accounts/${acc1.id}/history`)
          .set('Authorization', `Bearer ${user.token}`),
        request(app)
          .get(`/api/accounts/${acc2.id}/history`)
          .set('Authorization', `Bearer ${user.token}`),
      ]);
      expect(h1AfterDel.body.reconciliation.storedBalance).toBe(6500);
      expect(h2AfterDel.body.reconciliation.storedBalance).toBe(2060);
    });
  }
);
