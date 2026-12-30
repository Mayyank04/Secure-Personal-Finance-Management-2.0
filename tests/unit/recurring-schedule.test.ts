import { describe, it, expect } from 'vitest';
import {
  advanceRecurringDate,
  computeBillStatusInTimeZone,
  computeSubscriptionBurn,
  getTodayInTimeZone,
  planRecurringOccurrences,
  summarizeRecurringOccurrences,
} from '../../server/services/recurringService.js';
import type { Bill, RecurringOccurrence, Subscription } from '../../server/types.js';

describe('Phase 12 — Durable Recurring Schedules, Time Zones, Month-End & Leap Years', () => {
  it('preserves billing anchor day across month-ends and leap years cleanly', () => {
    // Non-leap year 2026: Jan 31 -> Feb 28 -> Mar 31 -> Apr 30 -> May 31
    expect(advanceRecurringDate('2026-01-31', 'MONTHLY', 31)).toBe('2026-02-28');
    expect(advanceRecurringDate('2026-02-28', 'MONTHLY', 31)).toBe('2026-03-31');
    expect(advanceRecurringDate('2026-03-31', 'MONTHLY', 31)).toBe('2026-04-30');
    expect(advanceRecurringDate('2026-04-30', 'MONTHLY', 31)).toBe('2026-05-31');

    // Leap year 2028: Jan 31 -> Feb 29 -> Mar 31
    expect(advanceRecurringDate('2028-01-31', 'MONTHLY', 31)).toBe('2028-02-29');
    expect(advanceRecurringDate('2028-02-29', 'MONTHLY', 31)).toBe('2028-03-31');

    // Annual leap-day schedule: 2024-02-29 -> 2025-02-28 ... 2027-02-28 -> 2028-02-29
    expect(advanceRecurringDate('2024-02-29', 'ANNUAL', 29)).toBe('2025-02-28');
    expect(advanceRecurringDate('2027-02-28', 'ANNUAL', 29)).toBe('2028-02-29');

    // Weekly & Quarterly & ONE_TIME
    expect(advanceRecurringDate('2026-12-28', 'WEEKLY')).toBe('2027-01-04');
    expect(advanceRecurringDate('2026-11-30', 'QUARTERLY', 30)).toBe('2027-02-28');
    expect(advanceRecurringDate('2026-12-15', 'ONE_TIME')).toBeNull();
  });

  it('resolves timezone-sensitive dates and bill overdue/due-soon statuses accurately', () => {
    // 2026-12-31T21:00:00Z is ALREADY 2027-01-01 in Asia/Kolkata (+05:30), but still 2026-12-31 in America/Los_Angeles (-08:00)
    const instant = new Date('2026-12-31T21:00:00.000Z');
    expect(getTodayInTimeZone('Asia/Kolkata', instant)).toBe('2027-01-01');
    expect(getTodayInTimeZone('America/Los_Angeles', instant)).toBe('2026-12-31');
    expect(getTodayInTimeZone('Invalid/Zone', instant)).toBe('2026-12-31'); // Safe UTC fallback

    // A bill due 2026-12-31 is OVERDUE in Kolkata (Jan 1) and DUE_SOON in Los Angeles (Dec 31)
    expect(computeBillStatusInTimeZone('2026-12-31', 'UPCOMING', 'Asia/Kolkata', 3, instant)).toBe(
      'OVERDUE'
    );
    expect(
      computeBillStatusInTimeZone('2026-12-31', 'UPCOMING', 'America/Los_Angeles', 3, instant)
    ).toBe('DUE_SOON');
  });

  it('normalizes subscription burn in exact minor units and plans missed/overdue/reminder occurrences cleanly', () => {
    expect(computeSubscriptionBurn(120, 'ANNUAL')).toEqual({ monthlyCost: 10, annualCost: 120 });
    expect(computeSubscriptionBurn(90, 'QUARTERLY')).toEqual({ monthlyCost: 30, annualCost: 360 });
    expect(computeSubscriptionBurn(10, 'WEEKLY')).toEqual({ monthlyCost: 43.33, annualCost: 520 });

    const bills: Bill[] = [
      {
        id: 'bill-missed',
        userId: 'usr-1',
        name: 'Electric Utility',
        merchant: 'GridCo',
        amount: 85,
        category: 'Utilities',
        dueDate: '2026-11-10', // >7 days past 2026-12-01 -> MISSED
        frequency: 'MONTHLY',
        anchorDay: 10,
        timezone: 'UTC',
        reminderDaysBefore: 3,
        status: 'UPCOMING',
        createdAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
      },
    ];
    const subs: Subscription[] = [
      {
        id: 'sub-1',
        userId: 'usr-1',
        name: 'Cloud Storage',
        merchant: 'CloudCo',
        category: 'Subscriptions',
        amount: 15,
        frequency: 'MONTHLY',
        anchorDay: 3,
        timezone: 'UTC',
        reminderDaysBefore: 3,
        nextBillingDate: '2026-12-03', // 2 days from 2026-12-01 -> REMINDER_SENT
        monthlyCost: 15,
        annualCost: 180,
        status: 'ACTIVE',
        createdAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
      },
    ];

    const planned = planRecurringOccurrences({
      bills,
      subscriptions: subs,
      timeZone: 'UTC',
      horizonDays: 35,
      now: new Date('2026-12-01T12:00:00Z'),
    });

    const missedOcc = planned.find((p) => p.occurrenceKey === 'BILL:bill-missed:2026-11-10');
    const decBillOcc = planned.find((p) => p.occurrenceKey === 'BILL:bill-missed:2026-12-10');
    const reminderSubOcc = planned.find((p) => p.occurrenceKey === 'SUBSCRIPTION:sub-1:2026-12-03');

    expect(missedOcc?.status).toBe('MISSED');
    expect(decBillOcc?.status).toBe('PLANNED');
    expect(reminderSubOcc?.status).toBe('REMINDER_SENT');

    // Planned vs Settled summary separates unpaid reminders from linked completed transactions
    const sampleOccurrences: RecurringOccurrence[] = [
      {
        id: 'o1',
        userId: 'usr-1',
        sourceType: 'BILL',
        sourceId: 'bill-missed',
        occurrenceKey: 'BILL:bill-missed:2026-11-10',
        scheduledDate: '2026-11-10',
        amount: 85,
        status: 'MISSED',
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'o2',
        userId: 'usr-1',
        sourceType: 'SUBSCRIPTION',
        sourceId: 'sub-1',
        occurrenceKey: 'SUBSCRIPTION:sub-1:2026-11-03',
        scheduledDate: '2026-11-03',
        amount: 15,
        status: 'PAID',
        linkedTransactionId: 'tx-settled-1',
        settledAt: '2026-11-03T10:00:00Z',
        createdAt: '',
        updatedAt: '',
      },
    ];
    const summary = summarizeRecurringOccurrences(sampleOccurrences);
    expect(summary.overdueOrMissedTotal).toBe(85);
    expect(summary.settledTransactionsTotal).toBe(15);
    expect(summary.settledCount).toBe(1);
    expect(summary.missedCount).toBe(1);
  });
});
