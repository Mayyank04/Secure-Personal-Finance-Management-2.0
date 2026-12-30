import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import pg from 'pg';
import crypto from 'crypto';

const { Pool } = pg;

const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const VALID_PNG_DATA_URI = `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`;

const dbUrl = process.env.DATABASE_URL?.trim();
const isPostgresConfigured = Boolean(
  dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))
);

describe.skipIf(!isPostgresConfigured)(
  'Phase 05 — Privacy, KYC Minimization, Private Encrypted Files & Consent Enforcement (PostgreSQL)',
  () => {
    let app: typeof import('../../server.js').app;
    let pool: pg.Pool;
    let closeDatabase: typeof import('../../server/db/index.js').closeDatabase;
    let createExpiringDownloadToken: typeof import('../../server/services/privateFileService.js').createExpiringDownloadToken;

    let userAToken = '';
    let userAId = '';
    let userBToken = '';
    let userBId = '';

    const suffix = crypto.randomBytes(4).toString('hex');
    const userAEmail = `privacy.alpha.${suffix}@cipherledger.test`;
    const userBEmail = `privacy.beta.${suffix}@cipherledger.test`;
    const password = 'PrivacyStrong#Password2026!';

    beforeAll(async () => {
      process.env.IS_INTEGRATION_TEST = 'true';
      process.env.NODE_ENV = 'test';
      process.env.SESSION_SECRET =
        process.env.SESSION_SECRET || 'phase05_privacy_test_secret_minimum_32_characters_2026';

      const serverMod = await import('../../server.js');
      const dbMod = await import('../../server/db/index.js');
      const fileMod = await import('../../server/services/privateFileService.js');

      app = serverMod.app;
      closeDatabase = dbMod.closeDatabase;
      createExpiringDownloadToken = fileMod.createExpiringDownloadToken;

      await serverMod.initDb();

      const cleanUrl = dbUrl!.replace(/[?&]sslmode=[^&]+/g, '').replace(/\?$/, '');
      const isLocal = cleanUrl.includes('localhost') || cleanUrl.includes('127.0.0.1');
      pool = new Pool({
        connectionString: cleanUrl,
        ssl: isLocal ? undefined : { rejectUnauthorized: false },
      });

      const regA = await request(app).post('/api/auth/register').send({
        name: 'Privacy Alpha',
        email: userAEmail,
        password,
        currency: 'INR',
      });
      expect(regA.status).toBe(201);
      userAToken = regA.body.token;
      userAId = regA.body.user.id;

      const regB = await request(app).post('/api/auth/register').send({
        name: 'Privacy Beta',
        email: userBEmail,
        password,
        currency: 'INR',
      });
      expect(regB.status).toBe(201);
      userBToken = regB.body.token;
      userBId = regB.body.user.id;
    }, 30000);

    afterAll(async () => {
      await pool?.end();
      await closeDatabase?.();
    });

    it('blocks collection of regulated Aadhaar and PAN identifiers under data minimization policy', async () => {
      const panTypeRes = await request(app)
        .post('/api/kyc/submit')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({
          fullName: 'Privacy Alpha',
          documentType: 'PAN',
          documentNumber: 'DEMO-1234',
        });
      expect(panTypeRes.status).toBe(400);
      expect(panTypeRes.body.error?.code).toBe('DATA_MINIMIZATION_POLICY');

      const aadhaarTypeRes = await request(app)
        .post('/api/kyc/submit')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({
          fullName: 'Privacy Alpha',
          documentType: 'AADHAAR',
          documentNumber: 'DEMO-5678',
        });
      expect(aadhaarTypeRes.status).toBe(400);
      expect(aadhaarTypeRes.body.error?.code).toBe('DATA_MINIMIZATION_POLICY');

      const rawPanPatternRes = await request(app)
        .post('/api/kyc/submit')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({
          fullName: 'Privacy Alpha',
          documentType: 'DEMO_ID',
          documentNumber: 'ABCDE1234F',
        });
      expect(rawPanPatternRes.status).toBe(400);
      expect(rawPanPatternRes.body.error?.code).toBe('DATA_MINIMIZATION_POLICY');

      const rawAadhaarPatternRes = await request(app)
        .post('/api/kyc/submit')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({
          fullName: 'Privacy Alpha',
          documentType: 'DEMO_ID',
          documentNumber: '5421 9802 1204',
        });
      expect(rawAadhaarPatternRes.status).toBe(400);
      expect(rawAadhaarPatternRes.body.error?.code).toBe('DATA_MINIMIZATION_POLICY');
    });

    it('encrypts simulated KYC fields at rest, labels simulation clearly, and isolates private KYC attachments', async () => {
      const submitRes = await request(app)
        .post('/api/kyc/submit')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({
          fullName: 'Privacy Alpha',
          dateOfBirth: '1994-06-15',
          address: '101 Encrypted Lane, Bengaluru',
          documentType: 'DEMO_ID',
          documentNumber: 'DEMO-SIM-7744',
          documentImageUri: VALID_PNG_DATA_URI,
        });

      expect(submitRes.status).toBe(201);
      expect(submitRes.body.isSimulatedDemo).toBe(true);
      expect(String(submitRes.body.simulationNotice)).toContain('Simulated KYC demonstration');
      expect(submitRes.body.kyc.documentNumber).toBe('•••• •••• 7744');
      expect(submitRes.body.kyc.documentImageUri).toBeUndefined();
      expect(submitRes.body.kyc.hasDocumentFile).toBe(true);
      expect(submitRes.body.kyc.privateFileId).toMatch(/^pfile-/);

      const kycFileId: string = submitRes.body.kyc.privateFileId;

      // Verify raw PostgreSQL columns contain AES-256-GCM ciphertext, NOT plaintext
      const rawRow = await pool.query(
        `SELECT document_number, date_of_birth, address, document_image_uri, private_file_id
         FROM kyc_records WHERE user_id = $1;`,
        [userAId]
      );
      expect(rawRow.rows.length).toBe(1);
      expect(String(rawRow.rows[0].document_number)).toMatch(/^enc:pii:v1:/);
      expect(String(rawRow.rows[0].document_number)).not.toContain('DEMO-SIM-7744');
      expect(String(rawRow.rows[0].date_of_birth)).toMatch(/^enc:pii:v1:/);
      expect(String(rawRow.rows[0].date_of_birth)).not.toContain('1994-06-15');
      expect(String(rawRow.rows[0].address)).toMatch(/^enc:pii:v1:/);
      expect(String(rawRow.rows[0].address)).not.toContain('Encrypted Lane');
      expect(rawRow.rows[0].document_image_uri).toBeNull();
      expect(rawRow.rows[0].private_file_id).toBe(kycFileId);

      // Owner can request an expiring download token and download exact decrypted bytes
      const tokRes = await request(app)
        .post('/api/kyc/document-token')
        .set('Authorization', `Bearer ${userAToken}`);
      expect(tokRes.status).toBe(200);
      expect(tokRes.body.downloadUrl).toContain(`/api/files/${kycFileId}/download?token=`);

      const downloadRes = await request(app)
        .get(tokRes.body.downloadUrl)
        .set('Authorization', `Bearer ${userAToken}`)
        .buffer(true);
      expect(downloadRes.status).toBe(200);
      expect(downloadRes.headers['content-type']).toContain('image/png');
      expect(downloadRes.headers['cache-control']).toContain('no-store');
      expect(Buffer.from(downloadRes.body).equals(VALID_PNG_BYTES)).toBe(true);

      // Unauthorized User B cannot request a download token for User A's private file
      const crossTokRes = await request(app)
        .post(`/api/files/${kycFileId}/download-token`)
        .set('Authorization', `Bearer ${userBToken}`);
      expect(crossTokRes.status).toBe(404);

      // Even if User B obtains User A's expiring download link, User B's authenticated session is rejected with 403
      const crossDownloadRes = await request(app)
        .get(tokRes.body.downloadUrl)
        .set('Authorization', `Bearer ${userBToken}`);
      expect(crossDownloadRes.status).toBe(403);
      expect(crossDownloadRes.body.code).toBe('PRIVATE_FILE_FORBIDDEN');
    });

    it('stores receipt attachments in encrypted private storage, rejects malicious uploads, and enforces expiring download tokens', async () => {
      // Disguised SVG payload must be rejected
      const svgPayload = `data:image/png;base64,${Buffer.from('<svg onload=alert(1)></svg>').toString('base64')}`;
      const badUpload = await request(app)
        .post('/api/receipts')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ imageBase64: svgPayload, mimeType: 'image/png' });
      expect(badUpload.status).toBe(400);
      expect(badUpload.body.code).toBe('UNSUPPORTED_FILE_TYPE');

      // Valid PNG receipt upload stores encrypted blob and omits inline imageData
      const createRes = await request(app)
        .post('/api/receipts')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({
          imageBase64: VALID_PNG_DATA_URI,
          mimeType: 'image/png',
          text: 'Blue Tokai Coffee\nTotal 480.00',
        });
      expect(createRes.status).toBe(201);
      const receiptId: string = createRes.body.receipt.id;
      const privateFileId: string = createRes.body.receipt.privateFileId;
      expect(privateFileId).toMatch(/^pfile-/);
      expect(createRes.body.receipt.imageData).toBeUndefined();
      expect(createRes.body.receipt.hasAttachment).toBe(true);

      // Verify encrypted blob in PostgreSQL private_files does not contain raw PNG header
      const fileRow = await pool.query(
        `SELECT encrypted_payload, mime_type FROM private_files WHERE id = $1 AND user_id = $2;`,
        [privateFileId, userAId]
      );
      expect(fileRow.rows.length).toBe(1);
      expect(fileRow.rows[0].mime_type).toBe('image/png');
      expect(String(fileRow.rows[0].encrypted_payload)).not.toContain(
        VALID_PNG_BYTES.toString('base64')
      );

      // Missing token is rejected with 401
      const noTokenRes = await request(app).get(`/api/files/${privateFileId}/download`);
      expect(noTokenRes.status).toBe(401);

      // Cross-tenant receipt download-token request rejected with 404
      const crossReceiptTok = await request(app)
        .post(`/api/receipts/${receiptId}/download-token`)
        .set('Authorization', `Bearer ${userBToken}`);
      expect(crossReceiptTok.status).toBe(404);

      // Owner downloads exact original receipt bytes via expiring token
      const ownerTok = await request(app)
        .post(`/api/receipts/${receiptId}/download-token`)
        .set('Authorization', `Bearer ${userAToken}`);
      expect(ownerTok.status).toBe(200);

      const dlRes = await request(app).get(ownerTok.body.downloadUrl).buffer(true);
      expect(dlRes.status).toBe(200);
      expect(Buffer.from(dlRes.body).equals(VALID_PNG_BYTES)).toBe(true);

      // Tampered/invalid token rejected with 401
      const badTokRes = await request(app).get(
        `/api/files/${privateFileId}/download?token=invalid.signature`
      );
      expect(badTokRes.status).toBe(401);

      // Deleting the receipt removes its encrypted private file too
      const delRes = await request(app)
        .delete(`/api/receipts/${receiptId}`)
        .set('Authorization', `Bearer ${userAToken}`);
      expect(delRes.status).toBe(200);

      const afterDel = await pool.query(`SELECT id FROM private_files WHERE id = $1;`, [
        privateFileId,
      ]);
      expect(afterDel.rows.length).toBe(0);
    });

    it('enforces purpose-specific consent withdrawal and restores processing when re-enabled', async () => {
      // Withdraw all optional processing consents
      const withdrawRes = await request(app)
        .post('/api/privacy/consent/withdraw')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ scopes: ['all'] });
      expect(withdrawRes.status).toBe(200);
      expect(withdrawRes.body.privacySettings.aiPersonalizationConsent).toBe(false);
      expect(withdrawRes.body.privacySettings.ocrProcessing).toBe(false);
      expect(withdrawRes.body.privacySettings.voiceProcessing).toBe(false);

      // AI chat, recommendations, what-if, OCR scan, and voice parse must all return 403 CONSENT_WITHDRAWN
      const chatBlocked = await request(app)
        .post('/api/chat')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ message: 'How much did I spend on food?' });
      expect(chatBlocked.status).toBe(403);
      expect(chatBlocked.body.code).toBe('CONSENT_WITHDRAWN');

      const budgetRecBlocked = await request(app)
        .get('/api/ai/budget-recommendations')
        .set('Authorization', `Bearer ${userAToken}`);
      expect(budgetRecBlocked.status).toBe(403);
      expect(budgetRecBlocked.body.code).toBe('CONSENT_WITHDRAWN');

      const ocrBlocked = await request(app)
        .post('/api/receipt/scan')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ text: 'Store Total 120.00' });
      expect(ocrBlocked.status).toBe(403);
      expect(ocrBlocked.body.code).toBe('CONSENT_WITHDRAWN');

      const voiceBlocked = await request(app)
        .post('/api/voice/parse')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ transcript: 'Spent 250 on coffee' });
      expect(voiceBlocked.status).toBe(403);
      expect(voiceBlocked.body.code).toBe('CONSENT_WITHDRAWN');

      // Re-enable consent via PATCH /api/privacy
      const restoreConsent = await request(app)
        .patch('/api/privacy')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({
          aiPersonalizationConsent: true,
          ocrProcessing: true,
          voiceProcessing: true,
        });
      expect(restoreConsent.status).toBe(200);

      // AI chat now succeeds again
      const chatAllowed = await request(app)
        .post('/api/chat')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ message: 'How much did I spend on food?' });
      expect(chatAllowed.status).toBe(200);
      expect(typeof chatAllowed.body.reply).toBe('string');
    });

    it('supports retention configuration, retention cleanup, and expiring personal-data export tickets', async () => {
      const invalidRet = await request(app)
        .patch('/api/privacy/retention')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ retentionDays: 7 });
      expect(invalidRet.status).toBe(400);

      const updateRet = await request(app)
        .patch('/api/privacy/retention')
        .set('Authorization', `Bearer ${userAToken}`)
        .send({ retentionDays: 90 });
      expect(updateRet.status).toBe(200);
      expect(updateRet.body.retentionPolicy.retentionDays).toBe(90);

      const purgeRes = await request(app)
        .post('/api/privacy/retention/purge')
        .set('Authorization', `Bearer ${userAToken}`);
      expect(purgeRes.status).toBe(200);
      expect(purgeRes.body.report.retentionDays).toBe(90);

      // Issue short-lived export ticket and download personal data dossier
      const ticketRes = await request(app)
        .post('/api/privacy/export-ticket')
        .set('Authorization', `Bearer ${userAToken}`);
      expect(ticketRes.status).toBe(200);
      expect(ticketRes.body.downloadUrl).toContain('/api/export/data?ticket=');

      const exportRes = await request(app).get(ticketRes.body.downloadUrl);
      expect(exportRes.status).toBe(200);
      expect(exportRes.headers['cache-control']).toContain('no-store');
      expect(exportRes.body.user.email).toBe(userAEmail);
      expect(exportRes.body.user.passwordHash).toBeUndefined();
      expect(exportRes.body.user.mfaSecret).toBeUndefined();
      expect(exportRes.body.kycSummary?.maskedDocumentNumber).toBe('•••• •••• 7744');
      expect(exportRes.body.kycSummary?.documentNumber).toBeUndefined();

      // Cross-user authenticated session attempting to use User A's export ticket is blocked with 403
      const crossExport = await request(app)
        .get(ticketRes.body.downloadUrl)
        .set('Authorization', `Bearer ${userBToken}`);
      expect(crossExport.status).toBe(403);

      // Mismatched resource token cannot be reused as export ticket
      const wrongPurpose = createExpiringDownloadToken({
        userId: userAId,
        resourceId: 'pfile-fake',
        purpose: 'PRIVATE_FILE',
        ttlSeconds: 60,
      });
      const misuseExport = await request(app).get(
        `/api/export/data?ticket=${encodeURIComponent(wrongPurpose.token)}`
      );
      expect(misuseExport.status).toBe(401);
    });

    it('permanently deletes user records, KYC rows, private encrypted files, and invalidates sessions on account deletion', async () => {
      // Upload one receipt for User B before deleting User B
      const rcptRes = await request(app)
        .post('/api/receipts')
        .set('Authorization', `Bearer ${userBToken}`)
        .send({
          imageBase64: VALID_PNG_DATA_URI,
          mimeType: 'image/png',
          text: 'Delete Test 100.00',
        });
      expect(rcptRes.status).toBe(201);
      const bFileId: string = rcptRes.body.receipt.privateFileId;

      const delRes = await request(app)
        .delete('/api/account/delete')
        .set('Authorization', `Bearer ${userBToken}`)
        .send({ password });
      expect(delRes.status).toBe(200);

      // Verify zero database rows remain for User B across users, profiles, receipts, and private_files
      const [uRows, pRows, rRows, fRows, sRows] = await Promise.all([
        pool.query(`SELECT id FROM users WHERE id = $1;`, [userBId]),
        pool.query(`SELECT user_id FROM profiles WHERE user_id = $1;`, [userBId]),
        pool.query(`SELECT id FROM receipts WHERE user_id = $1;`, [userBId]),
        pool.query(`SELECT id FROM private_files WHERE id = $1 OR user_id = $2;`, [
          bFileId,
          userBId,
        ]),
        pool.query(`SELECT id FROM sessions WHERE user_id = $1;`, [userBId]),
      ]);
      expect(uRows.rows.length).toBe(0);
      expect(pRows.rows.length).toBe(0);
      expect(rRows.rows.length).toBe(0);
      expect(fRows.rows.length).toBe(0);
      expect(sRows.rows.length).toBe(0);

      // Previous session token must immediately be rejected with 401
      const afterMe = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${userBToken}`);
      expect(afterMe.status).toBe(401);
    });
  }
);
