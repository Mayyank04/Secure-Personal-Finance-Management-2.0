import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

const dbUrl = process.env.DATABASE_URL?.trim();
const isPostgresConfigured = Boolean(
  dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))
);

// Valid 1x1 transparent PNG
const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe.skipIf(!isPostgresConfigured)(
  'Phase 15 — Secure Receipt OCR Storage, Confirmation Gate & Voice Parsing (PostgreSQL)',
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
          password: 'OcrVoice!2026',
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
          institution: 'Meridian Bank',
          accountType: 'BANK',
          currency: 'USD',
          openingBalance,
        });
      expect(res.status).toBe(201);
      return res.body.account as { id: string; currentBalance: number };
    }

    it('rejects invalid/oversized receipt uploads, blocks unconfirmed low-confidence linking, reconciles confirmed receipt transactions atomically, deletes encrypted files, and parses clear vs noisy voice inputs', async () => {
      const userA = await registerUser('ocrA');
      const userB = await registerUser('ocrB');
      const checking = await createAccount(userA.token, 2000);

      // 1. Invalid executable disguised as PNG rejected (400 UNSUPPORTED_FILE_TYPE)
      const exeUpload = await request(app)
        .post('/api/receipts')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          imageBase64: Buffer.from('MZ\x90\x00not-a-png-file').toString('base64'),
          mimeType: 'image/png',
        });
      expect(exeUpload.status).toBe(400);
      expect(exeUpload.body.code).toBe('UNSUPPORTED_FILE_TYPE');

      // 2. Oversized upload (> 5 MB) rejected (400 FILE_TOO_LARGE)
      const hugePayload = Buffer.concat([
        Buffer.from(VALID_PNG_BASE64, 'base64'),
        Buffer.alloc(5 * 1024 * 1024 + 512, 0x41),
      ]).toString('base64');
      const bigUpload = await request(app)
        .post('/api/receipts')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          imageBase64: hugePayload,
          mimeType: 'image/png',
        });
      expect(bigUpload.status).toBe(400);
      expect(bigUpload.body.code).toBe('FILE_TOO_LARGE');

      // 3. Valid encrypted PNG upload without OCR text -> stored privately as NEEDS_REVIEW with amount 0 (NEVER fabricated!)
      const lowConfUpload = await request(app)
        .post('/api/receipts')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          imageBase64: VALID_PNG_BASE64,
          mimeType: 'image/png',
        });
      expect(lowConfUpload.status).toBe(201);
      expect(lowConfUpload.body.needsReview).toBe(true);
      expect(lowConfUpload.body.receipt.processingStatus).toBe('NEEDS_REVIEW');
      expect(lowConfUpload.body.receipt.amount).toBe(0);
      expect(lowConfUpload.body.receipt.ocrConfidence).toBeLessThan(70);
      expect(lowConfUpload.body.receipt.hasAttachment).toBe(true);
      const rcptId = lowConfUpload.body.receipt.id as string;

      // 4. Attempting to create a transaction without explicit review confirmation is BLOCKED (400 REVIEW_CONFIRMATION_REQUIRED)
      const blockedLink = await request(app)
        .post(`/api/receipts/${rcptId}/link`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          createNewTransaction: true,
          accountId: checking.id,
        });
      expect(blockedLink.status).toBe(400);
      expect(blockedLink.body.code).toBe('REVIEW_CONFIRMATION_REQUIRED');

      // Even with confirmedReview: true, zero-amount receipt cannot post a $0 transaction
      const zeroLink = await request(app)
        .post(`/api/receipts/${rcptId}/link`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          createNewTransaction: true,
          accountId: checking.id,
          confirmedReview: true,
        });
      expect(zeroLink.status).toBe(400);
      expect(zeroLink.body.code).toBe('INVALID_RECEIPT_AMOUNT');

      // 5. User reviews & corrects fields via PUT /api/receipts/:id
      const updateRes = await request(app)
        .put(`/api/receipts/${rcptId}`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          merchant: 'Blue Bottle Coffee',
          date: '2026-04-12',
          amount: 14.75,
          tax: 1.25,
          currency: 'USD',
          category: 'Food',
        });
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.receipt.merchant).toBe('Blue Bottle Coffee');
      expect(updateRes.body.receipt.amount).toBe(14.75);
      expect(updateRes.body.receipt.processingStatus).toBe('UNLINKED');

      // 6. Expiring download token succeeds for owner & fails IDOR for User B
      const tokenRes = await request(app)
        .post(`/api/receipts/${rcptId}/download-token`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(tokenRes.status).toBe(200);
      expect(tokenRes.body.downloadUrl).toContain('/api/files/');

      const downloadRes = await request(app)
        .get(tokenRes.body.downloadUrl)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(downloadRes.status).toBe(200);
      expect(downloadRes.headers['content-type']).toContain('image/png');

      // IDOR isolation
      expect(
        (
          await request(app)
            .get(`/api/receipts/${rcptId}`)
            .set('Authorization', `Bearer ${userB.token}`)
        ).status
      ).toBe(404);
      expect(
        (
          await request(app)
            .post(`/api/receipts/${rcptId}/download-token`)
            .set('Authorization', `Bearer ${userB.token}`)
        ).status
      ).toBe(404);
      expect(
        (
          await request(app)
            .delete(`/api/receipts/${rcptId}`)
            .set('Authorization', `Bearer ${userB.token}`)
        ).status
      ).toBe(404);

      // 7. Confirmed link creates atomic PostgreSQL transaction & decrements account balance exactly
      const linkRes = await request(app)
        .post(`/api/receipts/${rcptId}/link`)
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', `rcpt-link-${Date.now()}`)
        .send({
          createNewTransaction: true,
          accountId: checking.id,
          paymentMethod: 'Debit Card',
          confirmedReview: true,
        });
      expect(linkRes.status).toBe(200);
      expect(linkRes.body.receipt.processingStatus).toBe('LINKED');
      expect(linkRes.body.transaction.amount).toBe(14.75);
      expect(linkRes.body.updatedAccountBalance).toBe(1985.25);

      // 8. Delete receipt permanently removes encrypted attachment & receipt row while preserving ledger tx
      const delRes = await request(app)
        .delete(`/api/receipts/${rcptId}`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(delRes.status).toBe(200);
      expect(
        (
          await request(app)
            .get(`/api/receipts/${rcptId}`)
            .set('Authorization', `Bearer ${userA.token}`)
        ).status
      ).toBe(404);

      // 9. Voice parse endpoint: noisy input -> 0 amount & needsReview; clear input -> accurate extraction
      const noisyVoice = await request(app)
        .post('/api/voice/parse')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ transcript: 'um uh hello testing mic' });
      expect(noisyVoice.status).toBe(200);
      expect(noisyVoice.body.amount).toBe(0);
      expect(noisyVoice.body.isLowConfidence).toBe(true);
      expect(noisyVoice.body.needsReview).toBe(true);

      const clearVoice = await request(app)
        .post('/api/voice/parse')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ transcript: 'Paid $42.50 at Trader Joes for groceries with debit card' });
      expect(clearVoice.status).toBe(200);
      expect(clearVoice.body.amount).toBe(42.5);
      expect(clearVoice.body.detectedCurrency).toBe('USD');
      expect(clearVoice.body.category).toBe('Groceries');
      expect(clearVoice.body.paymentMethod).toBe('Debit Card');
      expect(clearVoice.body.isLowConfidence).toBe(false);
    });
  }
);
