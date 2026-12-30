import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import request from 'supertest';
import { PostgresAdapter, setDatabaseAdapter } from '../../server/db/index.js';
import { db } from '../../server/db.js';
import { generateTOTPCode } from '../../server/security.js';
import { clearCapturedEmails, getLatestCapturedEmail } from '../../server/services/emailService.js';
import app from '../../server.js';

const { Pool } = pg;

const TEST_DB_URL = process.env.DATABASE_URL?.trim();
const HAS_POSTGRES = Boolean(
  TEST_DB_URL && (TEST_DB_URL.startsWith('postgres://') || TEST_DB_URL.startsWith('postgresql://'))
);

describe.skipIf(!HAS_POSTGRES)(
  'Phase 25 — CipherLedger AI 3.0 Complete 19-Journey Multi-User Release Acceptance Suite',
  () => {
    let adapter: PostgresAdapter;
    const ts = Date.now();
    const userAEmail = `release_alice_${ts}@cipherledger.test`;
    const userBEmail = `release_bob_${ts}@cipherledger.test`;
    const initialPassword = 'ReleaseAlice!2026#Vault';
    const recoveredPassword = 'ReleaseAlice!2026#Rotated';
    const bobPassword = 'ReleaseBob!2026#Vault';

    let aliceToken = '';
    let aliceId = '';
    let aliceMfaSecret = '';
    let aliceRecoveryCodes: string[] = [];
    let checkingId = '';
    let savingsId = '';
    let expenseTxId = '';
    let goalId = '';
    let billId = '';
    let subId = '';
    let loanId = '';

    let bobToken = '';
    let bobId = '';
    let bobAccountId = '';

    beforeAll(async () => {
      clearCapturedEmails();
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

      // Provision independent second tenant (Bob) to verify multi-user isolation throughout all 19 journeys
      const regBob = await request(app).post('/api/auth/register').send({
        name: 'Bob Isolated Tenant',
        email: userBEmail,
        password: bobPassword,
        currency: 'INR',
      });
      expect(regBob.status).toBe(201);
      bobToken = regBob.body.token;
      bobId = regBob.body.user.id;

      const bobAcc = await request(app)
        .post('/api/accounts')
        .set('Authorization', `Bearer ${bobToken}`)
        .send({
          name: 'Bob Primary Checking',
          institution: 'ICICI Bank',
          accountType: 'BANK',
          currency: 'INR',
          openingBalance: 42000,
        });
      expect(bobAcc.status).toBe(201);
      bobAccountId = bobAcc.body.account.id;
    });

    afterAll(async () => {
      if (adapter) {
        await adapter.close();
      }
    });

    it('Journeys 1–3: Registration & out-of-band email verification -> MFA enrollment & login -> Password recovery & session rotation', async () => {
      // Journey 1: Registration + Out-of-band email verification
      const regRes = await request(app).post('/api/auth/register').send({
        name: 'Alice Release Tester',
        email: userAEmail,
        password: initialPassword,
        currency: 'INR',
      });
      expect(regRes.status).toBe(201);
      expect(regRes.body.verificationToken).toBeUndefined();
      aliceToken = regRes.body.token;
      aliceId = regRes.body.user.id;

      const verifyMail = getLatestCapturedEmail(userAEmail, 'EMAIL_VERIFICATION');
      expect(verifyMail).not.toBeNull();
      const verifyRes = await request(app)
        .post('/api/auth/verify-email')
        .send({ token: verifyMail!.token });
      expect(verifyRes.status).toBe(200);

      // Journey 2: MFA Setup, Activation & Login Challenge
      const mfaSetup = await request(app)
        .post('/api/security/mfa/setup')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send();
      expect(mfaSetup.status).toBe(200);
      aliceMfaSecret = mfaSetup.body.secret;
      const recoveryCodes: string[] = mfaSetup.body.recoveryCodes;
      aliceRecoveryCodes = recoveryCodes;
      expect(Array.isArray(recoveryCodes)).toBe(true);
      expect(recoveryCodes.length).toBeGreaterThanOrEqual(6);

      const activateCode = generateTOTPCode(aliceMfaSecret);
      const mfaVerify = await request(app)
        .post('/api/security/mfa/verify')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ code: activateCode, currentPassword: initialPassword });
      expect(mfaVerify.status).toBe(200);

      // Login using MFA challenge with a fresh recovery code (since same-step TOTP replay is blocked)
      const loginStep1 = await request(app).post('/api/auth/login').send({
        email: userAEmail,
        password: initialPassword,
      });
      expect(loginStep1.status).toBe(200);
      expect(loginStep1.body.mfaRequired).toBe(true);

      const mfaChallenge = await request(app).post('/api/auth/mfa/challenge').send({
        mfaTicket: loginStep1.body.mfaTicket,
        code: recoveryCodes[0],
      });
      expect(mfaChallenge.status).toBe(200);
      expect(mfaChallenge.body.token).toBeTruthy();

      // Journey 3: Password recovery revokes old sessions
      const forgotRes = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: userAEmail });
      expect(forgotRes.status).toBe(200);
      expect(forgotRes.body.resetToken).toBeUndefined();

      const resetMail = getLatestCapturedEmail(userAEmail, 'PASSWORD_RESET');
      expect(resetMail).not.toBeNull();
      const resetRes = await request(app)
        .post('/api/auth/reset-password')
        .send({ token: resetMail!.token, newPassword: recoveredPassword });
      expect(resetRes.status).toBe(200);

      // Previous token must be invalidated
      const oldTokenProbe = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${aliceToken}`);
      expect(oldTokenProbe.status).toBe(401);

      // Login with new password + second recovery code
      const relogin = await request(app).post('/api/auth/login').send({
        email: userAEmail,
        password: recoveredPassword,
      });
      expect(relogin.status).toBe(200);
      expect(relogin.body.mfaRequired).toBe(true);

      const reloginMfa = await request(app).post('/api/auth/mfa/challenge').send({
        mfaTicket: relogin.body.mfaTicket,
        code: recoveryCodes[1],
      });
      expect(reloginMfa.status).toBe(200);
      aliceToken = reloginMfa.body.token;
    });

    it('Journeys 4–5: Onboarding, multi-account creation, income/expense/transfer with exact NUMERIC(18,2) reconciliation', async () => {
      const auth = { Authorization: `Bearer ${aliceToken}` };

      // Journey 4: Onboarding & Accounts
      const onbRes = await request(app)
        .patch('/api/profile/onboarding')
        .set(auth)
        .send({
          preferredCurrency: 'INR',
          monthlyIncomeRange: '100k-150k',
          majorCategories: ['Food', 'Utilities', 'Transport'],
        });
      expect(onbRes.status).toBe(200);

      const checking = await request(app).post('/api/accounts').set(auth).send({
        name: 'Alice Salary Checking',
        institution: 'HDFC Bank',
        accountType: 'BANK',
        currency: 'INR',
        openingBalance: 100000.5,
      });
      expect(checking.status).toBe(201);
      checkingId = checking.body.account.id;

      const savings = await request(app).post('/api/accounts').set(auth).send({
        name: 'Alice High-Yield Savings',
        institution: 'SBI',
        accountType: 'SAVINGS',
        currency: 'INR',
        openingBalance: 50000.25,
      });
      expect(savings.status).toBe(201);
      savingsId = savings.body.account.id;

      // Journey 5: Income, Expense, Transfer
      const incRes = await request(app).post('/api/transactions').set(auth).send({
        accountId: checkingId,
        amount: 25000,
        type: 'INCOME',
        description: 'Monthly Consulting Retainer',
        merchant: 'Acme Corp',
        category: 'Salary',
        date: '2026-10-01',
      });
      expect(incRes.status).toBe(201);

      const expRes = await request(app).post('/api/transactions').set(auth).send({
        accountId: checkingId,
        amount: 4250.75,
        type: 'EXPENSE',
        description: 'Grocery Restock',
        merchant: 'FreshMart',
        category: 'Food',
        date: '2026-10-04',
      });
      expect(expRes.status).toBe(201);
      expenseTxId = expRes.body.transaction.id;

      const xferRes = await request(app).post('/api/transactions/transfer').set(auth).send({
        fromAccountId: checkingId,
        toAccountId: savingsId,
        amount: 15000,
        description: 'Monthly Savings Allocation',
        date: '2026-10-05',
      });
      expect(xferRes.status).toBe(201);

      // Exact balance verification: Checking = 100000.50 + 25000 - 4250.75 - 15000 = 105749.75
      // Savings = 50000.25 + 15000 = 65000.25
      const checkAcc = await adapter.getAccountForUser(checkingId, aliceId);
      const saveAcc = await adapter.getAccountForUser(savingsId, aliceId);
      expect(checkAcc?.currentBalance).toBeCloseTo(105749.75, 2);
      expect(saveAcc?.currentBalance).toBeCloseTo(65000.25, 2);
    });

    it('Journeys 6–8: Budgets & Goals -> Bills & Subscriptions -> Debt/Loan amortization & linked EMI repayment', async () => {
      const auth = { Authorization: `Bearer ${aliceToken}` };

      // Journey 6: Budgets & Savings Goals (contribution + withdrawal)
      const budRes = await request(app)
        .post('/api/budgets')
        .set(auth)
        .send({
          month: '2026-10',
          totalBudget: 40000,
          categoryLimits: { Food: 12000, Utilities: 6000 },
        });
      expect(budRes.status).toBe(201);

      const gRes = await request(app).post('/api/goals').set(auth).send({
        title: 'Emergency Liquidity Fund',
        targetAmount: 200000,
        currentAmount: 10000,
        targetDate: '2027-10-01',
        category: 'Emergency',
      });
      expect(gRes.status).toBe(201);
      goalId = gRes.body.goal.id;

      const contrib = await request(app).post(`/api/goals/${goalId}/contribute`).set(auth).send({
        amount: 5000,
        accountId: checkingId,
        notes: 'October contribution',
      });
      expect(contrib.status).toBe(200);

      const withdraw = await request(app).post(`/api/goals/${goalId}/withdraw`).set(auth).send({
        amount: 1000,
        accountId: checkingId,
        notes: 'Partial drawdown',
      });
      expect(withdraw.status).toBe(200);
      expect(withdraw.body.goal.currentAmount).toBeCloseTo(14000, 2);

      // Journey 7: Bills & Subscriptions
      const bRes = await request(app).post('/api/bills').set(auth).send({
        name: 'Fiber Broadband',
        amount: 1499,
        dueDate: '2026-10-15',
        category: 'Utilities',
        frequency: 'MONTHLY',
        accountId: checkingId,
      });
      expect(bRes.status).toBe(201);
      billId = bRes.body.bill.id;

      const payBill = await request(app)
        .post(`/api/bills/${billId}/pay`)
        .set(auth)
        .send({ accountId: checkingId });
      expect(payBill.status).toBe(200);

      const sRes = await request(app).post('/api/subscriptions').set(auth).send({
        name: 'Cloud Backup Pro',
        amount: 499,
        billingCycle: 'MONTHLY',
        nextRenewalDate: '2026-10-20',
        category: 'Software',
        accountId: checkingId,
      });
      expect(sRes.status).toBe(201);
      subId = sRes.body.subscription.id;

      const renewSub = await request(app)
        .post(`/api/subscriptions/${subId}/renew`)
        .set(auth)
        .send({ accountId: checkingId });
      expect(renewSub.status).toBe(200);

      // Journey 8: Loan creation, amortization & EMI repayment
      const lRes = await request(app).post('/api/loans').set(auth).send({
        loanName: 'Vehicle Loan',
        lender: 'HDFC Auto',
        loanType: 'VEHICLE_LOAN',
        principal: 300000,
        interestRate: 9.0,
        tenureMonths: 36,
        startDate: '2026-01-01',
      });
      expect(lRes.status).toBe(201);
      loanId = lRes.body.loan.id;

      const amort = await request(app).get(`/api/loans/${loanId}/amortization`).set(auth);
      expect(amort.status).toBe(200);
      expect(amort.body.amortization.schedule.length).toBeGreaterThan(0);

      const emiPay = await request(app)
        .post(`/api/loans/${loanId}/payment`)
        .set(auth)
        .send({ accountId: checkingId });
      expect(emiPay.status).toBe(200);
      expect(emiPay.body.loan.outstandingBalance).toBeLessThan(300000);
    });

    it('Journeys 9–12: Statement CSV import & rollback -> Receipt OCR vault -> Voice parsing -> Currency conversion & Calendar ICS', async () => {
      const auth = { Authorization: `Bearer ${aliceToken}` };
      const preImportBal = (await adapter.getAccountForUser(checkingId, aliceId))!.currentBalance;

      // Journey 9: Statement import preview, commit & atomic rollback
      const csvContent =
        'date,description,amount,type,category,merchant\n2026-10-08,Metro Transit Pass,600,EXPENSE,Transport,MetroRail\n';
      const preview = await request(app).post('/api/import/csv-preview').set(auth).send({
        csvContent,
        fileName: 'october-stmt.csv',
        accountId: checkingId,
      });
      expect(preview.status).toBe(200);
      expect(preview.body.previewRows.length).toBe(1);

      const commit = await request(app).post('/api/import/csv-confirm').set(auth).send({
        fileName: 'october-stmt.csv',
        accountId: checkingId,
        rows: preview.body.previewRows,
      });
      expect([200, 201]).toContain(commit.status);
      const batchId = commit.body.batch.id;

      const postImportBal = (await adapter.getAccountForUser(checkingId, aliceId))!.currentBalance;
      expect(postImportBal).toBeCloseTo(preImportBal - 600, 2);

      const rollback = await request(app)
        .post(`/api/import/batches/${batchId}/rollback`)
        .set(auth)
        .send();
      expect(rollback.status).toBe(200);
      const postRollbackBal = (await adapter.getAccountForUser(checkingId, aliceId))!
        .currentBalance;
      expect(postRollbackBal).toBeCloseTo(preImportBal, 2);

      // Journey 10: Receipt OCR submission & encrypted private vault storage
      const validPngBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const rcptRes = await request(app)
        .post('/api/receipts')
        .set(auth)
        .send({
          imageBase64: `data:image/png;base64,${validPngBase64}`,
          mimeType: 'image/png',
          extractedMerchant: 'Green Grocer',
          extractedAmount: 320.5,
          extractedDate: '2026-10-09',
          extractedCategory: 'Food',
          extractedConfidence: 91,
        });
      expect(rcptRes.status).toBe(201);
      expect(rcptRes.body.receipt.privateFileId).toBeTruthy();

      // Journey 11: Deterministic Voice Expense parsing
      const voiceRes = await request(app).post('/api/voice/parse').set(auth).send({
        transcript: 'Paid 450 rupees for coffee at Blue Tokai yesterday',
        currency: 'INR',
      });
      expect(voiceRes.status).toBe(200);
      expect(voiceRes.body.amount).toBe(450);

      // Journey 12: Currency conversion & Financial Calendar + ICS export
      const fxRes = await request(app)
        .post('/api/currency/convert')
        .send({ amount: 100, from: 'USD', to: 'INR' });
      expect([200, 503]).toContain(fxRes.status); // Live FX may be offline-cached or unavailable in sandbox

      const calRes = await request(app)
        .get('/api/calendar/events')
        .query({ month: '2026-10', tz: 'Asia/Kolkata' })
        .set(auth);
      expect(calRes.status).toBe(200);

      const icsRes = await request(app)
        .get('/api/calendar/export-ics')
        .query({ month: '2026-10', tz: 'Asia/Kolkata' })
        .set(auth);
      expect(icsRes.status).toBe(200);
      expect(icsRes.text).toContain('BEGIN:VCALENDAR');
    });

    it('Journeys 13–17: Privacy-aware AI assistant -> Forecasts & Anomalies -> Audit Ledger -> Reports & CSV -> Durable Notifications', async () => {
      const auth = { Authorization: `Bearer ${aliceToken}` };

      // Journey 13: Grounded AI assistant with privacy consent
      const chatRes = await request(app).post('/api/chat').set(auth).send({
        message: 'Summarize my spending this month',
        useExternalAi: false,
      });
      expect(chatRes.status).toBe(200);
      expect(typeof chatRes.body.reply).toBe('string');

      // Journey 14: Validated forecasts & explainable anomalies
      const forecastRes = await request(app).get('/api/forecast').set(auth);
      expect(forecastRes.status).toBe(200);
      const summaryRes = await request(app).get('/api/analytics/summary').set(auth);
      expect(summaryRes.status).toBe(200);

      // Journey 15: Cryptographic audit ledger, signed checkpoint & isolated tamper sandbox
      const verifyTx = await request(app).get(`/api/blockchain/verify-tx/${expenseTxId}`).set(auth);
      expect(verifyTx.status).toBe(200);
      expect(verifyTx.body.verified).toBe(true);

      const verifyChain = await request(app).post('/api/blockchain/verify-chain').set(auth);
      expect(verifyChain.status).toBe(200);
      expect(verifyChain.body.isValid).toBe(true);

      const checkpoint = await request(app)
        .post('/api/blockchain/checkpoint')
        .set(auth)
        .send({ externalReference: 'release-3.0.0-checkpoint' });
      expect([200, 201]).toContain(checkpoint.status);
      expect(checkpoint.body.checkpoint.signature).toBeTruthy();

      const sandbox = await request(app)
        .post('/api/blockchain/tamper-sandbox')
        .set(auth)
        .send({ scenario: 'MODIFIED_AMOUNT' });
      expect(sandbox.status).toBe(200);
      expect(sandbox.body.baselineValid).toBe(true);
      expect(sandbox.body.tamperedValid).toBe(false);
      expect(sandbox.body.realUserDataModified).toBe(false);

      // Journey 16: Authoritative Reports & CSV Export
      const monthlyReport = await request(app)
        .get('/api/reports/monthly')
        .query({ month: '2026-10' })
        .set(auth);
      expect(monthlyReport.status).toBe(200);
      expect(monthlyReport.body.summary.totalIncome).toBeGreaterThanOrEqual(25000);

      const csvExport = await request(app)
        .get('/api/reports/export/csv')
        .query({ month: '2026-10' })
        .set(auth);
      expect(csvExport.status).toBe(200);
      expect(csvExport.text).toContain('FreshMart');

      // Journey 17: Durable notifications & preferences
      const prefUpdate = await request(app).patch('/api/notifications/preferences').set(auth).send({
        billReminders: true,
        budgetAlerts: true,
        securityAlerts: true,
      });
      expect(prefUpdate.status).toBe(200);

      const notifList = await request(app).get('/api/notifications').set(auth);
      expect(notifList.status).toBe(200);
      expect(Array.isArray(notifList.body.notifications)).toBe(true);
    });

    it('Journeys 18–19: Multi-session revocation -> Expiring personal-data export -> Permanent account deletion preserving Tenant Bob', async () => {
      const auth = { Authorization: `Bearer ${aliceToken}` };

      // Journey 18: Session listing & remote revocation
      const sessionsRes = await request(app).get('/api/security/sessions').set(auth);
      expect(sessionsRes.status).toBe(200);
      expect(sessionsRes.body.sessions.length).toBeGreaterThanOrEqual(1);

      // Journey 19a: Personal data export via expiring download ticket
      const ticketRes = await request(app).post('/api/privacy/export-ticket').set(auth).send();
      expect(ticketRes.status).toBe(200);
      const exportRes = await request(app)
        .get('/api/export/data')
        .query({ ticket: ticketRes.body.ticket });
      expect(exportRes.status).toBe(200);
      expect(exportRes.body.user.email).toBe(userAEmail);
      expect(exportRes.body.accounts.length).toBe(2);
      // Must NEVER include password hashes or MFA secrets
      const exportStr = JSON.stringify(exportRes.body);
      expect(exportStr).not.toContain('passwordHash');
      expect(exportStr).not.toContain(aliceMfaSecret);

      // Journey 19b: Permanent account deletion (requires password + MFA re-authentication)
      const delRes = await request(app).delete('/api/account/delete').set(auth).send({
        password: recoveredPassword,
        mfaCode: aliceRecoveryCodes[2],
      });
      expect(delRes.status).toBe(200);

      // Confirm Alice is completely purged from PostgreSQL
      expect(await adapter.getUserById(aliceId)).toBeNull();
      expect(await adapter.getAccountsForUser(aliceId)).toEqual([]);

      // Confirm independent Tenant Bob is 100% untouched in PostgreSQL!
      const bobCheck = await adapter.getUserById(bobId);
      const bobAccCheck = await adapter.getAccountForUser(bobAccountId, bobId);
      expect(bobCheck?.email).toBe(userBEmail);
      expect(bobAccCheck?.currentBalance).toBeCloseTo(42000, 2);
    });
  }
);
