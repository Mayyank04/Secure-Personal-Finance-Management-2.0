import { describe, it, expect } from 'vitest';
import {
  CurrencyService,
  CurrencyServiceError,
  roundForCurrency,
  formatCurrencyAmount,
} from '../../server/currencyService.js';
import {
  assertValidTimeZone,
  buildCalendarMonthSchedule,
  buildFinancialCalendarIcs,
  foldIcsLine,
  getMonthGridMetadata,
  parseIcsCalendar,
} from '../../server/services/calendarService.js';
import type { Bill, Loan, Subscription, Transaction } from '../../server/types.js';

describe('Phase 16 — Currency Service & Rounding Unit Tests', () => {
  it('rounds half-up cleanly for 2-decimal currencies and 0-decimal JPY without IEEE-754 drift', () => {
    expect(roundForCurrency(1.005, 'USD')).toBe(1.01);
    expect(roundForCurrency(2.675, 'EUR')).toBe(2.68);
    expect(roundForCurrency(154.5, 'JPY')).toBe(155);
    expect(roundForCurrency(154.4, 'JPY')).toBe(154);
    expect(formatCurrencyAmount(15432.6, 'JPY')).toContain('15,433 JPY');
  });

  it('fetches live rates, caches them with TTL, falls back to stale cache when expired & offline, and NEVER invents rates when cache is empty', async () => {
    let clock = Date.parse('2026-08-15T10:00:00.000Z');
    let failNetwork = false;
    let fetchCalls = 0;

    const svc = new CurrencyService({
      cacheTtlMs: 60_000, // 1 minute
      useDatabaseCache: false,
      nowFn: () => clock,
      fetchFn: async () => {
        fetchCalls += 1;
        if (failNetwork) {
          throw new Error('ECONNREFUSED');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: 'success',
            rates: {
              USD: 1,
              INR: 85.5,
              EUR: 0.91,
              GBP: 0.78,
              JPY: 150.25,
            },
          }),
        };
      },
    });

    // 1. Live fetch
    const live = await svc.getRates('USD');
    expect(live.source).toBe('LIVE');
    expect(live.isStale).toBe(false);
    expect(live.rates.INR).toBe(85.5);
    expect(live.fetchedAt).toBe('2026-08-15T10:00:00.000Z');
    expect(live.expiresAt).toBe('2026-08-15T10:01:00.000Z');
    expect(fetchCalls).toBe(1);

    // 2. Within TTL -> cached hit without hitting network
    clock += 30_000;
    const cached = await svc.convert(100, 'USD', 'JPY');
    expect(cached.source).toBe('PERSISTED_CACHE');
    expect(cached.isStale).toBe(false);
    expect(cached.convertedAmount).toBe(15025);
    expect(cached.decimals).toBe(0);
    expect(fetchCalls).toBe(1);

    // 3. Past TTL + provider down -> serves expired cache explicitly marked STALE
    clock += 90_000; // 120s since fetch -> 60s past expiry
    failNetwork = true;
    const stale = await svc.convert(100, 'USD', 'INR');
    expect(stale.source).toBe('STALE_CACHE');
    expect(stale.isStale).toBe(true);
    expect(stale.staleAgeSeconds).toBe(60);
    expect(stale.staleWarning).toBeTruthy();
    expect(stale.convertedAmount).toBe(8550);

    // 4. Empty cache + provider down -> throws 503 FX_PROVIDER_UNAVAILABLE (never invents rates)
    svc.clearMemoryCache();
    await expect(svc.getRates('USD')).rejects.toMatchObject({
      name: 'CurrencyServiceError',
      code: 'FX_PROVIDER_UNAVAILABLE',
      statusCode: 503,
    });

    // 5. Same-currency conversion works offline with exact 1:1 identity
    const identity = await svc.convert(250.5, 'EUR', 'EUR');
    expect(identity.source).toBe('IDENTITY');
    expect(identity.rate).toBe(1);
    expect(identity.convertedAmount).toBe(250.5);
  });

  it('rejects unsupported currencies and invalid amounts with 400 CurrencyServiceError', async () => {
    const svc = new CurrencyService({ useDatabaseCache: false });
    await expect(svc.getRates('XYZ')).rejects.toBeInstanceOf(CurrencyServiceError);
    await expect(svc.getRates('XYZ')).rejects.toMatchObject({
      code: 'UNSUPPORTED_CURRENCY',
      statusCode: 400,
    });
    await expect(svc.convert(-10, 'USD', 'INR')).rejects.toMatchObject({
      code: 'INVALID_AMOUNT',
      statusCode: 400,
    });
    await expect(svc.convert('not-a-number', 'USD', 'INR')).rejects.toMatchObject({
      code: 'INVALID_AMOUNT',
      statusCode: 400,
    });
  });
});

describe('Phase 16 — Financial Calendar, Timezone & RFC 5545 ICS Unit Tests', () => {
  it('computes accurate Gregorian month grid metadata including leap years and Monday-first offsets', () => {
    const feb2026 = getMonthGridMetadata('2026-02', 'UTC', new Date('2026-02-10T12:00:00Z'));
    expect(feb2026.daysInMonth).toBe(28);
    expect(feb2026.firstWeekdayMondayIndex).toBe(6); // 2026-02-01 is Sunday -> index 6
    expect(feb2026.prevMonth).toBe('2026-01');
    expect(feb2026.nextMonth).toBe('2026-03');

    const feb2028 = getMonthGridMetadata('2028-02', 'UTC', new Date('2028-02-10T12:00:00Z'));
    expect(feb2028.daysInMonth).toBe(29); // leap year
  });

  it('validates IANA timezones and adjusts overdue/due-soon classification across timezone date boundaries', () => {
    expect(() => assertValidTimeZone('Invalid/Timezone')).toThrow(/Invalid IANA time zone/);

    const bill: Bill = {
      id: 'bill-tz-1',
      userId: 'u1',
      name: 'Cloud Hosting',
      merchant: 'DigitalOcean',
      amount: 42.5,
      category: 'Utilities',
      dueDate: '2026-08-15',
      frequency: 'MONTHLY',
      anchorDay: 15,
      timezone: 'UTC',
      reminderDaysBefore: 2,
      status: 'UPCOMING',
      createdAt: '2026-08-01T00:00:00Z',
      updatedAt: '2026-08-01T00:00:00Z',
    };

    // 2026-08-15 22:00 UTC is still Aug 15 in Honolulu (-10:00), but already Aug 16 in Tokyo (+09:00)!
    const instant = new Date('2026-08-15T22:00:00.000Z');
    const honoluluSchedule = buildCalendarMonthSchedule({
      month: '2026-08',
      timeZone: 'Pacific/Honolulu',
      currency: 'USD',
      bills: [bill],
      subscriptions: [],
      loans: [],
      now: instant,
    });
    const tokyoSchedule = buildCalendarMonthSchedule({
      month: '2026-08',
      timeZone: 'Asia/Tokyo',
      currency: 'USD',
      bills: [bill],
      subscriptions: [],
      loans: [],
      now: instant,
    });

    expect(honoluluSchedule.today).toBe('2026-08-15');
    expect(honoluluSchedule.events[0].status).toBe('DUE_SOON');
    expect(honoluluSchedule.summary.recordedInflows).toBe(0); // ZERO fabricated salary!

    expect(tokyoSchedule.today).toBe('2026-08-16');
    expect(tokyoSchedule.events[0].status).toBe('OVERDUE');
  });

  it('clamps loan EMI dates in short months/leap years and exports valid RFC 5545 ICS with DTEND + VALARM + folding', () => {
    const bills: Bill[] = [
      {
        id: 'b-1',
        userId: 'u1',
        name: 'Rent, Utilities; North Wing',
        merchant: 'Metro; Properties, LLC',
        amount: 1450,
        category: 'Rent',
        dueDate: '2028-02-29',
        frequency: 'ONE_TIME',
        reminderDaysBefore: 5,
        status: 'UPCOMING',
        notes:
          'Line 1\nLine 2 with a very long note to exercise RFC 5545 75-octet folding behavior cleanly across boundaries',
        createdAt: '2028-02-01T00:00:00Z',
        updatedAt: '2028-02-01T00:00:00Z',
      },
    ];

    const subs: Subscription[] = [
      {
        id: 's-1',
        userId: 'u1',
        name: 'Linear Workspace',
        merchant: 'Linear',
        category: 'Subscriptions',
        amount: 16,
        frequency: 'MONTHLY',
        nextBillingDate: '2028-02-12',
        annualCost: 192,
        monthlyCost: 16,
        reminderDaysBefore: 2,
        status: 'ACTIVE',
        createdAt: '2028-01-12T00:00:00Z',
        updatedAt: '2028-01-12T00:00:00Z',
      },
    ];

    const loans: Loan[] = [
      {
        id: 'l-1',
        userId: 'u1',
        lender: 'First Republic Credit',
        loanName: 'Auto Note',
        loanType: 'VEHICLE_LOAN',
        rateType: 'FIXED',
        principal: 18000,
        outstandingBalance: 14200,
        interestRate: 5.5,
        emi: 345.25,
        dueDate: '31st of every month',
        startDate: '2027-01-01',
        maturityDate: '2031-12-31',
        status: 'ACTIVE',
        createdAt: '2027-01-01T00:00:00Z',
        updatedAt: '2028-02-01T00:00:00Z',
      },
    ];

    const incomeTx: Transaction[] = [
      {
        id: 'tx-inc-1',
        userId: 'u1',
        date: '2028-02-01',
        description: 'Client Retainer',
        amount: 3200.5,
        type: 'INCOME',
        category: 'Freelance',
        paymentMethod: 'Bank Transfer',
        merchant: 'Acme Corp',
        aiConfidence: 100,
        blockchainHash: 'hash',
        blockNumber: 1,
        blockchainVerified: true,
        createdAt: '2028-02-01T00:00:00Z',
        updatedAt: '2028-02-01T00:00:00Z',
      },
    ];

    const sched = buildCalendarMonthSchedule({
      month: '2028-02',
      timeZone: 'America/New_York',
      currency: 'USD',
      bills,
      subscriptions: subs,
      loans,
      transactions: incomeTx,
      now: new Date('2028-02-10T15:00:00Z'),
    });

    expect(sched.summary.recordedInflows).toBe(3200.5);
    const loanEvt = sched.events.find((e) => e.category === 'LOAN_EMI');
    expect(loanEvt?.date).toBe('2028-02-29'); // 31st clamped cleanly to leap-day Feb 29

    const ics = buildFinancialCalendarIcs({
      currency: 'USD',
      timeZone: 'America/New_York',
      month: '2028-02',
      bills,
      subscriptions: subs,
      loans,
      now: new Date('2028-02-10T15:00:00Z'),
    });

    // Verify zero hardcoded ₹ in USD export and strict <=75 octet line folding
    expect(ics).not.toContain('₹');
    for (const rawLine of ics.split('\r\n')) {
      expect(Buffer.byteLength(rawLine, 'utf8')).toBeLessThanOrEqual(75);
    }
    expect(foldIcsLine('A'.repeat(160)).split('\r\n').length).toBeGreaterThanOrEqual(3);

    // Round-trip parse and verify RFC 5545 all-day DTSTART/DTEND + VALARM + escaped text
    const parsed = parseIcsCalendar(ics);
    expect(parsed.valid).toBe(true);
    expect(parsed.timezone).toBe('America/New_York');
    expect(parsed.events).toHaveLength(3);

    const billEvent = parsed.events.find((e) => e.uid.startsWith('bill-b-1'));
    expect(billEvent).toBeDefined();
    expect(billEvent?.dtStart).toBe('20280229');
    expect(billEvent?.dtEnd).toBe('20280301'); // exclusive next day across leap-day rollover!
    expect(billEvent?.summary).toContain('Rent, Utilities; North Wing');
    expect(billEvent?.summary).toContain('$1,450.00 USD');
    expect(billEvent?.alarms).toHaveLength(1);
    expect(billEvent?.alarms[0].trigger).toBe('-P5D');

    const loanIcsEvent = parsed.events.find((e) => e.uid.startsWith('loan-l-1'));
    expect(loanIcsEvent).toBeDefined();
    expect(loanIcsEvent?.dtStart).toBe('20280229');
    expect(loanIcsEvent?.dtEnd).toBe('20280301');
    expect(loanIcsEvent?.alarms[0].trigger).toBe('-P3D');
  });
});
