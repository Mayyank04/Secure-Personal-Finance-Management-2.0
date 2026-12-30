import { fromMinorUnits, toMinorUnits } from '../core/money.js';
import { formatCurrencyAmount } from '../currencyService.js';
import {
  addCalendarDays,
  advanceRecurringDate,
  daysInCalendarMonth,
  diffCalendarDays,
  formatIsoDateParts,
  getTodayInTimeZone,
  parseIsoDateParts,
} from './recurringService.js';
import type { Bill, Loan, RecurringOccurrence, Subscription, Transaction } from '../types.js';

export type CalendarEventCategory = 'BILL' | 'SUBSCRIPTION' | 'LOAN_EMI' | 'INCOME';
export type CalendarEventStatus =
  'OVERDUE' | 'DUE_SOON' | 'UPCOMING' | 'PAID' | 'COMPLETED' | 'SKIPPED' | 'CANCELLED';

export interface FinancialCalendarEvent {
  id: string;
  title: string;
  category: CalendarEventCategory;
  amount: number;
  currency: string;
  date: string; // YYYY-MM-DD (all-day local financial date)
  status: CalendarEventStatus;
  entityId: string;
  merchant?: string;
  accountId?: string;
  accountName?: string;
  frequency?: string;
  notes?: string;
  reminderDaysBefore: number;
  reminderDate: string; // YYYY-MM-DD
  isReminderActive: boolean;
  daysUntilDue: number;
  isCarryOverOverdue?: boolean;
}

export interface CalendarMonthSummary {
  totalEvents: number;
  totalPayable: number;
  paidAmount: number;
  recordedInflows: number;
  overdueCount: number;
  dueSoonCount: number;
  upcomingCount: number;
  paidCount: number;
  reminderCount: number;
}

export interface CalendarMonthResponse {
  month: string;
  monthLabel: string;
  timezone: string;
  today: string;
  currency: string;
  daysInMonth: number;
  firstWeekdayMondayIndex: number; // 0 = Mon .. 6 = Sun
  prevMonth: string;
  nextMonth: string;
  events: FinancialCalendarEvent[];
  upcomingReminders: FinancialCalendarEvent[];
  summary: CalendarMonthSummary;
}

export class CalendarServiceError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'CalendarServiceError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function assertValidTimeZone(tz?: string | null): string {
  if (tz === undefined || tz === null || String(tz).trim() === '') {
    return 'UTC';
  }
  const candidate = String(tz).trim();
  try {
    Intl.DateTimeFormat('en-CA', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    throw new CalendarServiceError(
      'INVALID_TIMEZONE',
      400,
      `Invalid IANA time zone "${candidate}". Example valid values: UTC, Asia/Kolkata, America/New_York, Europe/London.`
    );
  }
}

export function assertValidMonth(
  month?: string | null,
  fallbackTimeZone = 'UTC',
  now = new Date()
): string {
  if (!month || String(month).trim() === '') {
    return getTodayInTimeZone(fallbackTimeZone, now).slice(0, 7);
  }
  const trimmed = String(month).trim();
  const match = /^(\d{4})-(\d{2})$/.exec(trimmed);
  if (!match) {
    throw new CalendarServiceError(
      'INVALID_MONTH',
      400,
      'Invalid month parameter. Expected YYYY-MM format (e.g., 2026-08).'
    );
  }
  const year = Number(match[1]);
  const monthNum = Number(match[2]);
  if (year < 1970 || year > 2100 || monthNum < 1 || monthNum > 12) {
    throw new CalendarServiceError(
      'INVALID_MONTH',
      400,
      'Month parameter out of supported range (1970-01 through 2100-12).'
    );
  }
  return trimmed;
}

export function shiftYearMonth(month: string, deltaMonths: number): string {
  const [y, m] = month.split('-').map(Number);
  const totalMonths = y * 12 + (m - 1) + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth).padStart(2, '0')}`;
}

export function getMonthGridMetadata(month: string, timeZone: string, now: Date = new Date()) {
  const [year, monthNum] = month.split('-').map(Number);
  const daysInMonth = daysInCalendarMonth(year, monthNum);
  const firstDateUtc = new Date(Date.UTC(year, monthNum - 1, 1));
  const jsSundayBased = firstDateUtc.getUTCDay(); // 0 = Sun, 1 = Mon .. 6 = Sat
  const firstWeekdayMondayIndex = (jsSundayBased + 6) % 7; // 0 = Mon .. 6 = Sun
  const monthLabel = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(firstDateUtc);
  const today = getTodayInTimeZone(timeZone, now);

  return {
    year,
    monthNum,
    daysInMonth,
    firstWeekdayMondayIndex,
    monthLabel,
    prevMonth: shiftYearMonth(month, -1),
    nextMonth: shiftYearMonth(month, 1),
    today,
  };
}

function classifyObligationStatus(
  dueDate: string,
  today: string,
  reminderDaysBefore: number,
  explicitStatus?: string
): CalendarEventStatus {
  const upper = String(explicitStatus || '').toUpperCase();
  if (upper === 'PAID' || upper === 'COMPLETED') return 'PAID';
  if (upper === 'SKIPPED') return 'SKIPPED';
  if (upper === 'CANCELLED') return 'CANCELLED';

  const daysUntil = diffCalendarDays(today, dueDate);
  if (daysUntil < 0) return 'OVERDUE';
  if (daysUntil <= Math.max(0, reminderDaysBefore)) return 'DUE_SOON';
  return 'UPCOMING';
}

function extractLoanDueDay(dueDateStr: string): number {
  const trimmed = String(dueDateStr || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const { day } = parseIsoDateParts(trimmed);
    if (day >= 1 && day <= 31) return day;
  }
  const match = trimmed.match(/\b(3[01]|[12]\d|[1-9])(?:st|nd|rd|th)?\b/i);
  return match ? parseInt(match[1], 10) : 5;
}

/**
 * Generates all occurrence dates for a recurring item that land inside `targetMonth` (YYYY-MM).
 */
export function expandDatesInMonth(
  seedIsoDate: string,
  frequency: Bill['frequency'] | Subscription['frequency'],
  targetMonth: string,
  anchorDay?: number
): string[] {
  if (!/^\d{4}-\d{2}-\d{2}/.test(seedIsoDate)) return [];
  const startDate = seedIsoDate.slice(0, 10);
  const [targetYear, targetMonthNum] = targetMonth.split('-').map(Number);
  const monthStart = `${targetMonth}-01`;
  const monthEnd = formatIsoDateParts(
    targetYear,
    targetMonthNum,
    daysInCalendarMonth(targetYear, targetMonthNum)
  );

  if (frequency === 'ONE_TIME') {
    return startDate >= monthStart && startDate <= monthEnd ? [startDate] : [];
  }

  const dates: string[] = [];
  const effectiveAnchor = anchorDay ?? parseIsoDateParts(startDate).day;

  // If seed is after target month end, do not project backwards into the past before start
  if (startDate > monthEnd) return [];

  let cursor: string | null = startDate;
  let guard = 0;
  while (cursor && cursor <= monthEnd && guard < 120) {
    if (cursor >= monthStart && cursor <= monthEnd) {
      dates.push(cursor);
    }
    cursor = advanceRecurringDate(cursor, frequency, effectiveAnchor);
    guard += 1;
  }

  return dates;
}

export function buildCalendarMonthSchedule(params: {
  month: string;
  timeZone: string;
  currency: string;
  bills: Bill[];
  subscriptions: Subscription[];
  loans: Loan[];
  occurrences?: RecurringOccurrence[];
  transactions?: Transaction[];
  accountNameById?: Map<string, string>;
  now?: Date;
}): CalendarMonthResponse {
  const safeTz = assertValidTimeZone(params.timeZone);
  const now = params.now ?? new Date();
  const safeMonth = assertValidMonth(params.month, safeTz, now);
  const meta = getMonthGridMetadata(safeMonth, safeTz, now);
  const monthStart = `${safeMonth}-01`;
  const monthEnd = formatIsoDateParts(meta.year, meta.monthNum, meta.daysInMonth);
  const isCurrentMonth = safeMonth === meta.today.slice(0, 7);

  // Index persisted Phase 12 recurring occurrences by sourceType:sourceId:scheduledDate
  const occStatusMap = new Map<string, RecurringOccurrence>();
  for (const occ of params.occurrences || []) {
    occStatusMap.set(`${occ.sourceType}:${occ.sourceId}:${occ.scheduledDate.slice(0, 10)}`, occ);
  }

  const events: FinancialCalendarEvent[] = [];
  const seenKeys = new Set<string>();

  const pushEvent = (evt: FinancialCalendarEvent, dedupeKey: string) => {
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    events.push(evt);
  };

  // 1. Bills (projected in requested month + overdue carry-overs when viewing current month)
  for (const b of params.bills) {
    if (b.status === 'CANCELLED') continue;
    const reminderDays = b.reminderDaysBefore ?? 3;
    const dates = expandDatesInMonth(b.dueDate, b.frequency, safeMonth, b.anchorDay);

    // Carry over unpaid past-due bill into current month view so overdue obligations stay visible
    if (
      isCurrentMonth &&
      b.status !== 'PAID' &&
      b.dueDate.slice(0, 10) < monthStart &&
      !dates.includes(b.dueDate.slice(0, 10))
    ) {
      dates.unshift(b.dueDate.slice(0, 10));
    }

    for (const date of dates) {
      const occ = occStatusMap.get(`BILL:${b.id}:${date}`);
      const isSeedDate = date === b.dueDate.slice(0, 10);
      const explicitStatus = occ
        ? occ.status
        : isSeedDate && b.status === 'PAID'
          ? 'PAID'
          : undefined;
      const status = classifyObligationStatus(date, meta.today, reminderDays, explicitStatus);
      const reminderDate = addCalendarDays(date, -reminderDays);
      const daysUntilDue = diffCalendarDays(meta.today, date);
      const isReminderActive =
        status !== 'PAID' &&
        status !== 'SKIPPED' &&
        status !== 'CANCELLED' &&
        meta.today >= reminderDate &&
        daysUntilDue <= reminderDays;

      pushEvent(
        {
          id: `evt-bill-${b.id}-${date}`,
          title: `${b.name} (Bill Due)`,
          category: 'BILL',
          amount: Number(occ?.amount ?? b.amount),
          currency: params.currency,
          date,
          status,
          entityId: b.id,
          merchant: b.merchant,
          accountId: b.accountId,
          accountName: b.accountId ? params.accountNameById?.get(b.accountId) : b.accountName,
          frequency: b.frequency,
          notes: b.notes || `${b.merchant} • ${b.category}`,
          reminderDaysBefore: reminderDays,
          reminderDate,
          isReminderActive,
          daysUntilDue,
          isCarryOverOverdue: date < monthStart,
        },
        `BILL:${b.id}:${date}`
      );
    }
  }

  // 2. Subscriptions
  for (const s of params.subscriptions) {
    if (s.status === 'CANCELLED') continue;
    const reminderDays = s.reminderDaysBefore ?? 3;
    const renewalSeed = s.nextBillingDate || s.nextRenewalDate || '';
    const dates = expandDatesInMonth(renewalSeed, s.frequency, safeMonth, s.anchorDay);

    for (const date of dates) {
      const occ = occStatusMap.get(`SUBSCRIPTION:${s.id}:${date}`);
      const explicitStatus = occ ? occ.status : s.status === 'PAUSED' ? 'SKIPPED' : undefined;
      const status = classifyObligationStatus(date, meta.today, reminderDays, explicitStatus);
      const reminderDate = addCalendarDays(date, -reminderDays);
      const daysUntilDue = diffCalendarDays(meta.today, date);
      const isReminderActive =
        status !== 'PAID' &&
        status !== 'SKIPPED' &&
        status !== 'CANCELLED' &&
        meta.today >= reminderDate &&
        daysUntilDue <= reminderDays;

      pushEvent(
        {
          id: `evt-sub-${s.id}-${date}`,
          title: `${s.name} (Renewal)`,
          category: 'SUBSCRIPTION',
          amount: Number(occ?.amount ?? s.amount),
          currency: params.currency,
          date,
          status,
          entityId: s.id,
          merchant: s.merchant,
          accountId: s.accountId,
          accountName: s.accountId ? params.accountNameById?.get(s.accountId) : s.accountName,
          frequency: s.frequency,
          notes: s.notes || `${s.merchant} • ${s.frequency}`,
          reminderDaysBefore: reminderDays,
          reminderDate,
          isReminderActive,
          daysUntilDue,
        },
        `SUBSCRIPTION:${s.id}:${date}`
      );
    }
  }

  // 3. Active Loans (EMI schedule with safe anchor-day clamping for Feb/30-day months)
  for (const l of params.loans) {
    if (l.status !== 'ACTIVE' || l.outstandingBalance <= 0) continue;
    if (l.startDate && l.startDate.slice(0, 7) > safeMonth) continue;
    if (l.maturityDate && l.maturityDate.slice(0, 7) < safeMonth) continue;

    const rawDay = extractLoanDueDay(l.dueDate);
    const clampedDay = Math.min(rawDay, meta.daysInMonth);
    const loanDueDate = formatIsoDateParts(meta.year, meta.monthNum, clampedDay);
    const reminderDays = 3;
    const status = classifyObligationStatus(loanDueDate, meta.today, reminderDays);
    const reminderDate = addCalendarDays(loanDueDate, -reminderDays);
    const daysUntilDue = diffCalendarDays(meta.today, loanDueDate);
    const isReminderActive = meta.today >= reminderDate && daysUntilDue <= reminderDays;

    pushEvent(
      {
        id: `evt-loan-${l.id}-${loanDueDate}`,
        title: `${l.loanName} (Loan EMI)`,
        category: 'LOAN_EMI',
        amount: Number(l.emi),
        currency: params.currency,
        date: loanDueDate,
        status,
        entityId: l.id,
        merchant: l.lender,
        frequency: 'MONTHLY',
        notes: `${l.lender} • ${l.interestRate}% APR (${l.rateType || 'FIXED'})`,
        reminderDaysBefore: reminderDays,
        reminderDate,
        isReminderActive,
        daysUntilDue,
      },
      `LOAN_EMI:${l.id}:${loanDueDate}`
    );
  }

  // 4. Real Recorded Income Transactions in the requested month (NEVER fabricated!)
  let recordedInflowsMinor = 0;
  for (const tx of params.transactions || []) {
    if (tx.isReversed) continue;
    if (tx.type !== 'INCOME') continue;
    const txDate = tx.date.slice(0, 10);
    if (txDate < monthStart || txDate > monthEnd) continue;

    recordedInflowsMinor += toMinorUnits(tx.amount);
    pushEvent(
      {
        id: `evt-inc-${tx.id}`,
        title: tx.description || tx.merchant || 'Recorded Income',
        category: 'INCOME',
        amount: Number(tx.amount),
        currency: params.currency,
        date: txDate,
        status: 'COMPLETED',
        entityId: tx.id,
        merchant: tx.merchant,
        accountId: tx.accountId,
        accountName: tx.accountId ? params.accountNameById?.get(tx.accountId) : tx.accountName,
        notes: `${tx.category} • ${tx.paymentMethod}`,
        reminderDaysBefore: 0,
        reminderDate: txDate,
        isReminderActive: false,
        daysUntilDue: diffCalendarDays(meta.today, txDate),
      },
      `INCOME:${tx.id}`
    );
  }

  events.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    return a.title.localeCompare(b.title);
  });

  let totalPayableMinor = 0;
  let paidAmountMinor = 0;
  let overdueCount = 0;
  let dueSoonCount = 0;
  let upcomingCount = 0;
  let paidCount = 0;

  for (const evt of events) {
    if (evt.category === 'INCOME') continue;
    if (evt.status === 'PAID' || evt.status === 'COMPLETED') {
      paidAmountMinor += toMinorUnits(evt.amount);
      paidCount += 1;
    } else if (evt.status !== 'CANCELLED' && evt.status !== 'SKIPPED') {
      totalPayableMinor += toMinorUnits(evt.amount);
      if (evt.status === 'OVERDUE') overdueCount += 1;
      else if (evt.status === 'DUE_SOON') dueSoonCount += 1;
      else upcomingCount += 1;
    }
  }

  const upcomingReminders = events.filter((e) => e.isReminderActive);

  return {
    month: safeMonth,
    monthLabel: meta.monthLabel,
    timezone: safeTz,
    today: meta.today,
    currency: params.currency,
    daysInMonth: meta.daysInMonth,
    firstWeekdayMondayIndex: meta.firstWeekdayMondayIndex,
    prevMonth: meta.prevMonth,
    nextMonth: meta.nextMonth,
    events,
    upcomingReminders,
    summary: {
      totalEvents: events.length,
      totalPayable: fromMinorUnits(totalPayableMinor),
      paidAmount: fromMinorUnits(paidAmountMinor),
      recordedInflows: fromMinorUnits(recordedInflowsMinor),
      overdueCount,
      dueSoonCount,
      upcomingCount,
      paidCount,
      reminderCount: upcomingReminders.length,
    },
  };
}

/**
 * Escapes RFC 5545 TEXT property values (\, ;, ,, newlines).
 */
export function escapeIcsText(value: string): string {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * Folds an iCalendar content line so no line exceeds 75 UTF-8 octets (RFC 5545 §3.1).
 */
export function foldIcsLine(line: string): string {
  const maxBytes = 75;
  if (Buffer.byteLength(line, 'utf8') <= maxBytes) return line;

  const chunks: string[] = [];
  let current = '';
  let currentLimit = maxBytes;

  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (Buffer.byteLength(current, 'utf8') + chBytes > currentLimit) {
      chunks.push(current);
      current = ch;
      currentLimit = maxBytes - 1; // Leading space occupies 1 octet on continuation lines
    } else {
      current += ch;
    }
  }
  if (current) chunks.push(current);
  return chunks.join('\r\n ');
}

function formatIcsUtcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
}

function toIcsDateValue(isoDate: string): string {
  return isoDate.slice(0, 10).replace(/-/g, '');
}

/**
 * Generates a strict RFC 5545 iCalendar (.ics) document with all-day VALUE=DATE events,
 * exclusive DTEND (+1 day) for timezone-safe display across clients, and VALARM reminders.
 */
export function buildFinancialCalendarIcs(params: {
  currency: string;
  timeZone: string;
  month?: string;
  bills: Bill[];
  subscriptions: Subscription[];
  loans: Loan[];
  now?: Date;
}): string {
  const safeTz = assertValidTimeZone(params.timeZone);
  const now = params.now ?? new Date();
  const dtStamp = formatIcsUtcStamp(now);
  const targetMonth = params.month ? assertValidMonth(params.month, safeTz, now) : undefined;

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CipherLedger AI//Financial Calendar 3.0//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText('CipherLedger Financial Schedule')}`,
    `X-WR-TIMEZONE:${escapeIcsText(safeTz)}`,
  ];

  const emitAllDayEvent = (item: {
    uid: string;
    date: string;
    summary: string;
    description: string;
    category: string;
    status: 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';
    reminderDaysBefore: number;
    includeAlarm: boolean;
  }) => {
    const dtStart = toIcsDateValue(item.date);
    const dtEnd = toIcsDateValue(addCalendarDays(item.date, 1));
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${item.uid}`);
    lines.push(`DTSTAMP:${dtStamp}`);
    lines.push(`DTSTART;VALUE=DATE:${dtStart}`);
    lines.push(`DTEND;VALUE=DATE:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcsText(item.summary)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(item.description)}`);
    lines.push(`CATEGORIES:${escapeIcsText(item.category)}`);
    lines.push(`STATUS:${item.status}`);
    lines.push('TRANSP:TRANSPARENT');
    if (item.includeAlarm && item.reminderDaysBefore > 0) {
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`TRIGGER:-P${item.reminderDaysBefore}D`);
      lines.push(`DESCRIPTION:${escapeIcsText(`Reminder: ${item.summary}`)}`);
      lines.push('END:VALARM');
    }
    lines.push('END:VEVENT');
  };

  // 1. Bills
  for (const b of params.bills) {
    if (b.status === 'CANCELLED') continue;
    const dates = targetMonth
      ? expandDatesInMonth(b.dueDate, b.frequency, targetMonth, b.anchorDay)
      : [b.dueDate.slice(0, 10)];

    for (const date of dates) {
      const formattedAmt = formatCurrencyAmount(b.amount, params.currency);
      emitAllDayEvent({
        uid: `bill-${b.id}-${date}@cipherledger.ai`,
        date,
        summary: `Bill Due: ${b.name} (${formattedAmt})`,
        description: `Amount: ${formattedAmt}\nMerchant: ${b.merchant}\nCategory: ${b.category}\nFrequency: ${b.frequency}\nStatus: ${b.status}${b.notes ? `\nNotes: ${b.notes}` : ''}`,
        category: 'BILL',
        status: b.status === 'PAID' ? 'CONFIRMED' : 'CONFIRMED',
        reminderDaysBefore: b.reminderDaysBefore ?? 3,
        includeAlarm: b.status !== 'PAID',
      });
    }
  }

  // 2. Subscriptions
  for (const s of params.subscriptions) {
    if (s.status === 'CANCELLED') continue;
    const seed = s.nextBillingDate || s.nextRenewalDate || '';
    if (!/^\d{4}-\d{2}-\d{2}/.test(seed)) continue;
    const dates = targetMonth
      ? expandDatesInMonth(seed, s.frequency, targetMonth, s.anchorDay)
      : [seed.slice(0, 10)];

    for (const date of dates) {
      const formattedAmt = formatCurrencyAmount(s.amount, params.currency);
      emitAllDayEvent({
        uid: `sub-${s.id}-${date}@cipherledger.ai`,
        date,
        summary: `Subscription Renewal: ${s.name} (${formattedAmt})`,
        description: `Amount: ${formattedAmt}\nMerchant: ${s.merchant}\nFrequency: ${s.frequency}\nStatus: ${s.status}${s.notes ? `\nNotes: ${s.notes}` : ''}`,
        category: 'SUBSCRIPTION',
        status: s.status === 'PAUSED' ? 'TENTATIVE' : 'CONFIRMED',
        reminderDaysBefore: s.reminderDaysBefore ?? 3,
        includeAlarm: s.status === 'ACTIVE',
      });
    }
  }

  // 3. Active Loan EMIs
  const effectiveLoanMonth = targetMonth || getTodayInTimeZone(safeTz, now).slice(0, 7);
  const [loanYear, loanMonthNum] = effectiveLoanMonth.split('-').map(Number);
  const loanMonthDays = daysInCalendarMonth(loanYear, loanMonthNum);

  for (const l of params.loans) {
    if (l.status !== 'ACTIVE' || l.outstandingBalance <= 0) continue;
    if (l.startDate && l.startDate.slice(0, 7) > effectiveLoanMonth) continue;
    if (l.maturityDate && l.maturityDate.slice(0, 7) < effectiveLoanMonth) continue;

    const clampedDay = Math.min(extractLoanDueDay(l.dueDate), loanMonthDays);
    const loanDate = formatIsoDateParts(loanYear, loanMonthNum, clampedDay);
    const formattedEmi = formatCurrencyAmount(l.emi, params.currency);

    emitAllDayEvent({
      uid: `loan-${l.id}-${loanDate}@cipherledger.ai`,
      date: loanDate,
      summary: `Loan EMI: ${l.loanName} (${formattedEmi})`,
      description: `EMI: ${formattedEmi}\nLender: ${l.lender}\nAPR: ${l.interestRate}% (${l.rateType || 'FIXED'})\nRemaining Balance: ${formatCurrencyAmount(l.outstandingBalance, params.currency)}`,
      category: 'LOAN_EMI',
      status: 'CONFIRMED',
      reminderDaysBefore: 3,
      includeAlarm: true,
    });
  }

  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

export interface ParsedIcsEvent {
  uid: string;
  dtStart: string;
  dtEnd: string;
  summary: string;
  description: string;
  categories?: string;
  status?: string;
  alarms: Array<{ action: string; trigger: string; description: string }>;
}

/**
 * Unfolds and parses an RFC 5545 iCalendar string for validation and import verification.
 */
export function parseIcsCalendar(icsText: string): {
  valid: boolean;
  version?: string;
  timezone?: string;
  events: ParsedIcsEvent[];
} {
  // RFC 5545 §3.1 unfolding: CRLF followed by single linear whitespace (space or tab)
  const unfolded = icsText.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const rawLines = unfolded.split(/\r?\n/).filter((l) => l.length > 0);

  if (rawLines[0] !== 'BEGIN:VCALENDAR' || rawLines[rawLines.length - 1] !== 'END:VCALENDAR') {
    return { valid: false, events: [] };
  }

  const unescape = (val: string) =>
    val.replace(/\\n/g, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');

  let version: string | undefined;
  let timezone: string | undefined;
  const events: ParsedIcsEvent[] = [];
  let currentEvent: ParsedIcsEvent | null = null;
  let currentAlarm: { action: string; trigger: string; description: string } | null = null;

  for (const line of rawLines) {
    if (line === 'BEGIN:VEVENT') {
      currentEvent = { uid: '', dtStart: '', dtEnd: '', summary: '', description: '', alarms: [] };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (currentEvent) events.push(currentEvent);
      currentEvent = null;
      continue;
    }
    if (line === 'BEGIN:VALARM') {
      currentAlarm = { action: '', trigger: '', description: '' };
      continue;
    }
    if (line === 'END:VALARM') {
      if (currentEvent && currentAlarm) currentEvent.alarms.push(currentAlarm);
      currentAlarm = null;
      continue;
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx);
    const value = line.slice(colonIdx + 1);

    if (!currentEvent) {
      if (key === 'VERSION') version = value;
      if (key === 'X-WR-TIMEZONE') timezone = unescape(value);
      continue;
    }

    if (currentAlarm) {
      if (key === 'ACTION') currentAlarm.action = value;
      else if (key === 'TRIGGER') currentAlarm.trigger = value;
      else if (key === 'DESCRIPTION') currentAlarm.description = unescape(value);
      continue;
    }

    if (key === 'UID') currentEvent.uid = value;
    else if (key === 'DTSTART;VALUE=DATE' || key === 'DTSTART') currentEvent.dtStart = value;
    else if (key === 'DTEND;VALUE=DATE' || key === 'DTEND') currentEvent.dtEnd = value;
    else if (key === 'SUMMARY') currentEvent.summary = unescape(value);
    else if (key === 'DESCRIPTION') currentEvent.description = unescape(value);
    else if (key === 'CATEGORIES') currentEvent.categories = unescape(value);
    else if (key === 'STATUS') currentEvent.status = value;
  }

  return { valid: version === '2.0', version, timezone, events };
}
