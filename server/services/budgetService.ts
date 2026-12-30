import { fromMinorUnits, normalizeCurrency, toMinorUnits } from '../core/money.js';
import type { Budget, FinancialAccount, Transaction, TransactionCategory } from '../types.js';

export type BudgetStatus = 'ZERO_BUDGET' | 'ON_TRACK' | 'CAUTION' | 'CRITICAL' | 'EXCEEDED';

export interface BudgetAlertItem {
  scope: 'OVERALL' | 'CATEGORY';
  category?: string;
  severity: 'CAUTION' | 'CRITICAL' | 'EXCEEDED';
  utilizationPct: number;
  spent: number;
  limit: number;
  overage: number;
  message: string;
}

export interface EnrichedCategoryBudget {
  category: TransactionCategory;
  allocatedAmount: number;
  allocated: number;
  spent: number;
  remaining: number;
  overage: number;
  utilizationPct: number;
  status: BudgetStatus;
}

export interface BudgetProjection {
  daysElapsed: number;
  daysInMonth: number;
  daysRemaining: number;
  dailyBurnRate: number;
  projectedMonthEndTotal: number;
  projectedVariance: number;
  isCurrentMonth: boolean;
}

export interface EnrichedBudget extends Omit<Budget, 'categoryBudgets'> {
  currency: string;
  categoryBudgets: EnrichedCategoryBudget[];
  rolloverCarryIn: number;
  effectiveBudget: number;
  spentAmount: number;
  remainingAmount: number;
  overspendAmount: number;
  progressPercent: number;
  status: BudgetStatus;
  alerts: BudgetAlertItem[];
  allocationTotal: number;
  isAllocationOverCap: boolean;
  excludedForeignCurrency: {
    count: number;
    currencies: string[];
    totalByCurrency: Record<string, number>;
  };
  accountingRules: {
    expensesIncluded: true;
    refundsNettedCommutatively: true;
    transfersExcluded: true;
    adjustmentsExcluded: true;
    incomeExcluded: true;
  };
  projection: BudgetProjection;
}

/**
 * Normalizes both array-form ([{ category, allocatedAmount | allocated }]) and
 * legacy object-map ({ Groceries: 500 }) budget allocations into canonical array entries.
 */
export function normalizeCategoryBudgets(
  raw: unknown
): Array<{ category: TransactionCategory; allocatedAmount: number }> {
  if (Array.isArray(raw)) {
    const out: Array<{ category: TransactionCategory; allocatedAmount: number }> = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const cat = String(rec.category || '').trim();
      if (!cat) continue;
      const rawAmt = Number(rec.allocatedAmount ?? rec.allocated ?? rec.amount ?? 0);
      const amt = Number.isFinite(rawAmt) && rawAmt >= 0 ? fromMinorUnits(toMinorUnits(rawAmt)) : 0;
      out.push({ category: cat as TransactionCategory, allocatedAmount: amt });
    }
    return out;
  }

  if (raw && typeof raw === 'object') {
    const out: Array<{ category: TransactionCategory; allocatedAmount: number }> = [];
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      const cat = key.trim();
      if (!cat) continue;
      const rawAmt = Number(val ?? 0);
      const amt = Number.isFinite(rawAmt) && rawAmt >= 0 ? fromMinorUnits(toMinorUnits(rawAmt)) : 0;
      out.push({ category: cat as TransactionCategory, allocatedAmount: amt });
    }
    return out;
  }

  return [];
}

export function getPreviousMonthKey(monthKey: string): string {
  const [yStr, mStr] = monthKey.split('-');
  const year = Number(yStr);
  const month = Number(mStr); // 1-12
  if (!Number.isFinite(year) || !Number.isFinite(month)) return monthKey;
  const dt = new Date(Date.UTC(year, month - 2, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function getDaysInMonth(monthKey: string): number {
  const [yStr, mStr] = monthKey.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return 30;
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function classifyStatus(
  spentMinor: number,
  limitMinor: number,
  normalPct: number,
  highPct: number
): { status: BudgetStatus; utilizationPct: number } {
  if (limitMinor <= 0) {
    if (spentMinor > 0) {
      return { status: 'EXCEEDED', utilizationPct: 100 };
    }
    return { status: 'ZERO_BUDGET', utilizationPct: 0 };
  }

  const rawPct = Math.round((spentMinor / limitMinor) * 100);
  if (spentMinor > limitMinor) {
    return { status: 'EXCEEDED', utilizationPct: rawPct };
  }
  if (rawPct >= highPct) {
    return { status: 'CRITICAL', utilizationPct: rawPct };
  }
  if (rawPct >= normalPct) {
    return { status: 'CAUTION', utilizationPct: rawPct };
  }
  return { status: 'ON_TRACK', utilizationPct: rawPct };
}

interface MonthSpendBreakdown {
  netSpentMinor: number;
  byCategoryNetMinor: Map<string, number>;
  excludedForeignCount: number;
  excludedForeignMinorByCurrency: Map<string, number>;
}

/**
 * Computes exact minor-unit net spending for a specific YYYY-MM month.
 * Accounting rules:
 * - EXPENSE within [YYYY-MM-01 .. YYYY-MM-lastDay] adds to spending.
 * - REFUND within the same month nets commutatively against spending (clamped at 0 AFTER summing all rows).
 * - TRANSFER, INCOME, and ADJUSTMENT are strictly excluded.
 * - Transactions belonging to an account with a currency != preferredCurrency are excluded from single-currency budget sums and explicitly reported.
 */
function computeMonthSpending(
  monthKey: string,
  transactions: Transaction[],
  accountCurrencyById: Map<string, string>,
  preferredCurrency: string
): MonthSpendBreakdown {
  const days = getDaysInMonth(monthKey);
  const startBound = `${monthKey}-01`;
  const endBound = `${monthKey}-${String(days).padStart(2, '0')}`;

  let expRawMinor = 0;
  let refMinor = 0;
  const catSignedMinor = new Map<string, number>();

  let excludedForeignCount = 0;
  const excludedForeignMinorByCurrency = new Map<string, number>();

  for (const tx of transactions) {
    const d = String(tx.date || '').slice(0, 10);
    if (d < startBound || d > endBound) continue;

    const txType = String(tx.type || 'EXPENSE').toUpperCase();
    if (txType !== 'EXPENSE' && txType !== 'REFUND') {
      // TRANSFER, INCOME, and ADJUSTMENT strictly excluded from budgets
      continue;
    }

    const amtMinor = toMinorUnits(Math.abs(tx.amount || 0));
    const accCurrency = tx.accountId ? accountCurrencyById.get(tx.accountId) : undefined;
    if (accCurrency && accCurrency !== preferredCurrency) {
      excludedForeignCount += 1;
      const curPrev = excludedForeignMinorByCurrency.get(accCurrency) || 0;
      const delta = txType === 'EXPENSE' ? amtMinor : -amtMinor;
      excludedForeignMinorByCurrency.set(accCurrency, Math.max(0, curPrev + delta));
      continue;
    }

    const catKey = String(tx.category || 'Other').toLowerCase();
    if (txType === 'EXPENSE') {
      expRawMinor += amtMinor;
      catSignedMinor.set(catKey, (catSignedMinor.get(catKey) || 0) + amtMinor);
    } else if (txType === 'REFUND') {
      refMinor += amtMinor;
      catSignedMinor.set(catKey, (catSignedMinor.get(catKey) || 0) - amtMinor);
    }
  }

  const byCategoryNetMinor = new Map<string, number>();
  for (const [k, v] of catSignedMinor.entries()) {
    byCategoryNetMinor.set(k, Math.max(0, v));
  }

  return {
    netSpentMinor: Math.max(0, expRawMinor - refMinor),
    byCategoryNetMinor,
    excludedForeignCount,
    excludedForeignMinorByCurrency,
  };
}

/**
 * Authoritatively computes all user budgets in chronological order so rollover
 * carry-in derives exclusively from an existing immediately preceding month's unspent cap.
 */
export function computeBudgetsWithRollover(input: {
  budgets: Budget[];
  transactions: Transaction[];
  accounts: FinancialAccount[];
  preferredCurrency: string;
  now?: Date;
}): EnrichedBudget[] {
  const now = input.now || new Date();
  const preferredCurrency = normalizeCurrency(input.preferredCurrency || 'INR', 'INR');
  const accountCurrencyById = new Map<string, string>();
  for (const acc of input.accounts) {
    accountCurrencyById.set(
      acc.id,
      normalizeCurrency(acc.currency || preferredCurrency, preferredCurrency)
    );
  }

  // Sort ascending by month so consecutive rollover chains resolve deterministically
  const ascending = [...input.budgets].sort((a, b) => a.month.localeCompare(b.month));
  const unspentByMonthMinor = new Map<string, number>();
  const enrichedAsc: EnrichedBudget[] = [];

  const todayYear = now.getUTCFullYear();
  const todayMonthKey = `${todayYear}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const todayDay = now.getUTCDate();

  for (const budget of ascending) {
    const thresholds = {
      normal: Number(budget.alertThresholds?.normal ?? 80),
      high: Number(budget.alertThresholds?.high ?? 90),
      exceeded: Number(budget.alertThresholds?.exceeded ?? 100),
    };

    const prevMonth = getPreviousMonthKey(budget.month);
    const rolloverCarryInMinor = budget.rolloverEnabled
      ? Math.max(0, unspentByMonthMinor.get(prevMonth) || 0)
      : 0;

    const baseBudgetMinor = toMinorUnits(Math.max(0, budget.totalBudget || 0));
    const effectiveBudgetMinor = baseBudgetMinor + rolloverCarryInMinor;

    const spend = computeMonthSpending(
      budget.month,
      input.transactions,
      accountCurrencyById,
      preferredCurrency
    );

    const remainingMinor = Math.max(0, effectiveBudgetMinor - spend.netSpentMinor);
    const overspendMinor = Math.max(0, spend.netSpentMinor - effectiveBudgetMinor);
    unspentByMonthMinor.set(budget.month, remainingMinor);

    const overall = classifyStatus(
      spend.netSpentMinor,
      effectiveBudgetMinor,
      thresholds.normal,
      thresholds.high
    );

    const normalizedCats = normalizeCategoryBudgets(budget.categoryBudgets);
    const alerts: BudgetAlertItem[] = [];

    if (
      overall.status === 'EXCEEDED' ||
      overall.status === 'CRITICAL' ||
      overall.status === 'CAUTION'
    ) {
      alerts.push({
        scope: 'OVERALL',
        severity: overall.status,
        utilizationPct: overall.utilizationPct,
        spent: fromMinorUnits(spend.netSpentMinor),
        limit: fromMinorUnits(effectiveBudgetMinor),
        overage: fromMinorUnits(overspendMinor),
        message:
          overall.status === 'EXCEEDED'
            ? effectiveBudgetMinor === 0
              ? `Spending recorded against a zero-budget cap for ${budget.month}.`
              : `Monthly budget exceeded by ${fromMinorUnits(overspendMinor).toFixed(2)} ${preferredCurrency}.`
            : overall.status === 'CRITICAL'
              ? `Monthly budget reached ${overall.utilizationPct}% (above ${thresholds.high}% critical threshold).`
              : `Monthly budget reached ${overall.utilizationPct}% (above ${thresholds.normal}% caution threshold).`,
      });
    }

    let allocationTotalMinor = 0;
    const enrichedCategories: EnrichedCategoryBudget[] = normalizedCats.map((cb) => {
      const allocMinor = toMinorUnits(cb.allocatedAmount);
      allocationTotalMinor += allocMinor;
      const catSpentMinor = spend.byCategoryNetMinor.get(cb.category.toLowerCase()) || 0;
      const catRemainingMinor = Math.max(0, allocMinor - catSpentMinor);
      const catOverageMinor = Math.max(0, catSpentMinor - allocMinor);
      const catClass = classifyStatus(
        catSpentMinor,
        allocMinor,
        thresholds.normal,
        thresholds.high
      );

      if (
        catClass.status === 'EXCEEDED' ||
        catClass.status === 'CRITICAL' ||
        catClass.status === 'CAUTION'
      ) {
        alerts.push({
          scope: 'CATEGORY',
          category: cb.category,
          severity: catClass.status,
          utilizationPct: catClass.utilizationPct,
          spent: fromMinorUnits(catSpentMinor),
          limit: fromMinorUnits(allocMinor),
          overage: fromMinorUnits(catOverageMinor),
          message:
            catClass.status === 'EXCEEDED'
              ? `${cb.category} exceeded its allocation by ${fromMinorUnits(catOverageMinor).toFixed(2)} ${preferredCurrency}.`
              : `${cb.category} reached ${catClass.utilizationPct}% of its monthly limit.`,
        });
      }

      return {
        category: cb.category,
        allocatedAmount: fromMinorUnits(allocMinor),
        allocated: fromMinorUnits(allocMinor),
        spent: fromMinorUnits(catSpentMinor),
        remaining: fromMinorUnits(catRemainingMinor),
        overage: fromMinorUnits(catOverageMinor),
        utilizationPct: catClass.utilizationPct,
        status: catClass.status,
      };
    });

    // Calendar-accurate pacing projection
    const daysInMonth = getDaysInMonth(budget.month);
    const isCurrentMonth = budget.month === todayMonthKey;
    const isPastMonth = budget.month < todayMonthKey;
    const daysElapsed = isPastMonth
      ? daysInMonth
      : isCurrentMonth
        ? Math.min(todayDay, daysInMonth)
        : 0;
    const daysRemaining = Math.max(0, daysInMonth - daysElapsed);
    const dailyBurnMinor = daysElapsed > 0 ? Math.round(spend.netSpentMinor / daysElapsed) : 0;
    const projectedEndMinor = isPastMonth
      ? spend.netSpentMinor
      : isCurrentMonth
        ? spend.netSpentMinor + dailyBurnMinor * daysRemaining
        : 0;

    const totalByCurrency: Record<string, number> = {};
    for (const [curr, minor] of spend.excludedForeignMinorByCurrency.entries()) {
      totalByCurrency[curr] = fromMinorUnits(minor);
    }

    enrichedAsc.push({
      ...budget,
      currency: preferredCurrency,
      alertThresholds: thresholds,
      categoryBudgets: enrichedCategories,
      rolloverCarryIn: fromMinorUnits(rolloverCarryInMinor),
      effectiveBudget: fromMinorUnits(effectiveBudgetMinor),
      spentAmount: fromMinorUnits(spend.netSpentMinor),
      remainingAmount: fromMinorUnits(remainingMinor),
      overspendAmount: fromMinorUnits(overspendMinor),
      progressPercent: overall.utilizationPct,
      status: overall.status,
      alerts,
      allocationTotal: fromMinorUnits(allocationTotalMinor),
      isAllocationOverCap: allocationTotalMinor > effectiveBudgetMinor,
      excludedForeignCurrency: {
        count: spend.excludedForeignCount,
        currencies: Array.from(spend.excludedForeignMinorByCurrency.keys()).sort(),
        totalByCurrency,
      },
      accountingRules: {
        expensesIncluded: true,
        refundsNettedCommutatively: true,
        transfersExcluded: true,
        adjustmentsExcluded: true,
        incomeExcluded: true,
      },
      projection: {
        daysElapsed,
        daysInMonth,
        daysRemaining,
        dailyBurnRate: fromMinorUnits(dailyBurnMinor),
        projectedMonthEndTotal: fromMinorUnits(projectedEndMinor),
        projectedVariance: fromMinorUnits(projectedEndMinor - effectiveBudgetMinor),
        isCurrentMonth,
      },
    });
  }

  // Return newest month first for UI display
  return enrichedAsc.reverse();
}
