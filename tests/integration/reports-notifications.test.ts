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
      password: 'ReportsPhase20!2026',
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
  'Phase 20 — Reports Reconciliation, Secure Exports & Durable Notifications (PostgreSQL)',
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

    it('reconciles empty, multi-currency, and large reports, secures signed CSV exports, and persists deduplicated notifications and preferences', async () => {
      const userA = await registerUser('Neha Reports', `neha_p20_${Date.now()}@cipherledger.test`);
      const userB = await registerUser(
        'Vikram Other',
        `vikram_p20_${Date.now()}@cipherledger.test`
      );

      // 1. Empty reports check + sensitive Cache-Control: no-store headers
      const emptyMonthly = await request(app)
        .get('/api/reports/monthly?month=2026-08')
        .set('Cookie', userA.cookies);
      expect(emptyMonthly.status).toBe(200);
      expect(emptyMonthly.body.summary.isEmpty).toBe(true);
      expect(emptyMonthly.body.summary.savingsRate).toBeNull();
      expect(emptyMonthly.headers['cache-control']).toContain('no-store');

      const emptyBudget = await request(app)
        .get('/api/reports/budget?month=2026-08')
        .set('Cookie', userA.cookies);
      expect(emptyBudget.status).toBe(200);
      expect(emptyBudget.body.hasBudget).toBe(false);

      // 2. Seed multi-currency accounts (USD + EUR), Loan, Budget, Overdue Bill, and 45 transactions
      const usdAccRes = await request(app)
        .post('/api/accounts')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          name: 'USD Primary Checking',
          institution: 'Meridian Bank',
          accountType: 'BANK',
          currency: 'USD',
          openingBalance: 12000,
        });
      expect(usdAccRes.status).toBe(201);
      const usdAccId = usdAccRes.body.account.id as string;

      const eurAccRes = await request(app)
        .post('/api/accounts')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          name: 'EUR Travel Vault',
          institution: 'Nordic Bank',
          accountType: 'SAVINGS',
          currency: 'EUR',
          openingBalance: 3000,
        });
      expect(eurAccRes.status).toBe(201);
      const eurAccId = eurAccRes.body.account.id as string;

      const loanRes = await request(app)
        .post('/api/loans')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          loanName: 'Education Loan',
          lender: 'Apex Credit',
          loanType: 'EDUCATION_LOAN',
          principal: 4000,
          outstandingBalance: 4000,
          interestRate: 5.5,
          tenureMonths: 24,
          startDate: '2026-01-01',
          dueDate: '2026-09-05',
          maturityDate: '2028-01-01',
        });
      expect(loanRes.status).toBe(201);

      const budgetRes = await request(app)
        .post('/api/budgets')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          month: '2026-08',
          totalBudget: 800,
          categoryBudgets: [
            { category: 'Groceries', allocatedAmount: 500 },
            { category: 'Food', allocatedAmount: 300 },
          ],
        });
      expect(budgetRes.status).toBe(201);

      // Overdue unpaid bill -> will trigger BILL_REMINDER on alert sync
      const billRes = await request(app)
        .post('/api/bills')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          name: 'Fiber Internet Overdue',
          amount: 89.99,
          category: 'Utilities',
          dueDate: '2026-01-15',
          frequency: 'MONTHLY',
          accountId: usdAccId,
        });
      expect(billRes.status).toBe(201);

      // Salary income + 40 groceries expenses ($25.25 each = $1,010.00 -> exceeds $800 budget!)
      // + 1 formula-injection merchant name + 1 EUR expense
      const incRes = await request(app)
        .post('/api/transactions')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          description: 'Monthly Engineering Payroll',
          amount: 6000,
          type: 'INCOME',
          category: 'Salary',
          paymentMethod: 'Bank Transfer',
          merchant: 'Meridian Systems',
          accountId: usdAccId,
          date: '2026-08-01',
        });
      expect(incRes.status).toBe(201);

      for (let i = 0; i < 40; i++) {
        const day = String((i % 25) + 1).padStart(2, '0');
        const txRes = await request(app)
          .post('/api/transactions')
          .set('Cookie', userA.cookies)
          .set('X-CSRF-Token', userA.csrfToken)
          .send({
            description: i === 0 ? '=CMD|"/C calc"!A0' : `Groceries Batch #${i + 1}`,
            amount: 25.25,
            type: 'EXPENSE',
            category: 'Groceries',
            paymentMethod: 'Debit Card',
            merchant: i === 0 ? '=HYPERLINK("http://bad.test")' : 'Whole Foods',
            accountId: usdAccId,
            date: `2026-08-${day}`,
          });
        expect(txRes.status).toBe(201);
      }

      const eurTxRes = await request(app)
        .post('/api/transactions')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          description: 'Berlin Hotel Stay',
          amount: 420,
          type: 'EXPENSE',
          category: 'Travel',
          paymentMethod: 'Debit Card',
          merchant: 'Berlin Grand',
          accountId: eurAccId,
          date: '2026-08-14',
        });
      expect(eurTxRes.status).toBe(201);

      // 3. Reconcile Monthly, Annual, Spending, Net Worth & Budget reports!
      const monthly = await request(app)
        .get('/api/reports/monthly?month=2026-08')
        .set('Cookie', userA.cookies);
      expect(monthly.status).toBe(200);
      expect(monthly.body.hasMultipleCurrencies).toBe(true);
      expect(monthly.body.currency).toBe('USD');
      expect(monthly.body.summary.totalIncome).toBe(6000);
      expect(monthly.body.summary.totalExpense).toBe(1010); // 40 * 25.25 (EUR 420 separated!)
      expect(monthly.body.summary.netSavings).toBe(4990);
      expect(monthly.body.currencyBreakdown).toHaveLength(2);

      // Account filter isolates EUR account cleanly
      const eurFiltered = await request(app)
        .get(`/api/reports/monthly?month=2026-08&accountId=${eurAccId}`)
        .set('Cookie', userA.cookies);
      expect(eurFiltered.status).toBe(200);
      expect(eurFiltered.body.currency).toBe('EUR');
      expect(eurFiltered.body.summary.totalExpense).toBe(420);

      const annual = await request(app)
        .get('/api/reports/annual?year=2026')
        .set('Cookie', userA.cookies);
      expect(annual.status).toBe(200);
      expect(annual.body.summary.totalIncome).toBe(6000);
      expect(annual.body.summary.totalExpense).toBe(1010);
      expect(annual.body.summary.activeMonths).toBe(1);

      const spending = await request(app)
        .get('/api/reports/spending?startDate=2026-08-01&endDate=2026-08-31')
        .set('Cookie', userA.cookies);
      expect(spending.status).toBe(200);
      expect(spending.body.summary.netSpending).toBe(1010);

      const netWorth = await request(app)
        .get('/api/reports/net-worth')
        .set('Cookie', userA.cookies);
      expect(netWorth.status).toBe(200);
      // USD Checking = 12000 + 6000 - 1010 = 16990; Loan = 4000 -> Net Worth = 12990
      expect(netWorth.body.summary.totalAssets).toBe(16990);
      expect(netWorth.body.summary.totalLoanLiabilities).toBe(4000);
      expect(netWorth.body.summary.netWorth).toBe(12990);

      const budgetRep = await request(app)
        .get('/api/reports/budget?month=2026-08')
        .set('Cookie', userA.cookies);
      expect(budgetRep.status).toBe(200);
      expect(budgetRep.body.hasBudget).toBe(true);
      expect(budgetRep.body.summary.spentAmount).toBe(1010);
      expect(budgetRep.body.summary.overspendAmount).toBe(210);
      expect(budgetRep.body.summary.status).toBe('EXCEEDED');

      // 4. Secure Export Authorization & Formula-Safe CSV Tests
      const unauthExport = await request(app).get(
        '/api/reports/export/csv?type=monthly&month=2026-08'
      );
      expect(unauthExport.status).toBe(401);

      const badTicketExport = await request(app).get(
        '/api/reports/export/csv?type=monthly&month=2026-08&ticket=forged.invalid.ticket'
      );
      expect(badTicketExport.status).toBe(401);

      const ticketRes = await request(app)
        .post('/api/reports/export-ticket')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ reportType: 'monthly' });
      expect(ticketRes.status).toBe(201);
      const userATicket = ticketRes.body.ticket as string;

      // User B attempting to use User A's ticket while logged in as User B -> 403 FORBIDDEN!
      const crossUserExport = await request(app)
        .get(
          `/api/reports/export/csv?type=monthly&month=2026-08&ticket=${encodeURIComponent(userATicket)}`
        )
        .set('Cookie', userB.cookies);
      expect(crossUserExport.status).toBe(403);

      // Using monthly ticket on net-worth type -> 401 (scope mismatch)
      const wrongScopeExport = await request(app).get(
        `/api/reports/export/csv?type=net-worth&ticket=${encodeURIComponent(userATicket)}`
      );
      expect(wrongScopeExport.status).toBe(401);

      // Valid download for User A -> 200, no-store headers, formula neutralized!
      const validCsvRes = await request(app)
        .get(
          `/api/reports/export/csv?type=monthly&month=2026-08&ticket=${encodeURIComponent(userATicket)}`
        )
        .set('Cookie', userA.cookies);
      expect(validCsvRes.status).toBe(200);
      expect(validCsvRes.headers['cache-control']).toContain('no-store');
      expect(validCsvRes.headers['x-content-type-options']).toBe('nosniff');
      expect(validCsvRes.headers['content-disposition']).toContain(
        'cipherledger-monthly-report-2026-08.csv'
      );
      expect(validCsvRes.text).toContain("'=CMD|");

      // 5. Durable Notifications: Retry Deduplication, Read/Unread Toggle, Preferences Persistence & Cross-Tenant Isolation
      const sync1 = await request(app)
        .post('/api/notifications/sync-alerts')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken);
      expect(sync1.status).toBe(200);
      expect(sync1.body.createdCount).toBeGreaterThanOrEqual(2); // overdue bill + exceeded budget
      expect(sync1.body.deliveryCapabilities.email.available).toBe(false);
      expect(sync1.body.deliveryCapabilities.push.available).toBe(false);

      // Immediate retry MUST deduplicate every alert cleanly (0 new duplicates!)
      const sync2 = await request(app)
        .post('/api/notifications/sync-alerts')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken);
      expect(sync2.status).toBe(200);
      expect(sync2.body.createdCount).toBe(0);
      expect(sync2.body.deduplicatedCount).toBeGreaterThanOrEqual(2);

      // Clear in-memory cache to prove PostgreSQL persistence across restarts
      db.clearAll();
      await adapter.hydrateMemoryDb(db);

      const inboxRes = await request(app).get('/api/notifications').set('Cookie', userA.cookies);
      expect(inboxRes.status).toBe(200);
      expect(inboxRes.body.notifications.length).toBeGreaterThanOrEqual(2);
      const firstNotifId = inboxRes.body.notifications[0].id as string;

      // Toggle read -> unread -> read persistently
      const markRead = await request(app)
        .patch(`/api/notifications/${firstNotifId}/read`)
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ isRead: true });
      expect(markRead.status).toBe(200);

      const markUnread = await request(app)
        .patch(`/api/notifications/${firstNotifId}/read`)
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ isRead: false });
      expect(markUnread.status).toBe(200);

      // Cross-tenant isolation: User B cannot toggle or delete User A's notification
      const crossRead = await request(app)
        .patch(`/api/notifications/${firstNotifId}/read`)
        .set('Cookie', userB.cookies)
        .set('X-CSRF-Token', userB.csrfToken)
        .send({ isRead: true });
      expect(crossRead.status).toBe(404);

      const crossDel = await request(app)
        .delete(`/api/notifications/${firstNotifId}`)
        .set('Cookie', userB.cookies)
        .set('X-CSRF-Token', userB.csrfToken);
      expect(crossDel.status).toBe(404);

      // Save preferences (mute budgetAlerts & try requesting unconfigured email/push -> honestly stays false!)
      const prefPatch = await request(app)
        .patch('/api/notifications/preferences')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({ budgetAlerts: false, emailEnabled: true, pushEnabled: true });
      expect(prefPatch.status).toBe(200);
      expect(prefPatch.body.preferences.budgetAlerts).toBe(false);
      expect(prefPatch.body.preferences.emailEnabled).toBe(false);
      expect(prefPatch.body.preferences.pushEnabled).toBe(false);
      expect(prefPatch.body.providerNote).toContain('no live external delivery provider');

      // Dispatching a muted BUDGET_WARNING is suppressed, while SECURITY_ALERT bypasses mute
      const mutedDispatch = await request(app)
        .post('/api/notifications/dispatch-simulated')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          type: 'BUDGET_WARNING',
          title: 'Budget 85% Warning',
          message: 'Should be suppressed by user preferences.',
          dedupeKey: 'test-muted-budget-1',
        });
      expect(mutedDispatch.status).toBe(200);
      expect(mutedDispatch.body.suppressedByPreference).toBe(true);

      const secDispatch = await request(app)
        .post('/api/notifications/dispatch-simulated')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          type: 'SECURITY_ALERT',
          title: 'New Session Sign-In',
          message: 'Security notifications remain enabled.',
          dedupeKey: 'test-sec-alert-1',
        });
      expect(secDispatch.status).toBe(201);
      expect(secDispatch.body.created).toBe(true);
      expect(secDispatch.body.delivery.emailDelivered).toBe(false);
      expect(secDispatch.body.delivery.pushDelivered).toBe(false);
    }, 45_000);
  }
);
