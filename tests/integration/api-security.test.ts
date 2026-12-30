import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import request from 'supertest';
import { PostgresAdapter, setDatabaseAdapter } from '../../server/db/index.js';
import { resetEnvConfigCache } from '../../server/config/env.js';
import { db } from '../../server/db.js';
import app from '../../server.js';

const { Pool } = pg;

const TEST_DB_URL = process.env.DATABASE_URL?.trim();
const HAS_POSTGRES = Boolean(
  TEST_DB_URL && (TEST_DB_URL.startsWith('postgres://') || TEST_DB_URL.startsWith('postgresql://'))
);

describe.skipIf(!HAS_POSTGRES)(
  'Phase 04 — API Authorization, HTTP Defenses & OpenAPI Parity',
  () => {
    let adapter: PostgresAdapter;
    let userAToken = '';
    let userAId = '';
    let userAAccountId = '';
    let userATxId = '';
    let userBToken = '';
    let userBReceiptId = '';

    beforeAll(async () => {
      const adminPool = new Pool({ connectionString: TEST_DB_URL });
      const client = await adminPool.connect();
      try {
        await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
      } finally {
        client.release();
        await adminPool.end();
      }

      db.clearAll();
      adapter = new PostgresAdapter(TEST_DB_URL!);
      await adapter.init();
      setDatabaseAdapter(adapter);

      const ts = Date.now();
      const regA = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Tenant Alpha',
          email: `p04_alpha_${ts}@cipherledger.test`,
          password: 'AlphaPassword!2026',
          currency: 'INR',
          // Attempt mass assignment on registration
          role: 'ADMIN',
          isEmailVerified: true,
          mfaEnabled: true,
        });
      expect(regA.status).toBe(201);
      userAToken = regA.body.token;
      userAId = regA.body.user.id;
      // Mass assignment must be ignored
      expect(regA.body.user.role).toBe('USER');
      expect(regA.body.user.isEmailVerified).toBe(false);
      expect(regA.body.user.mfaEnabled).toBe(false);

      const accA = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({
          name: 'Alpha Primary Vault',
          institution: 'HDFC Bank',
          accountType: 'BANK',
          currency: 'INR',
          openingBalance: 50000,
        });
      expect(accA.status).toBe(201);
      userAAccountId = accA.body.account.id;

      const txA = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({
          accountId: userAAccountId,
          amount: 2499.5,
          type: 'EXPENSE',
          description: 'Confidential Medical Clinic Visit',
          merchant: 'Apollo Private Clinic',
          category: 'Healthcare',
          date: '2026-08-18',
        });
      expect(txA.status).toBe(201);
      userATxId = txA.body.transaction.id;

      const regB = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Tenant Beta',
          email: `p04_beta_${ts}@cipherledger.test`,
          password: 'BetaPassword!2026',
          currency: 'INR',
        });
      expect(regB.status).toBe(201);
      userBToken = regB.body.token;

      const rcptB = await request(app)
        .post('/api/receipts')
        .set('Authorization', `Bearer ${userBToken}`)
        .send({
          manualMerchant: 'Beta Coffee',
          manualAmount: 350,
          manualCategory: 'Food',
        });
      expect(rcptB.status).toBe(201);
      userBReceiptId = rcptB.body.receipt.id;
    });

    afterAll(async () => {
      if (adapter) {
        await adapter.close();
      }
    });

    it('enforces CSP, HSTS (in prod), sensitive no-store caching, X-Powered-By removal, and strict CORS', async () => {
      const res = await request(app)
        .get('/api/accounts')
        .set('Authorization', `Bearer ${userAToken}`)
        .set('Origin', 'http://localhost:3002');

      expect(res.status).toBe(200);
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['content-security-policy']).toContain("default-src 'none'");
      expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
      expect(res.headers['cross-origin-resource-policy']).toBe('same-origin');
      expect(res.headers['x-permitted-cross-domain-policies']).toBe('none');
      expect(res.headers['cache-control']).toContain('no-store');
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3002');
      expect(res.headers['access-control-allow-credentials']).toBe('true');

      // Untrusted CORS preflight is strictly blocked and never emits wildcard "*"
      const evilPreflight = await request(app)
        .options('/api/accounts')
        .set('Origin', 'https://evil-fintech.example');
      expect(evilPreflight.status).toBe(403);
      expect(evilPreflight.headers['access-control-allow-origin']).toBeUndefined();

      // Non-origin requests never emit wildcard Access-Control-Allow-Origin: *
      const noOriginRes = await request(app).get('/api/live');
      expect(noOriginRes.headers['access-control-allow-origin']).toBeUndefined();

      // Production HSTS verification
      const prevNodeEnv = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = 'production';
        resetEnvConfigCache();
        const prodRes = await request(app).get('/api/live');
        expect(prodRes.headers['strict-transport-security']).toContain('max-age=31536000');
        expect(prodRes.headers['strict-transport-security']).toContain('includeSubDomains');
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
        resetEnvConfigCache();
      }
    });

    it('denies unauthenticated access across all protected, AI, backup, blockchain, and demo routes', async () => {
      const protectedProbes: Array<{
        method: 'get' | 'post';
        path: string;
        body?: Record<string, unknown>;
      }> = [
        {
          method: 'post',
          path: '/api/transactions/categorize-preview',
          body: { description: 'Uber' },
        },
        { method: 'get', path: '/api/blockchain/verify-block/0' },
        { method: 'post', path: '/api/blockchain/verify', body: { transactionId: userATxId } },
        { method: 'get', path: `/api/blockchain/verify-tx/${userATxId}` },
        { method: 'get', path: '/api/blockchain/audit' },
        { method: 'get', path: '/api/blockchain/blocks' },
        { method: 'post', path: '/api/security/backup/validate', body: {} },
        { method: 'post', path: '/api/demo/simulate-tamper', body: {} },
        { method: 'post', path: '/api/demo/reset-tamper', body: {} },
        { method: 'post', path: '/api/demo/reset', body: {} },
        { method: 'get', path: '/api/dashboard' },
        { method: 'get', path: '/api/accounts' },
        { method: 'get', path: '/api/transactions' },
        { method: 'get', path: '/api/receipts' },
        { method: 'get', path: '/api/sandbox/providers' },
        { method: 'get', path: '/api/kyc/status' },
        { method: 'get', path: '/api/privacy' },
        { method: 'get', path: '/api/export/data' },
      ];

      for (const probe of protectedProbes) {
        const res =
          probe.method === 'get'
            ? await request(app).get(probe.path)
            : await request(app)
                .post(probe.path)
                .send(probe.body || {});
        expect(res.status, `Expected 401 for ${probe.method.toUpperCase()} ${probe.path}`).toBe(
          401
        );
      }

      // Demo endpoints return 404 when production mode is active without DEMO_MODE=true
      const prevNodeEnv = process.env.NODE_ENV;
      const prevDemo = process.env.DEMO_MODE;
      try {
        process.env.NODE_ENV = 'production';
        process.env.DEMO_MODE = 'false';
        resetEnvConfigCache();

        const prodTamper = await request(app)
          .post('/api/demo/simulate-tamper')
          .set('Authorization', `Bearer ${userAToken}`)
          .send({});
        expect(prodTamper.status).toBe(404);
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
        if (prevDemo !== undefined) process.env.DEMO_MODE = prevDemo;
        else delete process.env.DEMO_MODE;
        resetEnvConfigCache();
      }
    });

    it('prevents cross-tenant blockchain leakage and IDOR across receipts, sandbox, import, and backups', async () => {
      // 1. Blockchain verify & verify-tx MUST reject User B querying User A's transaction ID
      const verifyPost = await request(app)
        .post('/api/blockchain/verify')
        .set('Authorization', `Bearer ${userBToken}`)
        .send({ transactionId: userATxId });
      expect(verifyPost.status).toBe(404);
      expect(verifyPost.body.canonicalPayload).toBeUndefined();

      const verifyGet = await request(app)
        .get(`/api/blockchain/verify-tx/${userATxId}`)
        .set('Authorization', `Bearer ${userBToken}`);
      expect(verifyGet.status).toBe(404);
      expect(verifyGet.body.canonicalPayload).toBeUndefined();

      // User A can verify their own transaction
      const ownVerify = await request(app)
        .get(`/api/blockchain/verify-tx/${userATxId}`)
        .set('Authorization', `Bearer ${userAToken}`);
      expect(ownVerify.status).toBe(200);
      expect(ownVerify.body.verified).toBe(true);

      // 2. Blockchain audit & blocks MUST NOT leak User A's records to User B
      const auditB = await request(app)
        .get('/api/blockchain/audit')
        .set('Authorization', `Bearer ${userBToken}`);
      expect(auditB.status).toBe(200);
      const auditStr = JSON.stringify(auditB.body);
      expect(auditStr).not.toContain(userATxId);
      expect(auditStr).not.toContain(userAId);

      const blocksB = await request(app)
        .get('/api/blockchain/blocks')
        .set('Authorization', `Bearer ${userBToken}`);
      expect(blocksB.status).toBe(200);
      expect(JSON.stringify(blocksB.body)).not.toContain(userATxId);

      // Block verification returns cryptographic metadata only & validates blockNumber
      const block0 = await request(app)
        .get('/api/blockchain/verify-block/0')
        .set('Authorization', `Bearer ${userBToken}`);
      expect(block0.status).toBe(200);
      expect(block0.body.isValid).toBe(true);
      expect(block0.body.details).toBeUndefined();

      const badBlock = await request(app)
        .get('/api/blockchain/verify-block/not-a-number')
        .set('Authorization', `Bearer ${userBToken}`);
      expect(badBlock.status).toBe(400);

      // 3. Receipt link IDOR: User B cannot debit User A's bank account via receipt link
      const receiptIdor = await request(app)
        .post(`/api/receipts/${userBReceiptId}/link`)
        .set('Authorization', `Bearer ${userBToken}`)
        .send({ createNewTransaction: true, accountId: userAAccountId });
      expect(receiptIdor.status).toBe(403);

      // 4. Sandbox import IDOR: User B cannot import sandbox transactions into User A's account
      const sandboxIdor = await request(app)
        .post('/api/sandbox/import')
        .set('Authorization', `Bearer ${userBToken}`)
        .send({
          accountId: userAAccountId,
          transactions: [
            {
              externalId: 'ext-1',
              date: '2026-08-20',
              rawDescription: 'Spoofed Sandbox Debit',
              cleanDescription: 'Spoofed Sandbox Debit',
              amount: 5000,
              type: 'EXPENSE',
              predictedCategory: 'Shopping',
              paymentMethod: 'Bank Transfer',
              merchant: 'Mall',
              aiConfidence: 90,
            },
          ],
        });
      expect(sandboxIdor.status).toBe(403);

      // 5. CSV import IDOR: User B cannot import CSV rows into User A's account
      const csvIdor = await request(app)
        .post('/api/import/csv-confirm')
        .set('Authorization', `Bearer ${userBToken}`)
        .send({
          accountId: userAAccountId,
          rows: [
            {
              parsedDate: '2026-08-20',
              rawDescription: 'CSV Attack',
              cleanDescription: 'CSV Attack',
              parsedAmount: 1000,
              type: 'EXPENSE',
              predictedCategory: 'Other',
              paymentMethod: 'Bank Transfer',
              merchant: 'Attack',
              aiConfidence: 80,
              isValid: true,
            },
          ],
        });
      expect(csvIdor.status).toBe(403);

      // 6. Backup validate IDOR: User B cannot validate User A's backup archive
      const exportA = await request(app)
        .post('/api/security/backup/export')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({});
      expect(exportA.status).toBe(200);

      const validateIdor = await request(app)
        .post('/api/security/backup/validate')
        .set('Authorization', `Bearer ${userBToken}`)
        .send({ backupContainer: exportA.body.backupContainer });
      expect(validateIdor.status).toBe(403);

      // Confirm User A's account balance is completely untouched (50000 - 2499.50 = 47500.50)
      const accAfter = await adapter.getAccountForUser(userAAccountId, userAId);
      expect(accAfter?.currentBalance).toBe(47500.5);
    });

    it('defends against SQL injection, mass assignment, prototype pollution, malformed input, XSS headers, and oversized payloads', async () => {
      // 1. SQL injection in search & sortBy
      const sqliRes = await request(app)
        .get('/api/transactions')
        .query({
          search: "' OR '1'='1; DROP TABLE transactions; --",
          sortBy: 'amount; DROP TABLE users; --',
        })
        .set('Authorization', `Bearer ${userBToken}`);
      expect(sqliRes.status).toBe(200);
      expect(sqliRes.body.transactions).toEqual([]);

      // Confirm User A's transaction survived intact
      const txCheck = await adapter.getTransactionForUser(userATxId, userAId);
      expect(txCheck).not.toBeNull();

      // 2. Mass assignment on PATCH /api/privacy and PATCH /api/profile/onboarding
      const privacyMass = await request(app)
        .patch('/api/privacy')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ aiPersonalizationConsent: false, role: 'ADMIN', userId: 'usr-hacked' });
      expect(privacyMass.status).toBe(400);

      const onboardingMass = await request(app)
        .patch('/api/profile/onboarding')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ preferredCurrency: 'USD', isAdmin: true });
      expect(onboardingMass.status).toBe(400);

      // 3. Prototype pollution JSON payload rejected before reaching handler
      const protoRes = await request(app)
        .post('/api/auth/login')
        .set('Content-Type', 'application/json')
        .send('{"__proto__":{"p04Polluted":true},"email":"a@b.com","password":"x"}');
      expect(protoRes.status).toBe(400);
      expect(protoRes.body.error?.code || protoRes.body.code).toBe(
        'PROTOTYPE_POLLUTION_KEY_REJECTED'
      );
      expect(({} as Record<string, unknown>).p04Polluted).toBeUndefined();

      // 4. NUL byte in query string rejected
      const nulRes = await request(app)
        .get('/api/transactions?search=test%00drop')
        .set('Authorization', `Bearer ${userAToken}`);
      expect(nulRes.status).toBe(400);

      // 5. Malformed month query rejected on reports & calendar
      const badReport = await request(app)
        .get('/api/reports/monthly?month=<script>alert(1)</script>')
        .set('Authorization', `Bearer ${userAToken}`);
      expect(badReport.status).toBe(400);

      const badCal = await request(app)
        .get('/api/calendar/events?month=2026-13-invalid')
        .set('Authorization', `Bearer ${userAToken}`);
      expect(badCal.status).toBe(400);

      // 6. Oversized payload (> 256kb) rejected on standard endpoint with HTTP 413
      const hugeBody = { email: 'a@b.com', password: 'x'.repeat(300 * 1024) };
      const tooLargeRes = await request(app).post('/api/auth/login').send(hugeBody);
      expect(tooLargeRes.status).toBe(413);
      expect(tooLargeRes.body.error?.code || tooLargeRes.body.code).toBe('PAYLOAD_TOO_LARGE');

      // 7. XSS payload stored as data is returned strictly as application/json with nosniff + CSP default-src 'none'
      const xssTx = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${userBToken}`)
        .send({
          amount: 42,
          type: 'EXPENSE',
          description: '<img src=x onerror=alert(1)>',
          merchant: '<script>evil()</script>',
          category: 'Other',
          date: '2026-08-19',
        });
      expect(xssTx.status).toBe(201);
      expect(xssTx.headers['content-type']).toContain('application/json');
      expect(xssTx.headers['x-content-type-options']).toBe('nosniff');
      expect(xssTx.headers['content-security-policy']).toContain("default-src 'none'");
    });

    it('prevents rate-limit bypass via spoofed X-Forwarded-For headers when TRUST_PROXY_HOPS=0', async () => {
      const prevHops = process.env.TRUST_PROXY_HOPS;
      try {
        process.env.TRUST_PROXY_HOPS = '0';
        resetEnvConfigCache();

        // Forgot-password IP rate limit is 6 per 5 minutes; send 8 requests with rotating spoofed X-Forwarded-For
        let hit429 = false;
        for (let i = 0; i < 8; i++) {
          const res = await request(app)
            .post('/api/auth/forgot-password')
            .set('X-Forwarded-For', `198.51.100.${i + 1}`)
            .send({ email: `spoof_target_${i}@cipherledger.test` });
          if (res.status === 429) {
            hit429 = true;
            break;
          }
        }
        expect(hit429).toBe(true);
      } finally {
        if (prevHops !== undefined) process.env.TRUST_PROXY_HOPS = prevHops;
        else delete process.env.TRUST_PROXY_HOPS;
        resetEnvConfigCache();
      }
    });

    it('serves an accurate OpenAPI 3.1 specification synchronized with actual Phase 04 endpoints', async () => {
      const res = await request(app).get('/api/docs/openapi.json');
      expect(res.status).toBe(200);
      expect(res.body.openapi).toBe('3.1.0');
      expect(res.body.info.version).toMatch(/^3\.0\.0(-phase\d{2})?$/);
      expect(res.body.components.securitySchemes.CookieAuth).toBeDefined();
      expect(res.body.components.securitySchemes.CsrfTokenHeader).toBeDefined();
      expect(res.body.components.securitySchemes.BearerAuth).toBeDefined();

      const requiredPaths = [
        '/api/live',
        '/api/health',
        '/api/ready',
        '/api/auth/csrf',
        '/api/auth/session',
        '/api/auth/register',
        '/api/auth/login',
        '/api/auth/mfa/challenge',
        '/api/auth/logout',
        '/api/auth/forgot-password',
        '/api/auth/reset-password',
        '/api/auth/verify-email',
        '/api/auth/resend-verification',
        '/api/auth/password/change',
        '/api/security/mfa/setup',
        '/api/security/mfa/verify',
        '/api/security/mfa/disable',
        '/api/security/mfa/recovery-codes/regenerate',
        '/api/security/sessions',
        '/api/security/sessions/{id}',
        '/api/security/sessions/revoke-all',
        '/api/security/backup/validate',
        '/api/blockchain/verify',
        '/api/blockchain/verify-tx/{id}',
        '/api/blockchain/verify-block/{blockNumber}',
        '/api/privacy',
        '/api/account/delete',
        '/api/transactions/categorize-preview',
      ];
      for (const p of requiredPaths) {
        expect(res.body.paths[p], `Missing OpenAPI path: ${p}`).toBeDefined();
      }
      // Demo tampering endpoints must NOT be advertised in the production API spec
      expect(res.body.paths['/api/demo/simulate-tamper']).toBeUndefined();
    });
  }
);
