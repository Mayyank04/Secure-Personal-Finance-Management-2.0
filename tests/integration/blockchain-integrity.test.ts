import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../../server.js';
import { PostgresAdapter } from '../../server/db/postgres.js';
import { setDatabaseAdapter } from '../../server/db/index.js';
import { db } from '../../server/db.js';
import { blockchainAdapter } from '../../server/blockchain.js';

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
      password: 'LedgerPhase19!2026',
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
  'Phase 19 — Cryptographic Audit Integrity, Concurrency & Tamper Detection (PostgreSQL)',
  () => {
    let adapter: PostgresAdapter;

    beforeAll(async () => {
      adapter = new PostgresAdapter(TEST_DB_URL!);
      await adapter.init();
      setDatabaseAdapter(adapter);
      db.clearAll();
      await adapter.hydrateMemoryDb(db);
      blockchainAdapter.resetLedger();
      await blockchainAdapter.loadFromDatabase();
    }, 30_000);

    afterAll(async () => {
      if (adapter) await adapter.close();
    });

    it('serializes concurrent ledger writes atomically, preserves append-only correction lineage, enforces tenant isolation, and creates verifiable checkpoints', async () => {
      const userA = await registerUser('Alice Ledger', `alice_p19_${Date.now()}@cipherledger.test`);
      const userB = await registerUser('Bob Ledger', `bob_p19_${Date.now()}@cipherledger.test`);

      const accRes = await request(app)
        .post('/api/accounts')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          name: 'Audit Checking',
          institution: 'Meridian Bank',
          accountType: 'BANK',
          currency: 'USD',
          openingBalance: 10000,
        });
      expect(accRes.status).toBe(201);
      const accountId = accRes.body.account.id as string;

      // 1. Fire 10 concurrent transaction creations simultaneously -> atomic advisory-locked ledger writes!
      const concurrentWrites = Array.from({ length: 10 }, (_, idx) =>
        request(app)
          .post('/api/transactions')
          .set('Cookie', userA.cookies)
          .set('X-CSRF-Token', userA.csrfToken)
          .send({
            description: `Concurrent Ledger Tx #${idx + 1}`,
            amount: 25.5 + idx,
            type: 'EXPENSE',
            category: 'Groceries',
            paymentMethod: 'Debit Card',
            merchant: `Merchant ${idx + 1}`,
            accountId,
            date: '2026-08-15',
          })
      );
      const responses = await Promise.all(concurrentWrites);
      for (const r of responses) {
        expect(r.status).toBe(201);
        expect(r.body.transaction.blockchainHash).toMatch(/^[a-f0-9]{64}$/);
      }

      // All 10 concurrent transactions must have strictly distinct, monotonic block numbers
      const blockNums = responses.map((r) => Number(r.body.transaction.blockNumber));
      expect(new Set(blockNums).size).toBe(10);

      // Full DB chain audit must pass with zero gaps or link errors
      const verifyChainRes = await request(app)
        .post('/api/blockchain/verify-chain')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken);
      expect(verifyChainRes.status).toBe(200);
      expect(verifyChainRes.body.isValid).toBe(true);
      expect(verifyChainRes.body.source).toBe('DATABASE');
      expect(verifyChainRes.body.failedBlocks).toEqual([]);

      // 2. Append-only correction lineage: PATCH first transaction -> preserves Rev #1 and appends Rev #2!
      const targetTxId = responses[0].body.transaction.id as string;
      const origHash = responses[0].body.transaction.blockchainHash as string;

      const patchRes = await request(app)
        .patch(`/api/transactions/${targetTxId}`)
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ category: 'Food', description: 'Concurrent Ledger Tx #1 (Reclassified)' });
      expect(patchRes.status).toBe(200);
      expect(patchRes.body.transaction.blockchainHash).not.toBe(origHash);

      const historyRes = await request(app)
        .get(`/api/blockchain/record-history/${targetTxId}`)
        .set('Cookie', userA.cookies);
      expect(historyRes.status).toBe(200);
      expect(historyRes.body.revisionCount).toBe(2);
      expect(historyRes.body.history[0].revisionNumber).toBe(1);
      expect(historyRes.body.history[0].sha256Hash).toBe(origHash);
      expect(historyRes.body.history[1].revisionNumber).toBe(2);
      expect(historyRes.body.history[1].eventType).toBe('TRANSACTION_CORRECTED');
      expect(historyRes.body.history[1].previousRecordHash).toBe(origHash);
      expect(historyRes.body.history[1].supersedesRecordId).toBe(historyRes.body.history[0].id);

      // Cross-tenant isolation: User B cannot inspect User A's record history or verify User A's tx
      const crossHistory = await request(app)
        .get(`/api/blockchain/record-history/${targetTxId}`)
        .set('Cookie', userB.cookies);
      expect(crossHistory.status).toBe(404);

      const crossVerify = await request(app)
        .post('/api/blockchain/verify')
        .set('Cookie', userB.cookies)
        .set('X-CSRF-Token', userB.csrfToken)
        .send({ transactionId: targetTxId });
      expect(crossVerify.status).toBe(404);

      // Individual transaction verification passes and returns full 2-revision history
      const verifyTxRes = await request(app)
        .post('/api/blockchain/verify')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ transactionId: targetTxId });
      expect(verifyTxRes.status).toBe(200);
      expect(verifyTxRes.body.verified).toBe(true);
      expect(verifyTxRes.body.revisionCount).toBe(2);

      // 3. Signed Checkpoint creation + verification + honest trust assumptions
      const cpRes = await request(app)
        .post('/api/blockchain/checkpoint')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ externalReference: 'offline-archive-batch-01' });
      expect(cpRes.status).toBe(201);
      expect(cpRes.body.checkpoint.signatureValid).toBe(true);
      expect(cpRes.body.checkpoint.anchorType).toBe('EXTERNAL_ANCHOR');

      const statusRes = await request(app)
        .get('/api/blockchain/status')
        .set('Cookie', userA.cookies);
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.isDistributedNetwork).toBe(false);
      expect(statusRes.body.ledgerType).toBe('LOCAL_APPEND_ONLY_HASH_CHAIN');
      expect(Array.isArray(statusRes.body.trustAssumptions)).toBe(true);

      // 4. Isolated tamper sandbox + demo tamper isolation: NEVER modifies real user transactions
      const sandboxRes = await request(app)
        .post('/api/blockchain/tamper-sandbox')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ scenario: 'MISSING_BLOCK' });
      expect(sandboxRes.status).toBe(200);
      expect(sandboxRes.body.isolatedSandbox).toBe(true);
      expect(sandboxRes.body.realUserDataModified).toBe(false);
      expect(sandboxRes.body.baselineValid).toBe(true);
      expect(sandboxRes.body.tamperedValid).toBe(false);

      const demoSimRes = await request(app)
        .post('/api/demo/simulate-tamper')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken);
      expect(demoSimRes.status).toBe(200);
      expect(demoSimRes.body.isolatedSandbox).toBe(true);
      expect(demoSimRes.body.realUserDataModified).toBe(false);

      // Verify User A's real transaction is STILL 100% pristine!
      const stillPristine = await request(app)
        .post('/api/blockchain/verify')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ transactionId: targetTxId });
      expect(stillPristine.status).toBe(200);
      expect(stillPristine.body.verified).toBe(true);

      // 5. Direct SQL off-chain mutation is immediately caught by DB-backed verification!
      await adapter.execute(`UPDATE transactions SET amount = 99999.99 WHERE id = $1;`, [
        targetTxId,
      ]);
      const tamperedTxCheck = await request(app)
        .post('/api/blockchain/verify')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ transactionId: targetTxId });
      expect(tamperedTxCheck.status).toBe(200);
      expect(tamperedTxCheck.body.verified).toBe(false);
      expect(tamperedTxCheck.body.status).toBe('MISMATCH_DETECTED');

      // 6. Direct SQL block tampering / missing block is immediately caught by DB-backed verify-chain!
      const latestBlockNum = Math.max(...blockNums);
      await adapter.execute(
        `UPDATE blockchain_blocks SET merkle_root = $1 WHERE block_number = $2;`,
        ['deadbeef'.repeat(8), latestBlockNum - 1]
      );
      const brokenChainRes = await request(app)
        .post('/api/blockchain/verify-chain')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken);
      expect(brokenChainRes.status).toBe(200);
      expect(brokenChainRes.body.isValid).toBe(false);
      expect(brokenChainRes.body.failedBlocks).toContain(latestBlockNum - 1);
      expect(brokenChainRes.body.violations.length).toBeGreaterThan(0);
    }, 30_000);
  }
);
