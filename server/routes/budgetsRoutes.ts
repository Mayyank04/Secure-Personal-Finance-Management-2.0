import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { sendSuccess, sendError, parseNonNegativeAmount } from '../apiResponse.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { normalizeCurrency, roundMoney } from '../core/money.js';
import { computeBudgetsWithRollover, normalizeCategoryBudgets } from '../services/budgetService.js';
import type { Budget, Transaction } from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
}

export const budgetsRouter = Router();

function mapBudgetRow(r: Record<string, unknown>): Budget {
  let rawCats: unknown = [];
  if (r.category_budgets_json) {
    try {
      rawCats = JSON.parse(String(r.category_budgets_json));
    } catch {
      rawCats = [];
    }
  }
  let thresholds = { normal: 80, high: 90, exceeded: 100 };
  if (r.alert_thresholds_json) {
    try {
      const parsed = JSON.parse(String(r.alert_thresholds_json));
      thresholds = {
        normal: Number(parsed?.normal ?? 80),
        high: Number(parsed?.high ?? 90),
        exceeded: Number(parsed?.exceeded ?? 100),
      };
    } catch {
      // default thresholds
    }
  }
  return {
    id: String(r.id),
    userId: String(r.user_id),
    month: String(r.month),
    totalBudget: Number(r.total_budget || 0),
    categoryBudgets: normalizeCategoryBudgets(rawCats),
    rolloverEnabled: Boolean(r.rollover_enabled),
    alertThresholds: thresholds,
    createdAt: String(r.created_at || new Date().toISOString()),
    updatedAt: String(r.updated_at || new Date().toISOString()),
  };
}

function mapTransactionRow(r: Record<string, unknown>): Transaction {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    accountId: r.account_id ? String(r.account_id) : undefined,
    date: String(r.date),
    description: String(r.description || ''),
    amount: Number(r.amount || 0),
    type: String(r.type || 'EXPENSE') as Transaction['type'],
    category: String(r.category || 'Other') as Transaction['category'],
    paymentMethod: String(r.payment_method || 'Bank Transfer') as Transaction['paymentMethod'],
    merchant: String(r.merchant || ''),
    aiConfidence: Number(r.ai_confidence ?? 95),
    transferGroupId: r.transfer_group_id ? String(r.transfer_group_id) : undefined,
    transferDirection: r.transfer_direction
      ? (String(r.transfer_direction) as 'OUT' | 'IN')
      : undefined,
    adjustmentDirection: r.adjustment_direction
      ? (String(r.adjustment_direction) as 'CREDIT' | 'DEBIT')
      : undefined,
    isReversed: Boolean(r.is_reversed),
    blockchainHash: String(r.blockchain_hash || ''),
    blockNumber: Number(r.block_number || 0),
    blockchainVerified: Boolean(r.blockchain_verified ?? true),
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.updated_at || ''),
  };
}

async function loadAuthoritativeEnrichedBudgets(userId: string) {
  const adapter = getDatabaseAdapter();
  const [budgetRows, txRows, accounts, profile] = await Promise.all([
    adapter.query(`SELECT * FROM budgets WHERE user_id = $1 ORDER BY month DESC;`, [userId]),
    adapter.query(`SELECT * FROM transactions WHERE user_id = $1 ORDER BY date DESC;`, [userId]),
    adapter.getAccountsForUser(userId),
    adapter.getProfileForUser(userId),
  ]);

  const budgets = budgetRows.map(mapBudgetRow);
  const transactions = txRows.map(mapTransactionRow);
  const preferredCurrency = normalizeCurrency(profile?.preferredCurrency || 'INR', 'INR');

  return {
    preferredCurrency,
    enrichedBudgets: computeBudgetsWithRollover({
      budgets,
      transactions,
      accounts,
      preferredCurrency,
    }),
  };
}

function validateAlertThresholds(
  raw: unknown
):
  | { ok: true; value: { normal: number; high: number; exceeded: number } }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: true, value: { normal: 80, high: 90, exceeded: 100 } };
  }
  const obj = raw as Record<string, unknown>;
  const normal = Number(obj.normal ?? 80);
  const high = Number(obj.high ?? 90);
  const exceeded = Number(obj.exceeded ?? 100);
  if (
    !Number.isFinite(normal) ||
    !Number.isFinite(high) ||
    !Number.isFinite(exceeded) ||
    normal <= 0 ||
    high <= normal ||
    exceeded < high ||
    exceeded > 200
  ) {
    return {
      ok: false,
      error: 'Alert thresholds must satisfy 0 < normal < high <= exceeded (e.g., 80 / 90 / 100).',
    };
  }
  return { ok: true, value: { normal, high, exceeded } };
}

budgetsRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { enrichedBudgets, preferredCurrency } = await loadAuthoritativeEnrichedBudgets(userId);
    return sendSuccess(res, 200, {
      currency: preferredCurrency,
      budgets: enrichedBudgets,
    });
  } catch {
    return sendError(res, 500, 'BUDGET_FETCH_ERROR', 'Failed to retrieve budgets.');
  }
});

budgetsRouter.get('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const budgetId = req.params.id;
    const { enrichedBudgets } = await loadAuthoritativeEnrichedBudgets(userId);
    const budget = enrichedBudgets.find((b) => b.id === budgetId);

    if (!budget) {
      return sendError(res, 404, 'BUDGET_NOT_FOUND', 'Budget not found or inaccessible.');
    }

    return sendSuccess(res, 200, { budget });
  } catch {
    return sendError(res, 500, 'BUDGET_FETCH_ERROR', 'Failed to retrieve budget.');
  }
});

budgetsRouter.post('/', idempotencyMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const {
      month = new Date().toISOString().slice(0, 7),
      totalBudget,
      categoryBudgets = [],
      rolloverEnabled = true,
      alertThresholds,
    } = req.body || {};

    const parsedTotal = parseNonNegativeAmount(totalBudget, 'Total budget');
    if (parsedTotal.error) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedTotal.error);
    }

    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Month must be a valid YYYY-MM period.');
    }

    const parsedThresholds = validateAlertThresholds(alertThresholds);
    if (!parsedThresholds.ok) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedThresholds.error);
    }

    const normalizedCategories = normalizeCategoryBudgets(categoryBudgets);
    const adapter = getDatabaseAdapter();
    const profile = await adapter.getProfileForUser(userId);
    const curr = normalizeCurrency(profile?.preferredCurrency || 'INR', 'INR');

    const budgetId = 'bgt-' + crypto.randomBytes(6).toString('hex');
    const now = new Date().toISOString();

    const newBudget: Budget = {
      id: budgetId,
      userId,
      month,
      totalBudget: roundMoney(parsedTotal.value),
      categoryBudgets: normalizedCategories,
      rolloverEnabled: Boolean(rolloverEnabled),
      alertThresholds: parsedThresholds.value,
      createdAt: now,
      updatedAt: now,
    };

    await adapter.saveBudget(newBudget);
    db.budgets.set(budgetId, newBudget);

    db.recordAuditEvent({
      userId,
      eventType: 'BUDGET_CREATED',
      description: `Configured budget for ${month} with limit of ${newBudget.totalBudget} ${curr}.`,
    });

    const { enrichedBudgets } = await loadAuthoritativeEnrichedBudgets(userId);
    const enriched = enrichedBudgets.find((b) => b.id === budgetId) || newBudget;
    return sendSuccess(res, 201, { budget: enriched }, 'Budget configured successfully.');
  } catch {
    return sendError(res, 500, 'BUDGET_CREATE_ERROR', 'Failed to configure budget.');
  }
});

async function handleUpdateBudget(req: AuthenticatedRequest, res: Response) {
  try {
    const userId = req.userId!;
    const budgetId = req.params.id;
    const adapter = getDatabaseAdapter();

    const budget = await adapter.getBudgetForUser(budgetId, userId);
    if (!budget) {
      return sendError(res, 404, 'BUDGET_NOT_FOUND', 'Budget not found or inaccessible.');
    }

    const { totalBudget, categoryBudgets, rolloverEnabled, alertThresholds, month } =
      req.body || {};

    if (totalBudget !== undefined) {
      const parsed = parseNonNegativeAmount(totalBudget, 'Total budget');
      if (parsed.error) {
        return sendError(res, 400, 'VALIDATION_ERROR', parsed.error);
      }
      budget.totalBudget = roundMoney(parsed.value);
    }

    if (month !== undefined) {
      if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Month must be a valid YYYY-MM period.');
      }
      budget.month = month;
    }

    if (categoryBudgets !== undefined) {
      budget.categoryBudgets = normalizeCategoryBudgets(categoryBudgets);
    }

    if (rolloverEnabled !== undefined) {
      budget.rolloverEnabled = Boolean(rolloverEnabled);
    }

    if (alertThresholds !== undefined) {
      const parsedThresholds = validateAlertThresholds(alertThresholds);
      if (!parsedThresholds.ok) {
        return sendError(res, 400, 'VALIDATION_ERROR', parsedThresholds.error);
      }
      budget.alertThresholds = parsedThresholds.value;
    }

    const now = new Date().toISOString();
    budget.updatedAt = now;

    await adapter.saveBudget(budget);
    db.budgets.set(budgetId, budget);

    const profile = await adapter.getProfileForUser(userId);
    const curr = normalizeCurrency(profile?.preferredCurrency || 'INR', 'INR');
    db.recordAuditEvent({
      userId,
      eventType: 'BUDGET_UPDATED',
      description: `Updated budget for ${budget.month} (Total: ${budget.totalBudget} ${curr}).`,
    });

    const { enrichedBudgets } = await loadAuthoritativeEnrichedBudgets(userId);
    const enriched = enrichedBudgets.find((b) => b.id === budgetId) || budget;
    return sendSuccess(res, 200, { budget: enriched }, 'Budget updated successfully.');
  } catch {
    return sendError(res, 500, 'BUDGET_UPDATE_ERROR', 'Failed to update budget.');
  }
}

budgetsRouter.patch('/:id', handleUpdateBudget);
budgetsRouter.put('/:id', handleUpdateBudget);

budgetsRouter.delete('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const budgetId = req.params.id;
    const adapter = getDatabaseAdapter();

    const budget = await adapter.getBudgetForUser(budgetId, userId);
    if (!budget) {
      return sendError(res, 404, 'BUDGET_NOT_FOUND', 'Budget not found or inaccessible.');
    }

    await adapter.deleteBudget(budgetId, userId);
    db.budgets.delete(budgetId);

    db.recordAuditEvent({
      userId,
      eventType: 'BUDGET_DELETED',
      description: `Removed budget for ${budget.month}.`,
    });

    return sendSuccess(res, 200, { id: budgetId }, 'Budget removed successfully.');
  } catch {
    return sendError(res, 500, 'BUDGET_DELETE_ERROR', 'Failed to delete budget.');
  }
});
