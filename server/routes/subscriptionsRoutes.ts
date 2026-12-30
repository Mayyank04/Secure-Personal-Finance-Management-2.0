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
  computeSubscriptionBurn,
  diffCalendarDays,
  getTodayInTimeZone,
  normalizeTimeZone,
  parseIsoDateParts,
  summarizeRecurringOccurrences,
} from '../services/recurringService.js';
import type {
  Subscription,
  SubscriptionFrequency,
  SubscriptionStatus,
  Transaction,
  TransactionCategory,
} from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
}

const VALID_SUB_FREQUENCIES = new Set<SubscriptionFrequency>([
  'WEEKLY',
  'MONTHLY',
  'QUARTERLY',
  'ANNUAL',
]);

export const subscriptionsRouter = Router();

function mapSubscriptionRow(r: Record<string, unknown>): Subscription {
  const amount = Number(r.amount || 0);
  const freq = (String(r.frequency || 'MONTHLY') as SubscriptionFrequency) || 'MONTHLY';
  const { monthlyCost, annualCost } = computeSubscriptionBurn(amount, freq);
  return {
    id: String(r.id),
    userId: String(r.user_id),
    accountId: r.account_id ? String(r.account_id) : undefined,
    name: String(r.name),
    merchant: String(r.merchant),
    amount,
    frequency: freq,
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
    monthlyCost,
    annualCost,
    previousAmount:
      r.previous_amount !== null && r.previous_amount !== undefined
        ? Number(r.previous_amount)
        : undefined,
    priceChangeDetected: Boolean(r.price_change_detected),
    status: String(r.status || 'ACTIVE') as SubscriptionStatus,
    linkedTransactionId: r.linked_transaction_id ? String(r.linked_transaction_id) : undefined,
    notes: r.notes ? String(r.notes) : undefined,
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

subscriptionsRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const adapter = getDatabaseAdapter();
    const tz = normalizeTimeZone((req.query.tz as string) || 'UTC');
    const today = getTodayInTimeZone(tz);

    const [rows, accounts, occurrences] = await Promise.all([
      adapter.query(
        `SELECT * FROM subscriptions WHERE user_id = $1 ORDER BY next_renewal_date ASC, created_at DESC;`,
        [userId]
      ),
      adapter.getAccountsForUser(userId),
      adapter.getRecurringOccurrencesForUser(userId),
    ]);

    const accNameById = new Map(accounts.map((a) => [a.id, a.name]));
    let subs = rows.map(mapSubscriptionRow).map((s) => ({
      ...s,
      accountName: s.accountId ? accNameById.get(s.accountId) : undefined,
    }));

    const { status, category } = req.query as Record<string, string>;
    if (status && status !== 'ALL') {
      subs = subs.filter((s) => s.status === status);
    }
    if (category && category !== 'ALL') {
      subs = subs.filter((s) => s.category.toLowerCase() === category.toLowerCase());
    }

    const activeSubs = subs.filter((s) => s.status === 'ACTIVE');
    const totalMonthlyMinor = activeSubs.reduce((sum, s) => sum + toMinorUnits(s.monthlyCost), 0);
    const totalAnnualMinor = activeSubs.reduce((sum, s) => sum + toMinorUnits(s.annualCost), 0);

    const upcomingRenewals14d = activeSubs
      .filter((s) => {
        if (!s.nextBillingDate) return false;
        const diff = diffCalendarDays(today, s.nextBillingDate);
        return diff <= 14;
      })
      .map((s) => ({
        subscriptionId: s.id,
        name: s.name,
        amount: s.amount,
        nextBillingDate: s.nextBillingDate,
        daysUntil: diffCalendarDays(today, s.nextBillingDate),
      }));

    // Detect duplicate active merchant plans
    const merchantCounts = new Map<string, number>();
    for (const s of activeSubs) {
      const m = s.merchant.trim().toLowerCase();
      merchantCounts.set(m, (merchantCounts.get(m) || 0) + 1);
    }
    const duplicateFlags: string[] = [];
    for (const [merchant, cnt] of merchantCounts.entries()) {
      if (cnt >= 2) {
        duplicateFlags.push(`Multiple active plans (${cnt}) detected for merchant "${merchant}".`);
      }
    }

    const subOccurrences = occurrences.filter((o) => o.sourceType === 'SUBSCRIPTION');

    return sendSuccess(res, 200, {
      subscriptions: subs,
      occurrences: subOccurrences,
      occurrenceSummary: summarizeRecurringOccurrences(subOccurrences),
      upcomingRenewals14d,
      summary: {
        totalSubscriptions: subs.length,
        activeCount: activeSubs.length,
        pausedCount: subs.filter((s) => s.status === 'PAUSED').length,
        cancelledCount: subs.filter((s) => s.status === 'CANCELLED').length,
        totalMonthlyBurn: fromMinorUnits(totalMonthlyMinor),
        totalAnnualBurn: fromMinorUnits(totalAnnualMinor),
        upcomingRenewalsCount: upcomingRenewals14d.length,
        duplicateFlags,
        priceChangeAlertsCount: activeSubs.filter((s) => s.priceChangeDetected).length,
      },
    });
  } catch {
    return sendError(res, 500, 'SUBSCRIPTIONS_FETCH_ERROR', 'Failed to retrieve subscriptions.');
  }
});

subscriptionsRouter.get('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const subId = req.params.id;
    const adapter = getDatabaseAdapter();

    const sub = await adapter.getSubscriptionForUser(subId, userId);
    if (!sub) {
      return sendError(
        res,
        404,
        'SUBSCRIPTION_NOT_FOUND',
        'Subscription not found or inaccessible.'
      );
    }

    const { monthlyCost, annualCost } = computeSubscriptionBurn(sub.amount, sub.frequency);
    sub.monthlyCost = monthlyCost;
    sub.annualCost = annualCost;

    return sendSuccess(res, 200, { subscription: sub });
  } catch {
    return sendError(res, 500, 'SUBSCRIPTION_FETCH_ERROR', 'Failed to retrieve subscription.');
  }
});

subscriptionsRouter.post(
  '/',
  idempotencyMiddleware,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.userId!;
      const {
        name,
        merchant,
        category = 'Subscriptions',
        amount,
        cost,
        frequency,
        billingCycle,
        nextBillingDate,
        nextPaymentDate,
        nextRenewalDate,
        anchorDay,
        timezone = 'UTC',
        reminderDaysBefore = 3,
        accountId,
        notes,
      } = req.body || {};

      if (!name || typeof name !== 'string' || name.trim() === '') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Subscription name is required.');
      }

      const rawAmount = amount !== undefined ? amount : cost;
      const parsedAmount = parsePositiveAmount(rawAmount, 'Subscription amount');
      if (parsedAmount.error) {
        return sendError(res, 400, 'VALIDATION_ERROR', parsedAmount.error);
      }

      const subFrequency = String(
        frequency || billingCycle || 'MONTHLY'
      ).toUpperCase() as SubscriptionFrequency;
      if (!VALID_SUB_FREQUENCIES.has(subFrequency)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Frequency must be WEEKLY, MONTHLY, QUARTERLY, or ANNUAL.'
        );
      }

      const adapter = getDatabaseAdapter();
      let verifiedAccountId: string | undefined;
      if (accountId) {
        const acc = await adapter.getAccountForUser(String(accountId), userId);
        if (!acc) return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Linked account not found.');
        if (acc.status === 'CLOSED') {
          return sendError(
            res,
            409,
            'ACCOUNT_ARCHIVED',
            'Cannot link a subscription to an archived account.'
          );
        }
        verifiedAccountId = acc.id;
      }

      const safeTz = normalizeTimeZone(timezone);
      const todayInTz = getTodayInTimeZone(safeTz);
      const renewalCandidate = nextBillingDate || nextPaymentDate || nextRenewalDate;
      if (renewalCandidate && !isValidIsoDate(renewalCandidate)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid next renewal date format. Must be YYYY-MM-DD.'
        );
      }

      const resolvedRenewal =
        renewalCandidate && isValidIsoDate(renewalCandidate)
          ? renewalCandidate
          : advanceRecurringDate(todayInTz, subFrequency) || todayInTz;

      const resolvedAnchor =
        anchorDay !== undefined &&
        Number.isInteger(Number(anchorDay)) &&
        Number(anchorDay) >= 1 &&
        Number(anchorDay) <= 31
          ? Number(anchorDay)
          : parseIsoDateParts(resolvedRenewal).day;
      const parsedLead = Math.max(0, Math.min(30, Math.round(Number(reminderDaysBefore) || 3)));

      const exactAmount = roundMoney(parsedAmount.value);
      const { monthlyCost, annualCost } = computeSubscriptionBurn(exactAmount, subFrequency);
      const subId = 'sub-' + crypto.randomBytes(6).toString('hex');
      const now = new Date().toISOString();

      const newSub: Subscription = {
        id: subId,
        userId,
        merchant: merchant ? String(merchant).trim() : name.trim(),
        name: name.trim(),
        category: category as TransactionCategory,
        amount: exactAmount,
        frequency: subFrequency,
        anchorDay: resolvedAnchor,
        timezone: safeTz,
        reminderDaysBefore: parsedLead,
        nextBillingDate: resolvedRenewal,
        nextRenewalDate: resolvedRenewal,
        monthlyCost,
        annualCost,
        accountId: verifiedAccountId,
        status: 'ACTIVE',
        previousAmount: exactAmount,
        priceChangeDetected: false,
        notes: notes ? String(notes).trim() : undefined,
        createdAt: now,
        updatedAt: now,
      };

      await adapter.saveSubscription(newSub);
      db.subscriptions.set(subId, newSub);

      // Seed initial planned renewal occurrence idempotently
      const daysUntil = diffCalendarDays(todayInTz, resolvedRenewal);
      await adapter.upsertRecurringOccurrenceIdempotent({
        id: 'occ-' + crypto.randomBytes(6).toString('hex'),
        userId,
        sourceType: 'SUBSCRIPTION',
        sourceId: subId,
        occurrenceKey: buildOccurrenceKey('SUBSCRIPTION', subId, resolvedRenewal),
        scheduledDate: resolvedRenewal,
        amount: exactAmount,
        status: daysUntil < 0 ? 'OVERDUE' : daysUntil <= parsedLead ? 'REMINDER_SENT' : 'PLANNED',
        createdAt: now,
        updatedAt: now,
      });

      const profile = await adapter.getProfileForUser(userId);
      const curr = normalizeCurrency(profile?.preferredCurrency || 'INR', 'INR');
      db.recordAuditEvent({
        userId,
        eventType: 'SUBSCRIPTION_ADDED',
        description: `Registered subscription "${newSub.name}" (${exactAmount} ${curr}/${subFrequency.toLowerCase()}).`,
      });

      return sendSuccess(res, 201, { subscription: newSub }, 'Subscription added successfully.');
    } catch {
      return sendError(res, 500, 'SUBSCRIPTION_CREATE_ERROR', 'Failed to create subscription.');
    }
  }
);

async function handleUpdateSubscription(req: AuthenticatedRequest, res: Response) {
  try {
    const userId = req.userId!;
    const subId = req.params.id;
    const adapter = getDatabaseAdapter();

    const sub = await adapter.getSubscriptionForUser(subId, userId);
    if (!sub) {
      return sendError(
        res,
        404,
        'SUBSCRIPTION_NOT_FOUND',
        'Subscription not found or inaccessible.'
      );
    }

    const {
      name,
      merchant,
      category,
      amount,
      frequency,
      nextBillingDate,
      anchorDay,
      timezone,
      reminderDaysBefore,
      accountId,
      status,
      notes,
    } = req.body || {};

    if (name !== undefined) {
      if (typeof name !== 'string' || name.trim() === '') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Subscription name cannot be empty.');
      }
      sub.name = name.trim();
    }

    if (merchant !== undefined) sub.merchant = String(merchant).trim();
    if (category !== undefined) sub.category = category as TransactionCategory;
    if (timezone !== undefined) sub.timezone = normalizeTimeZone(timezone);
    if (reminderDaysBefore !== undefined) {
      sub.reminderDaysBefore = Math.max(
        0,
        Math.min(30, Math.round(Number(reminderDaysBefore) || 3))
      );
    }
    if (anchorDay !== undefined && Number.isInteger(Number(anchorDay))) {
      const a = Number(anchorDay);
      if (a >= 1 && a <= 31) sub.anchorDay = a;
    }

    if (amount !== undefined) {
      const parsedAmount = parsePositiveAmount(amount, 'Subscription amount');
      if (parsedAmount.error) return sendError(res, 400, 'VALIDATION_ERROR', parsedAmount.error);
      const nextAmt = roundMoney(parsedAmount.value);
      if (sub.amount !== nextAmt) {
        sub.previousAmount = sub.amount;
        sub.priceChangeDetected = nextAmt > sub.amount;
      }
      sub.amount = nextAmt;
    }

    if (frequency !== undefined) {
      const f = String(frequency).toUpperCase() as SubscriptionFrequency;
      if (!VALID_SUB_FREQUENCIES.has(f)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid subscription frequency.');
      }
      sub.frequency = f;
    }

    if (nextBillingDate !== undefined) {
      if (!isValidIsoDate(nextBillingDate)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid next renewal date. Must be YYYY-MM-DD.'
        );
      }
      sub.nextBillingDate = nextBillingDate;
      sub.nextRenewalDate = nextBillingDate;
    }

    if (accountId !== undefined) {
      if (!accountId) {
        sub.accountId = undefined;
      } else {
        const acc = await adapter.getAccountForUser(String(accountId), userId);
        if (!acc) return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Linked account not found.');
        sub.accountId = acc.id;
      }
    }

    if (status !== undefined) {
      if (!['ACTIVE', 'PAUSED', 'CANCELLED'].includes(status)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Status must be ACTIVE, PAUSED, or CANCELLED.'
        );
      }
      sub.status = status as SubscriptionStatus;
      if (sub.status !== 'ACTIVE') {
        await adapter.cancelPlannedOccurrencesForSource(userId, 'SUBSCRIPTION', sub.id);
      }
    }

    if (notes !== undefined) sub.notes = notes;

    const { monthlyCost, annualCost } = computeSubscriptionBurn(sub.amount, sub.frequency);
    sub.monthlyCost = monthlyCost;
    sub.annualCost = annualCost;
    sub.updatedAt = new Date().toISOString();

    await adapter.saveSubscription(sub);
    db.subscriptions.set(subId, sub);

    db.recordAuditEvent({
      userId,
      eventType: 'SUBSCRIPTION_UPDATED',
      description: `Updated subscription "${sub.name}".`,
    });

    return sendSuccess(res, 200, { subscription: sub }, 'Subscription updated successfully.');
  } catch {
    return sendError(res, 500, 'SUBSCRIPTION_UPDATE_ERROR', 'Failed to update subscription.');
  }
}

subscriptionsRouter.put('/:id', handleUpdateSubscription);
subscriptionsRouter.patch('/:id', handleUpdateSubscription);

subscriptionsRouter.patch('/:id/status', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const subId = req.params.id;
    const adapter = getDatabaseAdapter();

    const sub = await adapter.getSubscriptionForUser(subId, userId);
    if (!sub) {
      return sendError(
        res,
        404,
        'SUBSCRIPTION_NOT_FOUND',
        'Subscription not found or inaccessible.'
      );
    }

    const { status } = req.body || {};
    if (!status || !['ACTIVE', 'PAUSED', 'CANCELLED'].includes(status)) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Invalid status. Must be ACTIVE, PAUSED, or CANCELLED.'
      );
    }

    sub.status = status as SubscriptionStatus;
    sub.updatedAt = new Date().toISOString();

    await adapter.saveSubscription(sub);
    db.subscriptions.set(subId, sub);

    if (sub.status !== 'ACTIVE') {
      await adapter.cancelPlannedOccurrencesForSource(userId, 'SUBSCRIPTION', sub.id);
    }

    db.recordAuditEvent({
      userId,
      eventType: 'SUBSCRIPTION_STATUS_CHANGED',
      description: `Subscription "${sub.name}" status updated to ${status}.`,
    });

    return sendSuccess(
      res,
      200,
      { subscription: sub },
      `Subscription status updated to ${status}.`
    );
  } catch {
    return sendError(
      res,
      500,
      'SUBSCRIPTION_STATUS_ERROR',
      'Failed to update subscription status.'
    );
  }
});

/**
 * Atomic Subscription Renewal Execution.
 * Converts the current scheduled renewal into a verified EXPENSE transaction on an active account,
 * reconciles the durable occurrence as PAID, and advances nextBillingDate preserving anchorDay & leap years.
 */
subscriptionsRouter.post(
  '/:id/renew',
  idempotencyMiddleware,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.userId!;
      const subId = req.params.id;
      const adapter = getDatabaseAdapter();

      const sub = await adapter.getSubscriptionForUser(subId, userId);
      if (!sub) {
        return sendError(
          res,
          404,
          'SUBSCRIPTION_NOT_FOUND',
          'Subscription not found or inaccessible.'
        );
      }

      if (sub.status !== 'ACTIVE') {
        return sendError(
          res,
          409,
          'SUBSCRIPTION_NOT_ACTIVE',
          `Cannot record renewal for ${sub.status.toLowerCase()} subscription "${sub.name}".`
        );
      }

      const {
        accountId,
        paymentMethod = 'Credit Card',
        recordTransaction = true,
        renewalDate,
      } = req.body || {};

      if (renewalDate !== undefined && !isValidIsoDate(renewalDate)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid renewalDate. Must be YYYY-MM-DD.');
      }

      const cycleDate =
        renewalDate || sub.nextBillingDate || getTodayInTimeZone(sub.timezone || 'UTC');
      const nextRenewalDate =
        advanceRecurringDate(cycleDate, sub.frequency, sub.anchorDay) || cycleDate;

      const targetAccountId = accountId || sub.accountId;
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
      if (!targetAccount && recordTransaction) {
        const accounts = await adapter.getAccountsForUser(userId);
        targetAccount = accounts.find((a) => a.status !== 'CLOSED') || null;
      }
      if (targetAccount && targetAccount.status === 'CLOSED') {
        return sendError(
          res,
          409,
          'ACCOUNT_ARCHIVED',
          'Cannot charge a subscription renewal to an archived account.'
        );
      }

      const nowIso = new Date().toISOString();
      let createdTx: Transaction | undefined;
      let onChainRecord = undefined;

      if (recordTransaction && targetAccount) {
        const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
        const canonicalData = {
          id: txId,
          userId,
          date: cycleDate,
          amount: sub.amount,
          type: 'EXPENSE' as const,
          category: sub.category,
          merchant: sub.merchant,
        };
        const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
        const anchored = await blockchainAdapter.appendRecordAtomic({
          eventType: 'TRANSACTION_RECORDED',
          recordId: txId,
          sha256Hash: blockchainHash,
          userId,
        });
        onChainRecord = anchored.record;

        createdTx = {
          id: txId,
          userId,
          accountId: targetAccount.id,
          accountName: targetAccount.name,
          date: cycleDate,
          description: `Subscription Renewal: ${sub.name}`,
          cleanDescription: sub.name,
          amount: sub.amount,
          type: 'EXPENSE',
          category: sub.category,
          paymentMethod,
          merchant: sub.merchant,
          isRecurring: true,
          recurringFrequency: sub.frequency === 'QUARTERLY' ? 'MONTHLY' : sub.frequency,
          source: 'MANUAL',
          aiConfidence: 100,
          aiPredictedCategory: sub.category,
          userCorrected: false,
          blockchainHash,
          blockNumber: onChainRecord.blockNumber,
          blockchainVerified: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
      }

      const profile = await adapter.getProfileForUser(userId);
      const curr = normalizeCurrency(profile?.preferredCurrency || 'INR', 'INR');

      const renewRes = await adapter.renewSubscriptionAtomic({
        subscription: sub,
        nextRenewalDate,
        occurrence: {
          id: 'occ-' + crypto.randomBytes(6).toString('hex'),
          userId,
          sourceType: 'SUBSCRIPTION',
          sourceId: sub.id,
          occurrenceKey: buildOccurrenceKey('SUBSCRIPTION', sub.id, cycleDate),
          scheduledDate: cycleDate,
          amount: sub.amount,
          status: 'PAID',
          linkedTransactionId: createdTx?.id,
          settledAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        transaction: createdTx,
        account: targetAccount || undefined,
        auditEvent: {
          id: 'aud-' + crypto.randomBytes(6).toString('hex'),
          userId,
          eventType: 'SUBSCRIPTION_RENEWED',
          description: `Recorded renewal for "${sub.name}" (${sub.amount} ${curr}) on ${cycleDate}; next renewal ${nextRenewalDate}.`,
          timestamp: nowIso,
          ipAddress: req.ip || '127.0.0.1',
          userAgent: String(req.headers['user-agent'] || 'Web Client').slice(0, 120),
          blockchainTxId: createdTx?.blockchainHash,
        },
        ledgerRecord: onChainRecord,
      });

      sub.nextBillingDate = renewRes.nextRenewalDate;
      sub.nextRenewalDate = renewRes.nextRenewalDate;
      if (createdTx) {
        sub.linkedTransactionId = createdTx.id;
        db.transactions.set(createdTx.id, createdTx);
      }
      if (targetAccount && renewRes.updatedBalance !== undefined) {
        targetAccount.currentBalance = renewRes.updatedBalance;
        targetAccount.availableBalance =
          renewRes.updatedAvailableBalance ?? renewRes.updatedBalance;
        db.accounts.set(targetAccount.id, targetAccount);
      }
      sub.updatedAt = nowIso;
      db.subscriptions.set(sub.id, sub);

      // Seed the next cycle's planned occurrence idempotently
      await adapter.upsertRecurringOccurrenceIdempotent({
        id: 'occ-' + crypto.randomBytes(6).toString('hex'),
        userId,
        sourceType: 'SUBSCRIPTION',
        sourceId: sub.id,
        occurrenceKey: buildOccurrenceKey('SUBSCRIPTION', sub.id, nextRenewalDate),
        scheduledDate: nextRenewalDate,
        amount: sub.amount,
        status: 'PLANNED',
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      const { monthlyCost, annualCost } = computeSubscriptionBurn(sub.amount, sub.frequency);
      sub.monthlyCost = monthlyCost;
      sub.annualCost = annualCost;

      return sendSuccess(
        res,
        200,
        {
          subscription: sub,
          transaction: createdTx,
          transactionId: createdTx?.id,
          nextRenewalDate: renewRes.nextRenewalDate,
          updatedAccountBalance: renewRes.updatedBalance,
        },
        `Recorded renewal for "${sub.name}"; next billing date is ${renewRes.nextRenewalDate}.`
      );
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message || '';
      if (msg === 'OCCURRENCE_ALREADY_PAID') {
        return sendError(
          res,
          409,
          'OCCURRENCE_ALREADY_PAID',
          'This subscription billing cycle has already been settled.'
        );
      }
      if (msg === 'SUBSCRIPTION_NOT_ACTIVE') {
        return sendError(
          res,
          409,
          'SUBSCRIPTION_NOT_ACTIVE',
          'Only active subscriptions can be renewed.'
        );
      }
      if (msg === 'ACCOUNT_ARCHIVED') {
        return sendError(res, 409, 'ACCOUNT_ARCHIVED', 'Cannot charge an archived account.');
      }
      return sendError(res, 500, 'SUBSCRIPTION_RENEW_ERROR', 'Failed to process renewal.');
    }
  }
);

subscriptionsRouter.delete('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const subId = req.params.id;
    const adapter = getDatabaseAdapter();

    const sub = await adapter.getSubscriptionForUser(subId, userId);
    if (!sub) {
      return sendError(
        res,
        404,
        'SUBSCRIPTION_NOT_FOUND',
        'Subscription not found or inaccessible.'
      );
    }

    await adapter.cancelPlannedOccurrencesForSource(userId, 'SUBSCRIPTION', subId);
    await adapter.deleteSubscription(subId, userId);
    db.subscriptions.delete(subId);

    db.recordAuditEvent({
      userId,
      eventType: 'SUBSCRIPTION_DELETED',
      description: `Removed subscription "${sub.name}".`,
    });

    return sendSuccess(res, 200, { id: subId }, 'Subscription removed.');
  } catch {
    return sendError(res, 500, 'SUBSCRIPTION_DELETE_ERROR', 'Failed to delete subscription.');
  }
});
