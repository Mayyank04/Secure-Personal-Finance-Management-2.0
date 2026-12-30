import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { blockchainAdapter } from '../blockchain.js';
import { sendSuccess, sendError, parsePositiveAmount, isValidIsoDate } from '../apiResponse.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { fromMinorUnits, normalizeCurrency, roundMoney, toMinorUnits } from '../core/money.js';
import {
  advanceRecurringDate,
  buildOccurrenceKey,
  computeBillStatusInTimeZone,
  getTodayInTimeZone,
  normalizeTimeZone,
  parseIsoDateParts,
  planRecurringOccurrences,
  summarizeRecurringOccurrences,
} from '../services/recurringService.js';
import type {
  Bill,
  BillFrequency,
  BillStatus,
  RecurringOccurrence,
  Subscription,
  Transaction,
  TransactionCategory,
} from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
}

const VALID_BILL_FREQUENCIES = new Set<BillFrequency>([
  'ONE_TIME',
  'WEEKLY',
  'MONTHLY',
  'QUARTERLY',
  'ANNUAL',
]);

export const billsRouter = Router();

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
    status: String(r.status || 'ACTIVE') as Subscription['status'],
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

/**
 * Durable, idempotent recurring scheduler endpoint.
 * Materializes planned, reminder-window, overdue, and missed occurrences into
 * PostgreSQL/SQLite using deterministic UNIQUE(user_id, occurrence_key) keys.
 * Safe to invoke repeatedly or concurrently from serverless requests or external crons.
 */
billsRouter.post('/run-scheduler', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const adapter = getDatabaseAdapter();
    const tz = normalizeTimeZone(req.body?.timeZone || (req.query?.tz as string) || 'UTC');
    const horizonDays = Number(req.body?.horizonDays ?? 45);

    const [billRows, subRows, accounts] = await Promise.all([
      adapter.query(`SELECT * FROM bills WHERE user_id = $1 ORDER BY due_date ASC;`, [userId]),
      adapter.query(`SELECT * FROM subscriptions WHERE user_id = $1 ORDER BY created_at DESC;`, [
        userId,
      ]),
      adapter.getAccountsForUser(userId),
    ]);

    const bills = billRows.map(mapBillRow);
    const subscriptions = subRows.map(mapSubRow);
    const candidates = planRecurringOccurrences({
      bills,
      subscriptions,
      timeZone: tz,
      horizonDays: Number.isFinite(horizonDays) ? horizonDays : 45,
    });

    const nowIso = new Date().toISOString();
    let createdCount = 0;

    for (const c of candidates) {
      const occ: RecurringOccurrence = {
        id: 'occ-' + crypto.randomBytes(6).toString('hex'),
        userId,
        sourceType: c.sourceType,
        sourceId: c.sourceId,
        occurrenceKey: c.occurrenceKey,
        scheduledDate: c.scheduledDate,
        amount: roundMoney(c.amount),
        status: c.status,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const result = await adapter.upsertRecurringOccurrenceIdempotent(occ);
      if (result.inserted) {
        createdCount += 1;
        // Generate an actionable reminder notification only on first materialization
        if (c.status === 'OVERDUE' || c.status === 'MISSED' || c.status === 'REMINDER_SENT') {
          await adapter
            .saveNotification({
              id: 'ntf-' + crypto.randomBytes(6).toString('hex'),
              userId,
              type: 'BILL_REMINDER',
              title:
                c.status === 'MISSED'
                  ? `Missed recurring obligation: ${c.sourceName}`
                  : c.status === 'OVERDUE'
                    ? `Overdue payment: ${c.sourceName}`
                    : `Upcoming payment reminder: ${c.sourceName}`,
              message: `Scheduled for ${c.scheduledDate} (${c.amount.toFixed(2)}). This reminder does not alter balances until settled.`,
              severity: c.status === 'REMINDER_SENT' ? 'WARNING' : 'CRITICAL',
              isRead: false,
              relatedRecordId: c.sourceId,
              actionUrl: c.sourceType === 'BILL' ? '/bills' : '/subscriptions',
              timestamp: nowIso,
            })
            .catch(() => {});
        }
      }
    }

    const occurrences = await adapter.getRecurringOccurrencesForUser(userId);
    const billById = new Map(bills.map((b) => [b.id, b]));
    const subById = new Map(subscriptions.map((s) => [s.id, s]));
    const accNameById = new Map(accounts.map((a) => [a.id, a.name]));

    const hydrated = occurrences.map((o) => {
      const src = o.sourceType === 'BILL' ? billById.get(o.sourceId) : subById.get(o.sourceId);
      return {
        ...o,
        sourceName: src?.name,
        merchant: src?.merchant,
        category: src?.category,
        accountId: src?.accountId,
        accountName: src?.accountId ? accNameById.get(src.accountId) : undefined,
      };
    });

    const summary = summarizeRecurringOccurrences(hydrated);

    return sendSuccess(
      res,
      200,
      {
        timeZone: tz,
        createdCount,
        totalOccurrences: hydrated.length,
        occurrences: hydrated,
        summary,
      },
      createdCount > 0
        ? `Scheduled ${createdCount} new recurring occurrence${createdCount === 1 ? '' : 's'}.`
        : 'Recurring schedule is already up to date (idempotent run).'
    );
  } catch {
    return sendError(res, 500, 'SCHEDULER_ERROR', 'Failed to synchronize recurring schedule.');
  }
});

billsRouter.patch('/occurrences/:occId/skip', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const occId = req.params.occId;
    const adapter = getDatabaseAdapter();

    const updated = await adapter.updateRecurringOccurrenceStatus(occId, userId, 'SKIPPED');
    if (!updated) {
      return sendError(res, 404, 'OCCURRENCE_NOT_FOUND', 'Scheduled occurrence not found.');
    }

    return sendSuccess(res, 200, { id: occId, status: 'SKIPPED' }, 'Occurrence marked skipped.');
  } catch {
    return sendError(res, 500, 'OCCURRENCE_UPDATE_ERROR', 'Failed to update occurrence.');
  }
});

billsRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const adapter = getDatabaseAdapter();
    const requestTz = req.query.tz ? normalizeTimeZone(String(req.query.tz)) : undefined;

    const [rows, accounts, occurrences] = await Promise.all([
      adapter.query(`SELECT * FROM bills WHERE user_id = $1 ORDER BY due_date ASC;`, [userId]),
      adapter.getAccountsForUser(userId),
      adapter.getRecurringOccurrencesForUser(userId),
    ]);

    const accNameById = new Map(accounts.map((a) => [a.id, a.name]));
    let bills = rows.map(mapBillRow).map((b) => {
      const effectiveTz = requestTz || b.timezone || 'UTC';
      const evaluatedStatus = computeBillStatusInTimeZone(
        b.dueDate,
        b.status,
        effectiveTz,
        b.reminderDaysBefore ?? 3
      );
      return {
        ...b,
        status: evaluatedStatus,
        accountName: b.accountId ? accNameById.get(b.accountId) : undefined,
      };
    });

    const { status, category } = req.query as Record<string, string>;
    if (status && status !== 'ALL') {
      bills = bills.filter((b) => b.status === status);
    }
    if (category && category !== 'ALL') {
      bills = bills.filter((b) => b.category.toLowerCase() === category.toLowerCase());
    }

    const billById = new Map(bills.map((b) => [b.id, b]));
    const billOccurrences = occurrences
      .filter((o) => o.sourceType === 'BILL')
      .map((o) => {
        const b = billById.get(o.sourceId);
        return {
          ...o,
          sourceName: b?.name,
          merchant: b?.merchant,
          category: b?.category,
          accountId: b?.accountId,
          accountName: b?.accountId ? accNameById.get(b.accountId) : undefined,
        };
      });

    const upcomingMinor = bills
      .filter((b) => b.status === 'UPCOMING' || b.status === 'DUE_SOON' || b.status === 'OVERDUE')
      .reduce((s, b) => s + toMinorUnits(b.amount), 0);
    const paidMinor = bills
      .filter((b) => b.status === 'PAID')
      .reduce((s, b) => s + toMinorUnits(b.amount), 0);

    return sendSuccess(res, 200, {
      bills,
      occurrences: billOccurrences,
      occurrenceSummary: summarizeRecurringOccurrences(billOccurrences),
      summary: {
        totalBills: bills.length,
        upcomingAmount: fromMinorUnits(upcomingMinor),
        paidAmount: fromMinorUnits(paidMinor),
        overdueCount: bills.filter((b) => b.status === 'OVERDUE').length,
        dueSoonCount: bills.filter((b) => b.status === 'DUE_SOON').length,
        paidCount: bills.filter((b) => b.status === 'PAID').length,
      },
    });
  } catch {
    return sendError(res, 500, 'BILLS_FETCH_ERROR', 'Failed to retrieve bills.');
  }
});

billsRouter.get('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const billId = req.params.id;
    const adapter = getDatabaseAdapter();

    const bill = await adapter.getBillForUser(billId, userId);
    if (!bill) {
      return sendError(res, 404, 'BILL_NOT_FOUND', 'Bill not found or inaccessible.');
    }

    bill.status = computeBillStatusInTimeZone(
      bill.dueDate,
      bill.status,
      bill.timezone || 'UTC',
      bill.reminderDaysBefore ?? 3
    );
    return sendSuccess(res, 200, { bill });
  } catch {
    return sendError(res, 500, 'BILL_FETCH_ERROR', 'Failed to retrieve bill.');
  }
});

billsRouter.post('/', idempotencyMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const {
      name,
      merchant,
      biller,
      amount,
      category = 'Utilities',
      dueDate,
      frequency = 'MONTHLY',
      anchorDay,
      timezone = 'UTC',
      reminderDaysBefore = 3,
      accountId,
      notes,
      autoPaid = false,
    } = req.body || {};

    if (!name || typeof name !== 'string' || name.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Bill name is required.');
    }

    const parsedAmount = parsePositiveAmount(amount, 'Bill amount');
    if (parsedAmount.error) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedAmount.error);
    }

    if (!dueDate || !isValidIsoDate(dueDate)) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Valid due date in YYYY-MM-DD format is required.'
      );
    }

    const normalizedFreq = String(frequency).toUpperCase() as BillFrequency;
    if (!VALID_BILL_FREQUENCIES.has(normalizedFreq)) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Frequency must be ONE_TIME, WEEKLY, MONTHLY, QUARTERLY, or ANNUAL.'
      );
    }

    const adapter = getDatabaseAdapter();
    let verifiedAccountId: string | undefined;
    if (accountId) {
      const acc = await adapter.getAccountForUser(String(accountId), userId);
      if (!acc) {
        return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Linked account not found.');
      }
      if (acc.status === 'CLOSED') {
        return sendError(
          res,
          409,
          'ACCOUNT_ARCHIVED',
          'Cannot link a bill to an archived account.'
        );
      }
      verifiedAccountId = acc.id;
    }

    const safeTz = normalizeTimeZone(timezone);
    const parsedLead = Math.max(0, Math.min(30, Math.round(Number(reminderDaysBefore) || 3)));
    const resolvedAnchor =
      anchorDay !== undefined &&
      Number.isInteger(Number(anchorDay)) &&
      Number(anchorDay) >= 1 &&
      Number(anchorDay) <= 31
        ? Number(anchorDay)
        : parseIsoDateParts(dueDate).day;

    const billId = 'bill-' + crypto.randomBytes(6).toString('hex');
    const status = computeBillStatusInTimeZone(dueDate, 'UPCOMING', safeTz, parsedLead);
    const now = new Date().toISOString();

    const newBill: Bill = {
      id: billId,
      userId,
      name: name.trim(),
      merchant: merchant ? String(merchant).trim() : biller ? String(biller).trim() : name.trim(),
      amount: roundMoney(parsedAmount.value),
      category: category as TransactionCategory,
      dueDate,
      frequency: normalizedFreq,
      anchorDay: resolvedAnchor,
      timezone: safeTz,
      reminderDaysBefore: parsedLead,
      accountId: verifiedAccountId,
      status,
      notes: notes ? String(notes).trim() : undefined,
      autoPaid: Boolean(autoPaid),
      createdAt: now,
      updatedAt: now,
    };

    await adapter.saveBill(newBill);
    db.bills.set(billId, newBill);

    // Seed initial durable planned occurrence idempotently
    await adapter.upsertRecurringOccurrenceIdempotent({
      id: 'occ-' + crypto.randomBytes(6).toString('hex'),
      userId,
      sourceType: 'BILL',
      sourceId: billId,
      occurrenceKey: buildOccurrenceKey('BILL', billId, dueDate),
      scheduledDate: dueDate,
      amount: newBill.amount,
      status:
        status === 'OVERDUE' ? 'OVERDUE' : status === 'DUE_SOON' ? 'REMINDER_SENT' : 'PLANNED',
      createdAt: now,
      updatedAt: now,
    });

    const profile = await adapter.getProfileForUser(userId);
    const curr = normalizeCurrency(profile?.preferredCurrency || 'INR', 'INR');
    db.recordAuditEvent({
      userId,
      eventType: 'BILL_CREATED',
      description: `Created bill "${newBill.name}" for ${newBill.amount} ${curr} due on ${newBill.dueDate} (${safeTz}).`,
    });

    return sendSuccess(res, 201, { bill: newBill }, 'Bill created successfully.');
  } catch {
    return sendError(res, 500, 'BILL_CREATE_ERROR', 'Failed to create bill.');
  }
});

async function handleUpdateBill(req: AuthenticatedRequest, res: Response) {
  try {
    const userId = req.userId!;
    const billId = req.params.id;
    const adapter = getDatabaseAdapter();

    const bill = await adapter.getBillForUser(billId, userId);
    if (!bill) {
      return sendError(res, 404, 'BILL_NOT_FOUND', 'Bill not found or inaccessible.');
    }

    const {
      name,
      merchant,
      amount,
      category,
      dueDate,
      frequency,
      anchorDay,
      timezone,
      reminderDaysBefore,
      accountId,
      status,
      notes,
      autoPaid,
    } = req.body || {};

    if (name !== undefined) {
      if (typeof name !== 'string' || name.trim() === '') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Bill name cannot be empty.');
      }
      bill.name = name.trim();
    }

    if (merchant !== undefined) bill.merchant = String(merchant).trim();

    if (amount !== undefined) {
      const parsedAmount = parsePositiveAmount(amount, 'Bill amount');
      if (parsedAmount.error) return sendError(res, 400, 'VALIDATION_ERROR', parsedAmount.error);
      bill.amount = roundMoney(parsedAmount.value);
    }

    if (category !== undefined) bill.category = category as TransactionCategory;
    if (timezone !== undefined) bill.timezone = normalizeTimeZone(timezone);
    if (reminderDaysBefore !== undefined) {
      bill.reminderDaysBefore = Math.max(
        0,
        Math.min(30, Math.round(Number(reminderDaysBefore) || 3))
      );
    }
    if (anchorDay !== undefined && Number.isInteger(Number(anchorDay))) {
      const a = Number(anchorDay);
      if (a >= 1 && a <= 31) bill.anchorDay = a;
    }

    if (dueDate !== undefined) {
      if (!isValidIsoDate(dueDate)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid due date format. Must be YYYY-MM-DD.'
        );
      }
      bill.dueDate = dueDate;
      bill.status = computeBillStatusInTimeZone(
        dueDate,
        bill.status,
        bill.timezone || 'UTC',
        bill.reminderDaysBefore ?? 3
      );
    }

    if (frequency !== undefined) {
      const f = String(frequency).toUpperCase() as BillFrequency;
      if (!VALID_BILL_FREQUENCIES.has(f)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid bill frequency.');
      }
      bill.frequency = f;
    }

    if (accountId !== undefined) {
      if (!accountId) {
        bill.accountId = undefined;
      } else {
        const acc = await adapter.getAccountForUser(String(accountId), userId);
        if (!acc) return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Linked account not found.');
        bill.accountId = acc.id;
      }
    }

    if (status !== undefined) {
      bill.status = status as BillStatus;
      if (bill.status === 'CANCELLED') {
        await adapter.cancelPlannedOccurrencesForSource(userId, 'BILL', bill.id);
      }
    }
    if (notes !== undefined) bill.notes = notes;
    if (autoPaid !== undefined) bill.autoPaid = Boolean(autoPaid);

    bill.updatedAt = new Date().toISOString();
    await adapter.saveBill(bill);
    db.bills.set(billId, bill);

    db.recordAuditEvent({
      userId,
      eventType: 'BILL_UPDATED',
      description: `Updated details for bill "${bill.name}".`,
    });

    return sendSuccess(res, 200, { bill }, 'Bill updated successfully.');
  } catch {
    return sendError(res, 500, 'BILL_UPDATE_ERROR', 'Failed to update bill.');
  }
}

billsRouter.put('/:id', handleUpdateBill);
billsRouter.patch('/:id', handleUpdateBill);

billsRouter.post(
  '/:id/pay',
  idempotencyMiddleware,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.userId!;
      const billId = req.params.id;
      const adapter = getDatabaseAdapter();

      const bill = await adapter.getBillForUser(billId, userId);
      if (!bill) {
        return sendError(res, 404, 'BILL_NOT_FOUND', 'Bill not found or inaccessible.');
      }

      if (bill.status === 'PAID') {
        return sendError(
          res,
          409,
          'BILL_ALREADY_PAID',
          `Bill "${bill.name}" has already been paid.`
        );
      }
      if (bill.status === 'CANCELLED') {
        return sendError(res, 409, 'BILL_CANCELLED', `Cannot pay cancelled bill "${bill.name}".`);
      }

      const {
        recordTransaction = true,
        accountId,
        paymentMethod = 'Bank Transfer',
        paymentDate,
      } = req.body || {};

      if (paymentDate !== undefined && !isValidIsoDate(paymentDate)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid paymentDate format. Must be YYYY-MM-DD.'
        );
      }

      const targetAccountId = accountId || bill.accountId;
      let targetAccount = targetAccountId
        ? await adapter.getAccountForUser(String(targetAccountId), userId)
        : null;
      if (targetAccountId && !targetAccount) {
        return sendError(
          res,
          404,
          'ACCOUNT_NOT_FOUND',
          'Payment account not found or inaccessible.'
        );
      }
      if (!targetAccount) {
        const accounts = await adapter.getAccountsForUser(userId);
        targetAccount = accounts.find((a) => a.status !== 'CLOSED') || null;
      }
      if (targetAccount && targetAccount.status === 'CLOSED') {
        return sendError(
          res,
          409,
          'ACCOUNT_ARCHIVED',
          'Cannot settle a bill from an archived account.'
        );
      }

      const settledDate = paymentDate || getTodayInTimeZone(bill.timezone || 'UTC');
      const nowIso = new Date().toISOString();
      bill.status = 'PAID';
      bill.updatedAt = nowIso;

      let createdTx: Transaction | undefined;
      const profile = await adapter.getProfileForUser(userId);
      const curr = normalizeCurrency(profile?.preferredCurrency || 'INR', 'INR');

      if (recordTransaction && targetAccount) {
        const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
        const canonicalData = {
          id: txId,
          userId,
          date: settledDate,
          amount: bill.amount,
          type: 'EXPENSE' as const,
          category: bill.category,
          merchant: bill.merchant,
        };

        const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
        const { record: onChainRecord } = await blockchainAdapter.appendRecordAtomic({
          eventType: 'TRANSACTION_RECORDED',
          recordId: txId,
          sha256Hash: blockchainHash,
          userId,
        });

        createdTx = {
          id: txId,
          userId,
          accountId: targetAccount.id,
          accountName: targetAccount.name,
          date: settledDate,
          description: `Bill Payment: ${bill.name}`,
          cleanDescription: bill.name,
          amount: bill.amount,
          type: 'EXPENSE',
          category: bill.category,
          paymentMethod,
          merchant: bill.merchant,
          billId: bill.id,
          isRecurring: bill.frequency !== 'ONE_TIME',
          source: 'MANUAL',
          aiConfidence: 100,
          aiPredictedCategory: bill.category,
          userCorrected: false,
          blockchainHash,
          blockNumber: onChainRecord.blockNumber,
          blockchainVerified: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        const payRes = await adapter.payBillAtomic({
          bill,
          transaction: createdTx,
          account: targetAccount,
          auditEvent: {
            id: 'aud-' + crypto.randomBytes(6).toString('hex'),
            userId,
            eventType: 'BILL_PAID',
            description: `Settled bill "${bill.name}" for ${bill.amount} ${curr}.`,
            timestamp: nowIso,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: String(req.headers['user-agent'] || 'Web Client').slice(0, 120),
            blockchainTxId: blockchainHash,
          },
          ledgerRecord: onChainRecord,
        });

        bill.linkedTransactionId = txId;
        db.transactions.set(txId, createdTx);
        if (payRes.updatedBalance !== undefined) {
          targetAccount.currentBalance = payRes.updatedBalance;
          targetAccount.availableBalance = payRes.updatedAvailableBalance ?? payRes.updatedBalance;
          db.accounts.set(targetAccount.id, targetAccount);
        }
      } else {
        await adapter.saveBill(bill);
      }

      db.bills.set(bill.id, bill);

      // Reconcile current occurrence as PAID with linked transaction ID
      const currentOccRes = await adapter.upsertRecurringOccurrenceIdempotent({
        id: 'occ-' + crypto.randomBytes(6).toString('hex'),
        userId,
        sourceType: 'BILL',
        sourceId: bill.id,
        occurrenceKey: buildOccurrenceKey('BILL', bill.id, bill.dueDate),
        scheduledDate: bill.dueDate,
        amount: bill.amount,
        status: 'PAID',
        linkedTransactionId: createdTx?.id,
        settledAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      if (!currentOccRes.inserted) {
        await adapter.updateRecurringOccurrenceStatus(
          currentOccRes.occurrence.id,
          userId,
          'PAID',
          createdTx?.id,
          nowIso
        );
      }

      // Schedule next occurrence deterministically for recurring bills
      let nextScheduledDate: string | null = null;
      if (bill.frequency !== 'ONE_TIME') {
        nextScheduledDate = advanceRecurringDate(bill.dueDate, bill.frequency, bill.anchorDay);
        if (nextScheduledDate) {
          await adapter.upsertRecurringOccurrenceIdempotent({
            id: 'occ-' + crypto.randomBytes(6).toString('hex'),
            userId,
            sourceType: 'BILL',
            sourceId: bill.id,
            occurrenceKey: buildOccurrenceKey('BILL', bill.id, nextScheduledDate),
            scheduledDate: nextScheduledDate,
            amount: bill.amount,
            status: 'PLANNED',
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
      }

      return sendSuccess(
        res,
        200,
        {
          bill,
          transaction: createdTx,
          transactionId: createdTx?.id,
          nextScheduledDate,
        },
        `Bill "${bill.name}" marked as paid.`
      );
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message || '';
      if (msg === 'BILL_ALREADY_PAID') {
        return sendError(res, 409, 'BILL_ALREADY_PAID', 'This bill has already been paid.');
      }
      if (msg === 'ACCOUNT_ARCHIVED') {
        return sendError(res, 409, 'ACCOUNT_ARCHIVED', 'Cannot pay from an archived account.');
      }
      return sendError(res, 500, 'BILL_PAY_ERROR', 'Failed to settle bill.');
    }
  }
);

billsRouter.delete('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const billId = req.params.id;
    const adapter = getDatabaseAdapter();

    const bill = await adapter.getBillForUser(billId, userId);
    if (!bill) {
      return sendError(res, 404, 'BILL_NOT_FOUND', 'Bill not found or inaccessible.');
    }

    await adapter.cancelPlannedOccurrencesForSource(userId, 'BILL', billId);
    await adapter.deleteBill(billId, userId);
    db.bills.delete(billId);

    db.recordAuditEvent({
      userId,
      eventType: 'BILL_DELETED',
      description: `Removed bill "${bill.name}".`,
    });

    return sendSuccess(res, 200, { id: billId }, 'Bill removed successfully.');
  } catch {
    return sendError(res, 500, 'BILL_DELETE_ERROR', 'Failed to delete bill.');
  }
});
