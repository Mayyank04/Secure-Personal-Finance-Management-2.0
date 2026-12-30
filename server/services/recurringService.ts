import { fromMinorUnits, toMinorUnits } from '../core/money.js';
import type {
  Bill,
  BillFrequency,
  BillStatus,
  RecurringOccurrence,
  RecurringOccurrenceSourceType,
  RecurringOccurrenceStatus,
  Subscription,
  SubscriptionFrequency,
} from '../types.js';

export type AnyRecurringFrequency = BillFrequency | SubscriptionFrequency;

/**
 * Validates an IANA time zone identifier and returns 'UTC' if invalid/empty.
 */
export function normalizeTimeZone(tz?: string | null): string {
  if (!tz || typeof tz !== 'string' || !tz.trim()) return 'UTC';
  const candidate = tz.trim();
  try {
    Intl.DateTimeFormat('en-CA', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return 'UTC';
  }
}

/**
 * Resolves YYYY-MM-DD for `now` inside the specified IANA timezone.
 * Prevents UTC midnight off-by-one errors for users in IST (+05:30), PST (-08:00), etc.
 */
export function getTodayInTimeZone(timeZone: string = 'UTC', now: Date = new Date()): string {
  const safeTz = normalizeTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value || String(now.getUTCFullYear());
  const month =
    parts.find((p) => p.type === 'month')?.value || String(now.getUTCMonth() + 1).padStart(2, '0');
  const day =
    parts.find((p) => p.type === 'day')?.value || String(now.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function daysInCalendarMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function parseIsoDateParts(isoDate: string): { year: number; month: number; day: number } {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  return { year: y, month: m, day: d };
}

export function formatIsoDateParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function diffCalendarDays(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso.slice(0, 10)}T00:00:00Z`).getTime();
  const b = new Date(`${toIso.slice(0, 10)}T00:00:00Z`).getTime();
  return Math.round((b - a) / (24 * 60 * 60 * 1000));
}

export function addCalendarDays(isoDate: string, deltaDays: number): string {
  const dt = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return formatIsoDateParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/**
 * Advances a recurring schedule date cleanly while preserving anchor day across
 * short months (e.g., Jan 31 -> Feb 28 -> Mar 31 -> Apr 30) and leap years
 * (e.g., 2028-01-31 -> 2028-02-29; 2024-02-29 annual -> 2025-02-28 -> ... -> 2028-02-29).
 */
export function advanceRecurringDate(
  isoDate: string,
  frequency: AnyRecurringFrequency,
  anchorDay?: number
): string | null {
  if (frequency === 'ONE_TIME') return null;

  const { year, month, day } = parseIsoDateParts(isoDate);
  const effectiveAnchor =
    anchorDay && Number.isInteger(anchorDay) && anchorDay >= 1 && anchorDay <= 31 ? anchorDay : day;

  if (frequency === 'WEEKLY') {
    return addCalendarDays(isoDate, 7);
  }

  let targetYear = year;
  let targetMonth = month;
  if (frequency === 'MONTHLY') {
    targetMonth += 1;
  } else if (frequency === 'QUARTERLY') {
    targetMonth += 3;
  } else if (frequency === 'ANNUAL') {
    targetYear += 1;
  }

  while (targetMonth > 12) {
    targetMonth -= 12;
    targetYear += 1;
  }

  const maxDay = daysInCalendarMonth(targetYear, targetMonth);
  const clampedDay = Math.min(effectiveAnchor, maxDay);
  return formatIsoDateParts(targetYear, targetMonth, clampedDay);
}

/**
 * Evaluates a bill's status against today's date in the bill's timezone.
 */
export function computeBillStatusInTimeZone(
  dueDate: string,
  currentStatus: BillStatus,
  timeZone: string = 'UTC',
  reminderDaysBefore: number = 3,
  now: Date = new Date()
): BillStatus {
  if (currentStatus === 'PAID' || currentStatus === 'CANCELLED') return currentStatus;
  const today = getTodayInTimeZone(timeZone, now);
  const diffDays = diffCalendarDays(today, dueDate);
  if (diffDays < 0) return 'OVERDUE';
  if (diffDays <= Math.max(0, reminderDaysBefore)) return 'DUE_SOON';
  return 'UPCOMING';
}

/**
 * Exact minor-unit monthly & annual subscription cost normalization.
 */
export function computeSubscriptionBurn(
  amount: number,
  frequency: SubscriptionFrequency
): { monthlyCost: number; annualCost: number } {
  const amtMinor = toMinorUnits(Math.max(0, amount));
  let monthlyMinor = amtMinor;
  let annualMinor = amtMinor * 12;

  if (frequency === 'WEEKLY') {
    annualMinor = amtMinor * 52;
    monthlyMinor = Math.round(annualMinor / 12);
  } else if (frequency === 'QUARTERLY') {
    annualMinor = amtMinor * 4;
    monthlyMinor = Math.round(amtMinor / 3);
  } else if (frequency === 'ANNUAL') {
    annualMinor = amtMinor;
    monthlyMinor = Math.round(amtMinor / 12);
  }

  return {
    monthlyCost: fromMinorUnits(monthlyMinor),
    annualCost: fromMinorUnits(annualMinor),
  };
}

export function buildOccurrenceKey(
  sourceType: RecurringOccurrenceSourceType,
  sourceId: string,
  scheduledDate: string
): string {
  return `${sourceType}:${sourceId}:${scheduledDate.slice(0, 10)}`;
}

export interface PlannedOccurrenceCandidate {
  sourceType: RecurringOccurrenceSourceType;
  sourceId: string;
  occurrenceKey: string;
  scheduledDate: string;
  amount: number;
  status: RecurringOccurrenceStatus;
  sourceName: string;
  merchant: string;
  reminderDaysBefore: number;
}

/**
 * Generates deterministic recurring occurrence candidates across [past missed cycles .. today + horizonDays].
 * Strictly produces planned/overdue/missed obligation candidates; never fabricates completed transactions.
 */
export function planRecurringOccurrences(input: {
  bills: Bill[];
  subscriptions: Subscription[];
  timeZone?: string;
  horizonDays?: number;
  maxOccurrencesPerSeries?: number;
  now?: Date;
}): PlannedOccurrenceCandidate[] {
  const now = input.now || new Date();
  const horizonDays = Math.max(1, Math.min(180, input.horizonDays ?? 45));
  const maxPerSeries = Math.max(1, Math.min(24, input.maxOccurrencesPerSeries ?? 12));
  const candidates: PlannedOccurrenceCandidate[] = [];

  for (const bill of input.bills) {
    if (bill.status === 'CANCELLED') continue;
    const tz = normalizeTimeZone(input.timeZone || bill.timezone || 'UTC');
    const today = getTodayInTimeZone(tz, now);
    const horizonDate = addCalendarDays(today, horizonDays);
    const reminderLead = Math.max(0, bill.reminderDaysBefore ?? 3);

    // If current bill is already PAID and ONE_TIME, nothing further to plan
    if (bill.status === 'PAID' && bill.frequency === 'ONE_TIME') continue;

    const anchorDay = bill.anchorDay || parseIsoDateParts(bill.dueDate).day;
    let cursor: string | null =
      bill.status === 'PAID'
        ? advanceRecurringDate(bill.dueDate, bill.frequency, anchorDay)
        : bill.dueDate;

    let count = 0;
    while (cursor && cursor <= horizonDate && count < maxPerSeries) {
      const daysUntil = diffCalendarDays(today, cursor);
      let status: RecurringOccurrenceStatus = 'PLANNED';
      if (daysUntil < -7) {
        status = 'MISSED';
      } else if (daysUntil < 0) {
        status = 'OVERDUE';
      } else if (daysUntil <= reminderLead) {
        status = 'REMINDER_SENT';
      }

      candidates.push({
        sourceType: 'BILL',
        sourceId: bill.id,
        occurrenceKey: buildOccurrenceKey('BILL', bill.id, cursor),
        scheduledDate: cursor,
        amount: bill.amount,
        status,
        sourceName: bill.name,
        merchant: bill.merchant,
        reminderDaysBefore: reminderLead,
      });

      count += 1;
      if (bill.frequency === 'ONE_TIME') break;
      cursor = advanceRecurringDate(cursor, bill.frequency, anchorDay);
    }
  }

  for (const sub of input.subscriptions) {
    if (sub.status !== 'ACTIVE') continue;
    const tz = normalizeTimeZone(input.timeZone || sub.timezone || 'UTC');
    const today = getTodayInTimeZone(tz, now);
    const horizonDate = addCalendarDays(today, horizonDays);
    const reminderLead = Math.max(0, sub.reminderDaysBefore ?? 3);
    const baseDate = sub.nextBillingDate || sub.nextRenewalDate;
    if (!baseDate || !/^\d{4}-\d{2}-\d{2}$/.test(baseDate)) continue;

    const anchorDay = sub.anchorDay || parseIsoDateParts(baseDate).day;
    let cursor: string | null = baseDate;
    let count = 0;

    while (cursor && cursor <= horizonDate && count < maxPerSeries) {
      const daysUntil = diffCalendarDays(today, cursor);
      let status: RecurringOccurrenceStatus = 'PLANNED';
      if (daysUntil < -7) {
        status = 'MISSED';
      } else if (daysUntil < 0) {
        status = 'OVERDUE';
      } else if (daysUntil <= reminderLead) {
        status = 'REMINDER_SENT';
      }

      candidates.push({
        sourceType: 'SUBSCRIPTION',
        sourceId: sub.id,
        occurrenceKey: buildOccurrenceKey('SUBSCRIPTION', sub.id, cursor),
        scheduledDate: cursor,
        amount: sub.amount,
        status,
        sourceName: sub.name,
        merchant: sub.merchant,
        reminderDaysBefore: reminderLead,
      });

      count += 1;
      cursor = advanceRecurringDate(cursor, sub.frequency, anchorDay);
    }
  }

  return candidates.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
}

/**
 * Separates Planned / Reminder obligations strictly from Completed (settled) ledger transactions.
 */
export function summarizeRecurringOccurrences(occurrences: RecurringOccurrence[]) {
  let plannedTotalMinor = 0;
  let overdueTotalMinor = 0;
  let settledTotalMinor = 0;
  let plannedCount = 0;
  let reminderCount = 0;
  let overdueCount = 0;
  let missedCount = 0;
  let settledCount = 0;

  for (const occ of occurrences) {
    const amtMinor = toMinorUnits(Math.max(0, occ.amount));
    if (occ.status === 'PAID' && occ.linkedTransactionId) {
      settledCount += 1;
      settledTotalMinor += amtMinor;
    } else if (occ.status === 'OVERDUE') {
      overdueCount += 1;
      overdueTotalMinor += amtMinor;
      plannedTotalMinor += amtMinor;
    } else if (occ.status === 'MISSED') {
      missedCount += 1;
      overdueTotalMinor += amtMinor;
      plannedTotalMinor += amtMinor;
    } else if (occ.status === 'REMINDER_SENT') {
      reminderCount += 1;
      plannedCount += 1;
      plannedTotalMinor += amtMinor;
    } else if (occ.status === 'PLANNED') {
      plannedCount += 1;
      plannedTotalMinor += amtMinor;
    }
  }

  return {
    plannedObligationsTotal: fromMinorUnits(plannedTotalMinor),
    overdueOrMissedTotal: fromMinorUnits(overdueTotalMinor),
    settledTransactionsTotal: fromMinorUnits(settledTotalMinor),
    plannedCount,
    reminderCount,
    overdueCount,
    missedCount,
    settledCount,
    accountingSeparationNote:
      'Planned reminders and upcoming bills are forecast obligations only; account balances and Dashboard spending update strictly when an obligation is settled as a real transaction.',
  };
}
