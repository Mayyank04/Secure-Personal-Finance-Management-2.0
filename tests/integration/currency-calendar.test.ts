import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import { app } from '../../server.js';
import { PostgresAdapter } from '../../server/db/postgres.js';
import { setDatabaseAdapter, getDatabaseAdapter } from '../../server/db/index.js';
import { db } from '../../server/db.js';
import { blockchainAdapter } from '../../server/blockchain.js';
import { currencyService } from '../../server/currencyService.js';
import { parseIcsCalendar } from '../../server/services/calendarService.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const hasPostgres = Boolean(TEST_DB_URL && TEST_DB_URL.startsWith('postgres'));

function asCookieList(raw: string | string[] | undefined): string[] {
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

async function registerUser(
  name: string,
  email: string,
  currency: 'USD' | 'INR' | 'EUR' | 'GBP' = 'USD'
) {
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
      password: 'FinancePhase16!2026',
      currency,
    });
  expect(regRes.status).toBe(201);

  const authCookies = asCookieList(regRes.headers['set-cookie']);
  const mergedCookies = [...csrfCookies, ...authCookies];
  const activeCsrf = regRes.body.csrfToken || csrfToken;
  return {
    userId: regRes.body.user.id as string,
    cookies: mergedCookies,
    csrfToken: activeCsrf as string,
  };
}

describe.skipIf(!hasPostgres)(
  'Phase 16 — Currency Conversion & Financial Calendar PostgreSQL Integration',
  () => {
    let adapter: PostgresAdapter;

    beforeAll(async () => {
      adapter = new PostgresAdapter(TEST_DB_URL!);
      await adapter.init();
      setDatabaseAdapter(adapter);
      db.clearAll();
      await adapter.hydrateMemoryDb(db);
      await blockchainAdapter.loadFromDatabase();
    }, 30_000);

    afterEach(() => {
      currencyService.resetToDefaults();
    });

    afterAll(async () => {
      currencyService.resetToDefaults();
      if (adapter) {
        await adapter.close();
      }
    });

    it('persists verified exchange rates in PostgreSQL, flags stale cached rates on outage, rejects unsupported currencies, and returns 503 when empty & unavailable', async () => {
      await getDatabaseAdapter().clearExchangeRates();
      currencyService.clearMemoryCache();

      // 1. Empty cache + provider unavailable -> 503 FX_PROVIDER_UNAVAILABLE (never invents rates)
      currencyService.configureForTesting({
        fetchFn: async () => {
          throw new Error('Provider timeout');
        },
      });
      const downRes = await request(app).get('/api/exchange-rates?base=USD');
      expect(downRes.status).toBe(503);
      expect(downRes.body.code).toBe('FX_PROVIDER_UNAVAILABLE');

      const downConvRes = await request(app)
        .post('/api/currency/convert')
        .send({ amount: 100, from: 'USD', to: 'INR' });
      expect(downConvRes.status).toBe(503);
      expect(downConvRes.body.code).toBe('FX_PROVIDER_UNAVAILABLE');

      // Same-currency identity still works while provider is down
      const idRes = await request(app)
        .post('/api/currency/convert')
        .send({ amount: 123.45, from: 'USD', to: 'USD' });
      expect(idRes.status).toBe(200);
      expect(idRes.body.source).toBe('IDENTITY');
      expect(idRes.body.convertedAmount).toBe(123.45);

      // 2. Unsupported currencies & negative amounts -> 400
      const badCurr = await request(app).get('/api/exchange-rates?base=XYZ');
      expect(badCurr.status).toBe(400);
      expect(badCurr.body.code).toBe('UNSUPPORTED_CURRENCY');

      const negAmt = await request(app)
        .post('/api/currency/convert')
        .send({ amount: -50, from: 'USD', to: 'EUR' });
      expect(negAmt.status).toBe(400);

      // 3. Live provider fetch persists to PostgreSQL exchange_rates
      let clock = Date.parse('2026-08-20T12:00:00.000Z');
      currencyService.configureForTesting({
        cacheTtlMs: 300_000, // 5 min
        nowFn: () => clock,
        fetchFn: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            result: 'success',
            rates: {
              USD: 1,
              INR: 86.25,
              EUR: 0.92,
              GBP: 0.78,
              JPY: 152.6,
            },
          }),
        }),
      });

      const liveRes = await request(app).get('/api/exchange-rates?base=USD');
      expect(liveRes.status).toBe(200);
      expect(liveRes.body.source).toBe('LIVE');
      expect(liveRes.body.isStale).toBe(false);
      expect(liveRes.body.rates.EUR).toBe(0.92);

      // Confirm PostgreSQL table persisted rows
      const storedRows = await getDatabaseAdapter().getExchangeRates('USD');
      expect(storedRows.length).toBeGreaterThanOrEqual(5);

      // Clear in-memory cache -> serves PERSISTED_CACHE directly from PostgreSQL without hitting network
      currencyService.clearMemoryCache();
      currencyService.configureForTesting({
        nowFn: () => clock + 60_000,
        fetchFn: async () => {
          throw new Error('Should not be called while PG cache is fresh');
        },
      });
      const jpyConv = await request(app)
        .post('/api/currency/convert')
        .send({ amount: 10, from: 'USD', to: 'JPY' });
      expect(jpyConv.status).toBe(200);
      expect(jpyConv.body.source).toBe('PERSISTED_CACHE');
      expect(jpyConv.body.isStale).toBe(false);
      expect(jpyConv.body.convertedAmount).toBe(1526); // 0 decimals for JPY!
      expect(jpyConv.body.decimals).toBe(0);

      // 4. Advance clock past TTL + fail provider -> serves PostgreSQL cache flagged STALE_CACHE
      currencyService.clearMemoryCache();
      clock += 600_000; // 10 min later (5 min past expiry)
      currencyService.configureForTesting({
        nowFn: () => clock,
        fetchFn: async () => {
          throw new Error('Upstream outage');
        },
      });
      const staleRes = await request(app).get('/api/exchange-rates?base=EUR');
      expect(staleRes.status).toBe(200);
      expect(staleRes.body.source).toBe('STALE_CACHE');
      expect(staleRes.body.isStale).toBe(true);
      expect(staleRes.body.staleAgeSeconds).toBe(300);
      expect(staleRes.body.staleWarning).toBeTruthy();
      expect(staleRes.body.rates.EUR).toBe(1);
    });

    it('preserves original currency, original amount, exchange rate, and converted currency on multi-currency transactions in PostgreSQL', async () => {
      const user = await registerUser('FX Tx User', `fx_tx_${Date.now()}@cipherledger.test`, 'USD');

      // Seed verified rates
      currencyService.clearMemoryCache();
      currencyService.configureForTesting({
        nowFn: () => Date.parse('2026-08-21T08:00:00.000Z'),
        fetchFn: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            result: 'success',
            rates: { USD: 1, EUR: 0.8, INR: 84.0, GBP: 0.75, JPY: 150 },
          }),
        }),
      });

      // Create USD checking account
      const accRes = await request(app)
        .post('/api/accounts')
        .set('Cookie', user.cookies)
        .set('X-CSRF-Token', user.csrfToken)
        .send({
          name: 'USD Checking',
          institution: 'Meridian Bank',
          accountType: 'BANK',
          currency: 'USD',
          openingBalance: 1000,
        });
      expect(accRes.status).toBe(201);
      const accountId = accRes.body.account.id;

      // Post an EUR 80.00 expense with autoConvertFx -> at USD/EUR=0.80, 80 EUR = $100.00 USD (rate 1.25)
      const txRes = await request(app)
        .post('/api/transactions')
        .set('Cookie', user.cookies)
        .set('X-CSRF-Token', user.csrfToken)
        .send({
          description: 'Berlin Hotel Stay',
          type: 'EXPENSE',
          category: 'Travel',
          paymentMethod: 'Credit Card',
          merchant: 'Hotel Adlon',
          accountId,
          date: '2026-08-21',
          originalCurrency: 'EUR',
          originalAmount: 80,
          autoConvertFx: true,
        });
      expect(txRes.status).toBe(201);
      const createdTx = txRes.body.transaction;
      expect(createdTx.amount).toBe(100);
      expect(createdTx.originalCurrency).toBe('EUR');
      expect(createdTx.originalAmount).toBe(80);
      expect(createdTx.exchangeRate).toBe(1.25);
      expect(createdTx.convertedCurrency).toBe('USD');

      // Verify authoritative PostgreSQL reload preserves all 4 FX columns & account balance delta
      const reloadedTx = await getDatabaseAdapter().getTransactionForUser(
        createdTx.id,
        user.userId
      );
      expect(reloadedTx?.originalCurrency).toBe('EUR');
      expect(reloadedTx?.originalAmount).toBe(80);
      expect(reloadedTx?.exchangeRate).toBe(1.25);
      expect(reloadedTx?.convertedCurrency).toBe('USD');

      const reloadedAcc = await getDatabaseAdapter().getAccountForUser(accountId, user.userId);
      expect(reloadedAcc?.currentBalance).toBe(900);
    });

    it('serves authoritative PostgreSQL financial calendar (zero fabricated inflows), enforces timezone validation, and exports isolated RFC 5545 ICS', async () => {
      const userA = await registerUser(
        'Cal User A',
        `cal_a_${Date.now()}@cipherledger.test`,
        'USD'
      );
      const userB = await registerUser(
        'Cal User B',
        `cal_b_${Date.now()}@cipherledger.test`,
        'EUR'
      );

      // 1. Brand-new user has zero events and ZERO fabricated salary
      const emptyCal = await request(app)
        .get('/api/calendar/events?month=2026-09&tz=America/New_York')
        .set('Cookie', userA.cookies);
      expect(emptyCal.status).toBe(200);
      expect(emptyCal.body.events).toHaveLength(0);
      expect(emptyCal.body.summary.recordedInflows).toBe(0);
      expect(emptyCal.body.summary.totalPayable).toBe(0);
      expect(emptyCal.body.timezone).toBe('America/New_York');

      // 2. Invalid timezone -> 400 INVALID_TIMEZONE
      const badTz = await request(app)
        .get('/api/calendar/events?month=2026-09&tz=Mars/Olympus')
        .set('Cookie', userA.cookies);
      expect(badTz.status).toBe(400);

      // 3. Seed real Bill, Subscription, Loan, and Income transaction for User A
      const accA = await request(app)
        .post('/api/accounts')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          name: 'Primary Checking',
          institution: 'Chase',
          accountType: 'BANK',
          currency: 'USD',
          openingBalance: 5000,
        });
      expect(accA.status).toBe(201);
      const accAId = accA.body.account.id;

      const billRes = await request(app)
        .post('/api/bills')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          name: 'Fiber Internet',
          merchant: 'Sonic Fiber',
          amount: 65,
          category: 'Utilities',
          dueDate: '2026-09-14',
          frequency: 'MONTHLY',
          reminderDaysBefore: 4,
          accountId: accAId,
        });
      expect(billRes.status).toBe(201);

      const subRes = await request(app)
        .post('/api/subscriptions')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          name: '1Password Family',
          merchant: 'AgileBits',
          amount: 5.99,
          frequency: 'MONTHLY',
          nextBillingDate: '2026-09-20',
          reminderDaysBefore: 3,
          accountId: accAId,
        });
      expect(subRes.status).toBe(201);

      const loanRes = await request(app)
        .post('/api/loans')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          loanName: 'Graduate Student Loan',
          lender: 'Federal Servicer',
          loanType: 'EDUCATION_LOAN',
          rateType: 'FIXED',
          principal: 12000,
          outstandingBalance: 10000,
          interestRate: 4.5,
          tenureMonths: 36,
          dueDate: '2026-09-25',
          startDate: '2026-01-01',
        });
      expect(loanRes.status).toBe(201);

      const incRes = await request(app)
        .post('/api/transactions')
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrfToken)
        .send({
          description: 'Consulting Milestone',
          amount: 4250,
          type: 'INCOME',
          category: 'Freelance',
          paymentMethod: 'Bank Transfer',
          merchant: 'Northstar Labs',
          accountId: accAId,
          date: '2026-09-03',
        });
      expect(incRes.status).toBe(201);

      // Clear in-memory cache to prove calendar routes read authoritatively from PostgreSQL
      db.clearAll();

      const calA = await request(app)
        .get('/api/calendar/events?month=2026-09&tz=America/New_York')
        .set('Cookie', userA.cookies);
      expect(calA.status).toBe(200);
      expect(calA.body.events).toHaveLength(4);
      expect(calA.body.summary.recordedInflows).toBe(4250);
      const events = calA.body.events as Array<{ category: string; title: string }>;
      expect(events.some((e) => e.category === 'BILL' && e.title.includes('Fiber Internet'))).toBe(
        true
      );
      expect(
        events.some((e) => e.category === 'SUBSCRIPTION' && e.title.includes('1Password'))
      ).toBe(true);
      expect(
        events.some((e) => e.category === 'LOAN_EMI' && e.title.includes('Graduate Student Loan'))
      ).toBe(true);

      // 4. Verify RFC 5545 ICS export for User A
      const icsResA = await request(app)
        .get('/api/calendar/export-ics?month=2026-09&tz=America/New_York')
        .set('Cookie', userA.cookies);
      expect(icsResA.status).toBe(200);
      expect(icsResA.headers['content-type']).toContain('text/calendar');
      expect(icsResA.headers['cache-control']).toContain('no-store');
      expect(icsResA.headers['x-content-type-options']).toBe('nosniff');
      expect(icsResA.text).not.toContain('₹'); // USD user never sees hardcoded ₹!

      const parsedA = parseIcsCalendar(icsResA.text);
      expect(parsedA.valid).toBe(true);
      expect(parsedA.timezone).toBe('America/New_York');
      expect(parsedA.events).toHaveLength(3); // Bill + Subscription + Loan EMI
      const fiberIcs = parsedA.events.find((e) => e.summary.includes('Fiber Internet'));
      expect(fiberIcs?.dtStart).toBe('20260914');
      expect(fiberIcs?.dtEnd).toBe('20260915');
      expect(fiberIcs?.alarms[0].trigger).toBe('-P4D');

      // 5. Strict cross-tenant isolation: User B's ICS must contain ZERO of User A's obligations
      const icsResB = await request(app)
        .get('/api/calendar/export-ics?month=2026-09&tz=Europe/Berlin')
        .set('Cookie', userB.cookies);
      expect(icsResB.status).toBe(200);
      const parsedB = parseIcsCalendar(icsResB.text);
      expect(parsedB.valid).toBe(true);
      expect(parsedB.events).toHaveLength(0);
      expect(icsResB.text).not.toContain('Fiber Internet');
      expect(icsResB.text).not.toContain('Graduate Student Loan');
    });
  }
);
