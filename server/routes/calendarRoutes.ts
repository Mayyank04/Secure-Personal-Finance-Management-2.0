import { Router, Request, Response } from 'express';
import { getDatabaseAdapter } from '../db/index.js';
import { sendError } from '../apiResponse.js';
import { createRequestLogger } from '../core/logger.js';
import {
  assertValidMonth,
  assertValidTimeZone,
  buildCalendarMonthSchedule,
  buildFinancialCalendarIcs,
  CalendarServiceError,
} from '../services/calendarService.js';
import type { Bill, BillFrequency, BillStatus, Subscription, TransactionCategory } from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
}

export const calendarRouter = Router();

function mapBillRow(r: Record<string, unknown>): Bill {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    accountId: r.account_id ? String(r.account_id) : undefined,
    name: String(r.name),
    merchant: String(r.merchant),
    amount: Number(r.amount || 0),
    category: String(r.category || 'Utilities') as TransactionCategory,
    dueDate: String(r.due_date),
    frequency: (String(r.frequency || 'MONTHLY') as BillFrequency) || 'MONTHLY',
    anchorDay:
      r.anchor_day !== null && r.anchor_day !== undefined ? Number(r.anchor_day) : undefined,
    timezone: r.timezone ? String(r.timezone) : 'UTC',
    reminderDaysBefore:
      r.reminder_days_before !== null && r.reminder_days_before !== undefined
        ? Number(r.reminder_days_before)
        : 3,
    autoPaid: Boolean(r.auto_paid),
    status: String(r.status || 'UPCOMING') as BillStatus,
    linkedTransactionId: r.linked_transaction_id ? String(r.linked_transaction_id) : undefined,
    notes: r.notes ? String(r.notes) : undefined,
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

function mapSubRow(r: Record<string, unknown>): Subscription {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    accountId: r.account_id ? String(r.account_id) : undefined,
    name: String(r.name),
    merchant: String(r.merchant),
    amount: Number(r.amount || 0),
    frequency: String(r.frequency || 'MONTHLY') as Subscription['frequency'],
    anchorDay:
      r.anchor_day !== null && r.anchor_day !== undefined ? Number(r.anchor_day) : undefined,
    timezone: r.timezone ? String(r.timezone) : 'UTC',
    reminderDaysBefore:
      r.reminder_days_before !== null && r.reminder_days_before !== undefined
        ? Number(r.reminder_days_before)
        : 3,
    category: String(r.category || 'Subscriptions') as TransactionCategory,
    nextBillingDate: String(r.next_renewal_date || ''),
    nextRenewalDate: String(r.next_renewal_date || ''),
    monthlyCost: Number(r.amount || 0),
    annualCost: Number(r.amount || 0) * 12,
    previousAmount:
      r.previous_amount !== null && r.previous_amount !== undefined
        ? Number(r.previous_amount)
        : undefined,
    priceChangeDetected: Boolean(r.price_change_detected),
    status: String(r.status || 'ACTIVE') as Subscription['status'],
    linkedTransactionId: r.linked_transaction_id ? String(r.linked_transaction_id) : undefined,
    notes: r.notes ? String(r.notes) : undefined,
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

async function loadAuthoritativeCalendarEntities(userId: string) {
  const adapter = getDatabaseAdapter();
  const isPg = adapter.provider === 'postgresql';
  const param = isPg ? '$1' : '?';

  const [profile, billRows, subRows, loans, occurrences, accounts] = await Promise.all([
    adapter.getProfileForUser(userId),
    adapter.query<Record<string, unknown>>(
      `SELECT * FROM bills WHERE user_id = ${param} ORDER BY due_date ASC;`,
      [userId]
    ),
    adapter.query<Record<string, unknown>>(
      `SELECT * FROM subscriptions WHERE user_id = ${param} ORDER BY next_renewal_date ASC;`,
      [userId]
    ),
    adapter.getLoansForUser(userId),
    adapter.getRecurringOccurrencesForUser(userId),
    adapter.getAccountsForUser(userId),
  ]);

  const accountNameById = new Map<string, string>(accounts.map((a) => [a.id, a.name]));
  const currency = (profile?.preferredCurrency || 'INR').toUpperCase();

  return {
    currency,
    bills: billRows.map(mapBillRow),
    subscriptions: subRows.map(mapSubRow),
    loans,
    occurrences,
    accountNameById,
  };
}

calendarRouter.get('/events', async (req: AuthenticatedRequest, res: Response) => {
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'cal'), 'calendar');
  try {
    const userId = req.userId;
    if (!userId) {
      return sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const tz = assertValidTimeZone(req.query.tz ? String(req.query.tz) : undefined);
    const month = assertValidMonth(req.query.month ? String(req.query.month) : undefined, tz);

    const adapter = getDatabaseAdapter();
    const [{ currency, bills, subscriptions, loans, occurrences, accountNameById }, txPage] =
      await Promise.all([
        loadAuthoritativeCalendarEntities(userId),
        adapter.queryTransactionsPaginated(userId, {
          type: 'INCOME',
          startDate: `${month}-01`,
          endDate: `${month}-31`,
          page: 1,
          limit: 200,
          sortBy: 'date',
          sortOrder: 'asc',
        }),
      ]);

    const schedule = buildCalendarMonthSchedule({
      month,
      timeZone: tz,
      currency,
      bills,
      subscriptions,
      loans,
      occurrences,
      transactions: txPage.transactions,
      accountNameById,
    });

    res.setHeader('Cache-Control', 'no-store');
    return res.json(schedule);
  } catch (err: unknown) {
    if (err instanceof CalendarServiceError) {
      return sendError(res, err.statusCode, err.code, err.message);
    }
    reqLogger.error('Failed to retrieve calendar events', { err });
    return sendError(res, 500, 'CALENDAR_FETCH_FAILED', 'Failed to retrieve calendar events.');
  }
});

calendarRouter.get('/export-ics', async (req: AuthenticatedRequest, res: Response) => {
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'cal-ics'), 'calendar');
  try {
    const userId = req.userId;
    if (!userId) {
      return sendError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const tz = assertValidTimeZone(req.query.tz ? String(req.query.tz) : undefined);
    const rawMonth = req.query.month ? String(req.query.month).trim() : undefined;
    const month = rawMonth ? assertValidMonth(rawMonth, tz) : undefined;

    const { currency, bills, subscriptions, loans } =
      await loadAuthoritativeCalendarEntities(userId);

    const fileContent = buildFinancialCalendarIcs({
      currency,
      timeZone: tz,
      month,
      bills,
      subscriptions,
      loans,
    });

    const filenameSuffix = month || new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="cipherledger-calendar-${filenameSuffix}.ics"`
    );
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(fileContent);
  } catch (err: unknown) {
    if (err instanceof CalendarServiceError) {
      return sendError(res, err.statusCode, err.code, err.message);
    }
    reqLogger.error('Failed to generate iCalendar export', { err });
    return sendError(res, 500, 'ICS_EXPORT_FAILED', 'Failed to generate iCalendar export.');
  }
});
