import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { blockchainAdapter } from '../blockchain.js';
import {
  sendSuccess,
  sendError,
  parsePositiveAmount,
  parseNonNegativeAmount,
  isValidIsoDate,
} from '../apiResponse.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { normalizeCurrency, roundMoney } from '../core/money.js';
import { computeGoalProgress, computeGoalsPortfolio } from '../services/goalService.js';
import type { SavingsGoal, GoalPriority, Transaction } from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
}

export const goalsRouter = Router();

function mapGoalRow(r: Record<string, unknown>): SavingsGoal {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    title: String(r.title),
    targetAmount: Number(r.target_amount || 0),
    currentAmount: Number(r.current_amount || 0),
    targetDate: r.target_date ? String(r.target_date) : '',
    monthlyContribution: Number(r.monthly_contribution || 0),
    priority: (String(r.priority || 'MEDIUM') as GoalPriority) || 'MEDIUM',
    category: r.category ? String(r.category) : undefined,
    linkedAccountId: r.linked_account_id ? String(r.linked_account_id) : undefined,
    estimatedCompletionDate: r.estimated_completion_date ? String(r.estimated_completion_date) : '',
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

goalsRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const adapter = getDatabaseAdapter();

    const [goalRows, accounts] = await Promise.all([
      adapter.query(`SELECT * FROM goals WHERE user_id = $1 ORDER BY created_at DESC;`, [userId]),
      adapter.getAccountsForUser(userId),
    ]);

    const rawGoals = goalRows.map(mapGoalRow);
    const portfolio = computeGoalsPortfolio(rawGoals, accounts);

    return sendSuccess(res, 200, {
      goals: portfolio.goals,
      summary: portfolio.summary,
    });
  } catch {
    return sendError(res, 500, 'GOAL_FETCH_ERROR', 'Failed to retrieve goals.');
  }
});

goalsRouter.get('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const goalId = req.params.id;
    const adapter = getDatabaseAdapter();

    const goal = await adapter.getGoalForUser(goalId, userId);
    if (!goal) {
      return sendError(res, 404, 'GOAL_NOT_FOUND', 'Savings goal not found or inaccessible.');
    }

    const [accounts, contributions] = await Promise.all([
      adapter.getAccountsForUser(userId),
      adapter.getGoalContributionsForUser(goalId, userId),
    ]);
    const accountNameById = new Map(accounts.map((a) => [a.id, a.name]));
    const enriched = computeGoalProgress(goal, accountNameById);

    return sendSuccess(res, 200, { goal: enriched, contributions });
  } catch {
    return sendError(res, 500, 'GOAL_FETCH_ERROR', 'Failed to retrieve savings goal.');
  }
});

goalsRouter.post('/', idempotencyMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const {
      title,
      targetAmount,
      currentAmount = 0,
      targetDate,
      monthlyContribution = 0,
      priority = 'MEDIUM',
      category = 'General Savings',
      linkedAccountId,
    } = req.body || {};

    if (!title || typeof title !== 'string' || title.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Goal title is required.');
    }

    const parsedTarget = parsePositiveAmount(targetAmount, 'Target amount');
    if (parsedTarget.error) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedTarget.error);
    }

    const parsedCurrent = parseNonNegativeAmount(currentAmount, 'Current amount');
    if (parsedCurrent.error) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedCurrent.error);
    }

    const parsedMonthly = parseNonNegativeAmount(monthlyContribution, 'Monthly contribution');
    if (parsedMonthly.error) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedMonthly.error);
    }

    if (targetDate !== undefined && targetDate !== '' && !isValidIsoDate(targetDate)) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Invalid target date format. Must be YYYY-MM-DD.'
      );
    }

    const adapter = getDatabaseAdapter();
    let verifiedLinkedAccountId: string | undefined;
    let verifiedLinkedAccountName: string | undefined;
    if (linkedAccountId) {
      const acc = await adapter.getAccountForUser(String(linkedAccountId), userId);
      if (!acc) {
        return sendError(
          res,
          404,
          'ACCOUNT_NOT_FOUND',
          'Linked account not found or inaccessible.'
        );
      }
      verifiedLinkedAccountId = acc.id;
      verifiedLinkedAccountName = acc.name;
    }

    const validPriorities: GoalPriority[] = ['LOW', 'MEDIUM', 'HIGH'];
    const finalPriority = validPriorities.includes(priority) ? priority : 'MEDIUM';

    const goalId = 'goal-' + crypto.randomBytes(6).toString('hex');
    const now = new Date().toISOString();

    const remaining = Math.max(0, parsedTarget.value - parsedCurrent.value);
    const monthsNeeded = parsedMonthly.value > 0 ? Math.ceil(remaining / parsedMonthly.value) : 12;
    const estDate = new Date();
    estDate.setMonth(estDate.getMonth() + monthsNeeded);
    const resolvedTargetDate =
      targetDate && isValidIsoDate(targetDate) ? targetDate : estDate.toISOString().split('T')[0];

    const newGoal: SavingsGoal = {
      id: goalId,
      userId,
      title: title.trim(),
      targetAmount: roundMoney(parsedTarget.value),
      currentAmount: roundMoney(parsedCurrent.value),
      targetDate: resolvedTargetDate,
      monthlyContribution: roundMoney(parsedMonthly.value),
      priority: finalPriority,
      category: String(category || 'General Savings').trim(),
      linkedAccountId: verifiedLinkedAccountId,
      linkedAccountName: verifiedLinkedAccountName,
      estimatedCompletionDate: estDate.toISOString().split('T')[0],
      createdAt: now,
      updatedAt: now,
    };

    await adapter.saveGoal(newGoal);
    db.goals.set(goalId, newGoal);

    const profile = await adapter.getProfileForUser(userId);
    const curr = normalizeCurrency(profile?.preferredCurrency || 'INR', 'INR');
    db.recordAuditEvent({
      userId,
      eventType: 'GOAL_CREATED',
      description: `Created savings goal "${newGoal.title}" (Target: ${newGoal.targetAmount} ${curr}).`,
    });

    const accounts = await adapter.getAccountsForUser(userId);
    const accountNameById = new Map(accounts.map((a) => [a.id, a.name]));
    const enriched = computeGoalProgress(newGoal, accountNameById);
    return sendSuccess(res, 201, { goal: enriched }, 'Savings goal created.');
  } catch {
    return sendError(res, 500, 'GOAL_CREATE_ERROR', 'Failed to create savings goal.');
  }
});

async function handleUpdateGoal(req: AuthenticatedRequest, res: Response) {
  try {
    const userId = req.userId!;
    const goalId = req.params.id;
    const adapter = getDatabaseAdapter();

    const goal = await adapter.getGoalForUser(goalId, userId);
    if (!goal) {
      return sendError(res, 404, 'GOAL_NOT_FOUND', 'Savings goal not found or inaccessible.');
    }

    const {
      title,
      targetAmount,
      currentAmount,
      targetDate,
      monthlyContribution,
      priority,
      category,
      linkedAccountId,
    } = req.body || {};

    if (title !== undefined) {
      if (typeof title !== 'string' || title.trim() === '') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Goal title cannot be empty.');
      }
      goal.title = title.trim();
    }

    if (targetAmount !== undefined) {
      const parsed = parsePositiveAmount(targetAmount, 'Target amount');
      if (parsed.error) return sendError(res, 400, 'VALIDATION_ERROR', parsed.error);
      goal.targetAmount = roundMoney(parsed.value);
    }

    if (currentAmount !== undefined) {
      const parsed = parseNonNegativeAmount(currentAmount, 'Current amount');
      if (parsed.error) return sendError(res, 400, 'VALIDATION_ERROR', parsed.error);
      goal.currentAmount = roundMoney(parsed.value);
    }

    if (monthlyContribution !== undefined) {
      const parsed = parseNonNegativeAmount(monthlyContribution, 'Monthly contribution');
      if (parsed.error) return sendError(res, 400, 'VALIDATION_ERROR', parsed.error);
      goal.monthlyContribution = roundMoney(parsed.value);
    }

    if (targetDate !== undefined) {
      if (!isValidIsoDate(targetDate)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid target date format. Must be YYYY-MM-DD.'
        );
      }
      goal.targetDate = targetDate;
    }

    if (priority !== undefined) {
      const validPriorities: GoalPriority[] = ['LOW', 'MEDIUM', 'HIGH'];
      if (!validPriorities.includes(priority)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Priority must be LOW, MEDIUM, or HIGH.');
      }
      goal.priority = priority;
    }

    if (category !== undefined) {
      goal.category = String(category).trim();
    }

    if (linkedAccountId !== undefined) {
      if (!linkedAccountId) {
        goal.linkedAccountId = undefined;
      } else {
        const acc = await adapter.getAccountForUser(String(linkedAccountId), userId);
        if (!acc) {
          return sendError(
            res,
            404,
            'ACCOUNT_NOT_FOUND',
            'Linked account not found or inaccessible.'
          );
        }
        goal.linkedAccountId = acc.id;
      }
    }

    const remaining = Math.max(0, goal.targetAmount - goal.currentAmount);
    if (goal.monthlyContribution && goal.monthlyContribution > 0) {
      const monthsNeeded = Math.ceil(remaining / goal.monthlyContribution);
      const estDate = new Date();
      estDate.setMonth(estDate.getMonth() + monthsNeeded);
      goal.estimatedCompletionDate = estDate.toISOString().split('T')[0];
    }

    const now = new Date().toISOString();
    goal.updatedAt = now;

    await adapter.saveGoal(goal);
    db.goals.set(goalId, goal);

    db.recordAuditEvent({
      userId,
      eventType: 'GOAL_UPDATED',
      description: `Updated savings goal "${goal.title}".`,
    });

    const accounts = await adapter.getAccountsForUser(userId);
    const accountNameById = new Map(accounts.map((a) => [a.id, a.name]));
    const enriched = computeGoalProgress(goal, accountNameById);
    return sendSuccess(res, 200, { goal: enriched }, 'Savings goal updated.');
  } catch {
    return sendError(res, 500, 'GOAL_UPDATE_ERROR', 'Failed to update savings goal.');
  }
}

goalsRouter.patch('/:id', handleUpdateGoal);
goalsRouter.put('/:id', handleUpdateGoal);

goalsRouter.delete('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const goalId = req.params.id;
    const adapter = getDatabaseAdapter();

    const goal = await adapter.getGoalForUser(goalId, userId);
    if (!goal) {
      return sendError(res, 404, 'GOAL_NOT_FOUND', 'Savings goal not found or inaccessible.');
    }

    await adapter.deleteGoal(goalId, userId);
    db.goals.delete(goalId);

    db.recordAuditEvent({
      userId,
      eventType: 'GOAL_DELETED',
      description: `Removed savings goal "${goal.title}".`,
    });

    return sendSuccess(res, 200, { id: goalId }, 'Savings goal deleted.');
  } catch {
    return sendError(res, 500, 'GOAL_DELETE_ERROR', 'Failed to delete savings goal.');
  }
});

/**
 * Atomic Savings Goal Contribution.
 * - Without accountId: earmarks progress inside existing portfolio without double-counting Net Worth.
 * - With accountId: debits the source account atomically via an ADJUSTMENT (DEBIT) ledger entry
 *   so account balance reconciles without distorting Monthly Expenses or Budgets.
 */
goalsRouter.post(
  '/:id/contribute',
  idempotencyMiddleware,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.userId!;
      const goalId = req.params.id;
      const adapter = getDatabaseAdapter();

      const goal = await adapter.getGoalForUser(goalId, userId);
      if (!goal) {
        return sendError(res, 404, 'GOAL_NOT_FOUND', 'Savings goal not found or inaccessible.');
      }

      const { amount, accountId, notes, date } = req.body || {};
      const parsedAmount = parsePositiveAmount(amount, 'Contribution amount');
      if (parsedAmount.error) {
        return sendError(res, 400, 'VALIDATION_ERROR', parsedAmount.error);
      }

      if (date !== undefined && !isValidIsoDate(date)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid date format. Must be YYYY-MM-DD.');
      }

      const effectiveDate = date || new Date().toISOString().split('T')[0];
      const nowIso = new Date().toISOString();
      const contributionId = 'gcnt-' + crypto.randomBytes(6).toString('hex');
      const exactAmount = roundMoney(parsedAmount.value);

      let targetAccount = undefined;
      let newTx: Transaction | undefined;
      let onChainRecord = undefined;

      if (accountId) {
        const acc = await adapter.getAccountForUser(String(accountId), userId);
        if (!acc) {
          return sendError(
            res,
            404,
            'ACCOUNT_NOT_FOUND',
            'Source account not found or inaccessible.'
          );
        }
        if (acc.status === 'CLOSED') {
          return sendError(
            res,
            409,
            'ACCOUNT_ARCHIVED',
            'Cannot debit an archived account for a goal contribution.'
          );
        }
        targetAccount = acc;
        const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
        const canonicalData = {
          id: txId,
          userId,
          date: effectiveDate,
          amount: exactAmount,
          type: 'ADJUSTMENT' as const,
          category: 'Investment' as const,
          merchant: `Goal: ${goal.title}`,
        };
        const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
        const anchored = await blockchainAdapter.appendRecordAtomic({
          eventType: 'TRANSACTION_RECORDED',
          recordId: txId,
          sha256Hash: blockchainHash,
          userId,
        });
        onChainRecord = anchored.record;

        newTx = {
          id: txId,
          userId,
          accountId: acc.id,
          accountName: acc.name,
          date: effectiveDate,
          description: `Savings Goal Contribution: ${goal.title}`,
          cleanDescription: `Goal Contribution - ${goal.title}`,
          amount: exactAmount,
          type: 'ADJUSTMENT',
          adjustmentDirection: 'DEBIT',
          category: 'Investment',
          paymentMethod: 'Bank Transfer',
          merchant: goal.title,
          notes: notes ? String(notes).trim() : `Funded goal "${goal.title}"`,
          source: 'MANUAL',
          aiConfidence: 100,
          aiPredictedCategory: 'Investment',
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

      const contribResult = await adapter.contributeGoalAtomic({
        goalId: goal.id,
        userId,
        amount: exactAmount,
        contributionId,
        date: effectiveDate,
        notes: notes ? String(notes).trim() : undefined,
        transaction: newTx,
        account: targetAccount,
        auditEvent: {
          id: 'aud-' + crypto.randomBytes(6).toString('hex'),
          userId,
          eventType: 'GOAL_CONTRIBUTION',
          description: `Contributed ${exactAmount} ${curr} toward goal "${goal.title}".`,
          timestamp: nowIso,
          ipAddress: req.ip || '127.0.0.1',
          userAgent: String(req.headers['user-agent'] || 'Web Client').slice(0, 120),
          blockchainTxId: newTx?.blockchainHash,
        },
        ledgerRecord: onChainRecord,
      });

      goal.currentAmount = contribResult.updatedGoalAmount;
      goal.updatedAt = nowIso;
      db.goals.set(goalId, goal);

      if (newTx) {
        db.transactions.set(newTx.id, newTx);
      }
      if (targetAccount && contribResult.updatedBalance !== undefined) {
        targetAccount.currentBalance = contribResult.updatedBalance;
        targetAccount.availableBalance =
          contribResult.updatedAvailableBalance ?? contribResult.updatedBalance;
        db.accounts.set(targetAccount.id, targetAccount);
      }

      const accounts = await adapter.getAccountsForUser(userId);
      const accountNameById = new Map(accounts.map((a) => [a.id, a.name]));
      const enriched = computeGoalProgress(goal, accountNameById);
      return sendSuccess(
        res,
        200,
        {
          goal: enriched,
          contributionId,
          updatedAccountBalance: contribResult.updatedBalance,
        },
        `Successfully contributed ${exactAmount} ${curr} to "${goal.title}".`
      );
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message || '';
      if (msg === 'ACCOUNT_ARCHIVED') {
        return sendError(res, 409, 'ACCOUNT_ARCHIVED', 'Cannot debit an archived account.');
      }
      if (msg === 'TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED') {
        return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Source account not found.');
      }
      return sendError(res, 500, 'GOAL_CONTRIBUTE_ERROR', 'Failed to record contribution.');
    }
  }
);

/**
 * Atomic Savings Goal Withdrawal.
 * - Acquires FOR UPDATE row lock on goal and rejects overdraft (400 INSUFFICIENT_GOAL_BALANCE).
 * - Optionally credits a destination account via ADJUSTMENT (CREDIT) without inflating Income.
 */
goalsRouter.post(
  '/:id/withdraw',
  idempotencyMiddleware,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.userId!;
      const goalId = req.params.id;
      const adapter = getDatabaseAdapter();

      const goal = await adapter.getGoalForUser(goalId, userId);
      if (!goal) {
        return sendError(res, 404, 'GOAL_NOT_FOUND', 'Savings goal not found or inaccessible.');
      }

      const { amount, accountId, notes, date } = req.body || {};
      const parsedAmount = parsePositiveAmount(amount, 'Withdrawal amount');
      if (parsedAmount.error) {
        return sendError(res, 400, 'VALIDATION_ERROR', parsedAmount.error);
      }

      if (date !== undefined && !isValidIsoDate(date)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid date format. Must be YYYY-MM-DD.');
      }

      const exactAmount = roundMoney(parsedAmount.value);
      if (exactAmount > goal.currentAmount) {
        return sendError(
          res,
          400,
          'INSUFFICIENT_GOAL_BALANCE',
          `Cannot withdraw ${exactAmount} from "${goal.title}" (available saved balance: ${goal.currentAmount}).`
        );
      }

      const effectiveDate = date || new Date().toISOString().split('T')[0];
      const nowIso = new Date().toISOString();
      const withdrawalId = 'gwdr-' + crypto.randomBytes(6).toString('hex');

      let targetAccount = undefined;
      let newTx: Transaction | undefined;
      let onChainRecord = undefined;

      if (accountId) {
        const acc = await adapter.getAccountForUser(String(accountId), userId);
        if (!acc) {
          return sendError(
            res,
            404,
            'ACCOUNT_NOT_FOUND',
            'Destination account not found or inaccessible.'
          );
        }
        if (acc.status === 'CLOSED') {
          return sendError(
            res,
            409,
            'ACCOUNT_ARCHIVED',
            'Cannot credit an archived account for a goal withdrawal.'
          );
        }
        targetAccount = acc;
        const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
        const canonicalData = {
          id: txId,
          userId,
          date: effectiveDate,
          amount: exactAmount,
          type: 'ADJUSTMENT' as const,
          category: 'Investment' as const,
          merchant: `Goal: ${goal.title}`,
        };
        const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
        const anchored = await blockchainAdapter.appendRecordAtomic({
          eventType: 'TRANSACTION_RECORDED',
          recordId: txId,
          sha256Hash: blockchainHash,
          userId,
        });
        onChainRecord = anchored.record;

        newTx = {
          id: txId,
          userId,
          accountId: acc.id,
          accountName: acc.name,
          date: effectiveDate,
          description: `Savings Goal Withdrawal: ${goal.title}`,
          cleanDescription: `Goal Withdrawal - ${goal.title}`,
          amount: exactAmount,
          type: 'ADJUSTMENT',
          adjustmentDirection: 'CREDIT',
          category: 'Investment',
          paymentMethod: 'Bank Transfer',
          merchant: goal.title,
          notes: notes ? String(notes).trim() : `Withdrew from goal "${goal.title}"`,
          source: 'MANUAL',
          aiConfidence: 100,
          aiPredictedCategory: 'Investment',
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

      const withdrawResult = await adapter.withdrawGoalAtomic({
        goalId: goal.id,
        userId,
        amount: exactAmount,
        contributionId: withdrawalId,
        date: effectiveDate,
        notes: notes ? String(notes).trim() : undefined,
        transaction: newTx,
        account: targetAccount,
        auditEvent: {
          id: 'aud-' + crypto.randomBytes(6).toString('hex'),
          userId,
          eventType: 'GOAL_WITHDRAWAL',
          description: `Withdrew ${exactAmount} ${curr} from goal "${goal.title}".`,
          timestamp: nowIso,
          ipAddress: req.ip || '127.0.0.1',
          userAgent: String(req.headers['user-agent'] || 'Web Client').slice(0, 120),
          blockchainTxId: newTx?.blockchainHash,
        },
        ledgerRecord: onChainRecord,
      });

      goal.currentAmount = withdrawResult.updatedGoalAmount;
      goal.updatedAt = nowIso;
      db.goals.set(goalId, goal);

      if (newTx) {
        db.transactions.set(newTx.id, newTx);
      }
      if (targetAccount && withdrawResult.updatedBalance !== undefined) {
        targetAccount.currentBalance = withdrawResult.updatedBalance;
        targetAccount.availableBalance =
          withdrawResult.updatedAvailableBalance ?? withdrawResult.updatedBalance;
        db.accounts.set(targetAccount.id, targetAccount);
      }

      const accounts = await adapter.getAccountsForUser(userId);
      const accountNameById = new Map(accounts.map((a) => [a.id, a.name]));
      const enriched = computeGoalProgress(goal, accountNameById);
      return sendSuccess(
        res,
        200,
        {
          goal: enriched,
          withdrawalId,
          updatedAccountBalance: withdrawResult.updatedBalance,
        },
        `Successfully withdrew ${exactAmount} ${curr} from "${goal.title}".`
      );
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message || '';
      if (msg === 'INSUFFICIENT_GOAL_BALANCE') {
        return sendError(
          res,
          400,
          'INSUFFICIENT_GOAL_BALANCE',
          'Withdrawal exceeds the goal’s current saved balance.'
        );
      }
      if (msg === 'ACCOUNT_ARCHIVED') {
        return sendError(res, 409, 'ACCOUNT_ARCHIVED', 'Cannot credit an archived account.');
      }
      if (msg === 'TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED') {
        return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Destination account not found.');
      }
      return sendError(res, 500, 'GOAL_WITHDRAW_ERROR', 'Failed to record goal withdrawal.');
    }
  }
);
