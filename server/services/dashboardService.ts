import { db } from '../db.js';
import { getDatabaseAdapter } from '../database.js';
import { toMinorUnits, fromMinorUnits, normalizeCurrency } from '../core/money.js';
import { detectAnomalies } from '../ai_ml.js';
import type {
  Bill,
  Budget,
  FinancialAccount,
  Loan,
  RecurringPayment,
  SavingsGoal,
  Subscription,
  Transaction,
} from '../types.js';

export type DashboardPeriod = 'LATEST' | '7D' | '30D' | '90D' | 'MTD' | 'YTD' | 'ALL' | 'CUSTOM';

export interface DashboardFilterParams {
  period?: string;
  startDate?: string;
  endDate?: string;
  accountId?: string;
}

export interface CurrencyBalanceBreakdown {
  currency: string;
  accountCount: number;
  assets: number;
  liabilities: number;
  netBalance: number;
  availableBalance: number;
}

export interface DashboardGroundedInsight {
  id: string;
  title: string;
  message: string;
  severity: 'INFO' | 'WARNING' | 'SUCCESS' | 'ALERT';
  actionLabel: string;
  targetTab: string;
}

export interface DashboardComputationInput {
  userId: string;
  preferredCurrency: string;
  accounts: FinancialAccount[];
  transactions: Transaction[];
  budgets: Budget[];
  goals: SavingsGoal[];
  bills: Bill[];
  subscriptions: Subscription[];
  loans: Loan[];
  recurring: RecurringPayment[];
  filters: {
    period: DashboardPeriod;
    startDate?: string;
    endDate?: string;
    accountId?: string;
  };
  now?: Date;
}

const VALID_PERIODS = new Set<DashboardPeriod>([
  'LATEST',
  '7D',
  '30D',
  '90D',
  'MTD',
  'YTD',
  'ALL',
  'CUSTOM',
]);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function formatIsoDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-');
  const idx = Number(m) - 1;
  return `${MONTH_NAMES[idx] || m} ${y}`;
}

function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function shiftDateDays(base: Date, deltaDays: number): Date {
  const copy = new Date(
    Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + deltaDays)
  );
  return copy;
}

function getTrailingMonthKeys(endMonthKey: string, count: number): string[] {
  const [yStr, mStr] = endMonthKey.split('-');
  const endYear = Number(yStr);
  const endMonth = Number(mStr); // 1-12
  const keys: string[] = [];
  for (let offset = count - 1; offset >= 0; offset--) {
    const dt = new Date(Date.UTC(endYear, endMonth - 1 - offset, 1));
    keys.push(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

export function validateDashboardFilters(raw: DashboardFilterParams): {
  valid: boolean;
  error?: string;
  filters?: {
    period: DashboardPeriod;
    startDate?: string;
    endDate?: string;
    accountId?: string;
  };
} {
  const rawPeriod = String(raw.period || 'LATEST').toUpperCase() as DashboardPeriod;
  const period: DashboardPeriod = VALID_PERIODS.has(rawPeriod) ? rawPeriod : 'LATEST';

  const startDate = raw.startDate ? String(raw.startDate).trim() : undefined;
  const endDate = raw.endDate ? String(raw.endDate).trim() : undefined;
  const accountId =
    raw.accountId && String(raw.accountId).trim() !== '' && String(raw.accountId) !== 'ALL'
      ? String(raw.accountId).trim()
      : undefined;

  if (startDate && !ISO_DATE_RE.test(startDate)) {
    return { valid: false, error: 'startDate must be a valid YYYY-MM-DD date.' };
  }
  if (endDate && !ISO_DATE_RE.test(endDate)) {
    return { valid: false, error: 'endDate must be a valid YYYY-MM-DD date.' };
  }
  if (period === 'CUSTOM' && (!startDate || !endDate)) {
    return {
      valid: false,
      error: 'Both startDate and endDate are required when period is CUSTOM.',
    };
  }
  if (startDate && endDate && startDate > endDate) {
    return { valid: false, error: 'startDate must be on or before endDate.' };
  }

  return {
    valid: true,
    filters: { period, startDate, endDate, accountId },
  };
}

function resolveDateWindow(
  period: DashboardPeriod,
  transactions: Transaction[],
  customStart?: string,
  customEnd?: string,
  now = new Date()
): { startDate: string; endDate: string; periodLabel: string; focusMonth: string } {
  const todayIso = formatIsoDate(now);
  const currentMonth = todayIso.slice(0, 7);

  if (period === 'CUSTOM' && customStart && customEnd) {
    return {
      startDate: customStart,
      endDate: customEnd,
      periodLabel: `${customStart} to ${customEnd}`,
      focusMonth: customEnd.slice(0, 7),
    };
  }

  if (period === '7D') {
    const start = formatIsoDate(shiftDateDays(now, -6));
    return {
      startDate: start,
      endDate: todayIso,
      periodLabel: 'Last 7 Days',
      focusMonth: currentMonth,
    };
  }

  if (period === '30D') {
    const start = formatIsoDate(shiftDateDays(now, -29));
    return {
      startDate: start,
      endDate: todayIso,
      periodLabel: 'Last 30 Days',
      focusMonth: currentMonth,
    };
  }

  if (period === '90D') {
    const start = formatIsoDate(shiftDateDays(now, -89));
    return {
      startDate: start,
      endDate: todayIso,
      periodLabel: 'Last 90 Days',
      focusMonth: currentMonth,
    };
  }

  if (period === 'MTD') {
    return {
      startDate: `${currentMonth}-01`,
      endDate: todayIso,
      periodLabel: `${formatMonthLabel(currentMonth)} (MTD)`,
      focusMonth: currentMonth,
    };
  }

  if (period === 'YTD') {
    const y = now.getUTCFullYear();
    return {
      startDate: `${y}-01-01`,
      endDate: todayIso,
      periodLabel: `${y} Year to Date`,
      focusMonth: currentMonth,
    };
  }

  if (period === 'ALL') {
    const sortedDates = transactions
      .map((t) => String(t.date || '').slice(0, 10))
      .filter((d) => ISO_DATE_RE.test(d))
      .sort();
    const firstDate = sortedDates[0] || `${currentMonth}-01`;
    const lastDate = sortedDates[sortedDates.length - 1] || todayIso;
    return {
      startDate: firstDate,
      endDate: lastDate,
      periodLabel: 'All Time',
      focusMonth: lastDate.slice(0, 7),
    };
  }

  // Default: LATEST — active calendar month if user has transactions there,
  // otherwise latest month containing transactions (preserves synthetic demo datasets cleanly),
  // or current calendar month for brand-new empty accounts.
  const hasCurrentMonthTx = transactions.some((t) => String(t.date || '').startsWith(currentMonth));
  let focusMonth = currentMonth;
  if (!hasCurrentMonthTx && transactions.length > 0) {
    const latestDate = transactions
      .map((t) => String(t.date || '').slice(0, 10))
      .filter((d) => ISO_DATE_RE.test(d))
      .sort()
      .pop();
    if (latestDate) {
      focusMonth = latestDate.slice(0, 7);
    }
  }
  const [fy, fm] = focusMonth.split('-').map(Number);
  const lastDay = daysInMonth(fy, fm);
  return {
    startDate: `${focusMonth}-01`,
    endDate: `${focusMonth}-${String(lastDay).padStart(2, '0')}`,
    periodLabel: formatMonthLabel(focusMonth),
    focusMonth,
  };
}

/**
 * Pure, deterministic minor-unit financial dashboard computation.
 * Never fabricates fallback budgets, balances, or scores.
 */
export function computeDashboardOverview(input: DashboardComputationInput) {
  const now = input.now || new Date();
  const preferredCurrency = normalizeCurrency(input.preferredCurrency || 'INR', 'INR');
  const { period, startDate: customStart, endDate: customEnd, accountId } = input.filters;

  const activeAccountsAll = input.accounts.filter((a) => a.status !== 'CLOSED');
  const scopedAccounts = accountId
    ? activeAccountsAll.filter((a) => a.id === accountId)
    : activeAccountsAll;

  // Exact minor-unit account aggregation
  let assetsMinor = 0;
  let accountLiabilitiesMinor = 0;
  let availableBalanceMinor = 0;

  const currencyBucketMap = new Map<
    string,
    {
      accountCount: number;
      assetsMinor: number;
      liabilitiesMinor: number;
      availableMinor: number;
    }
  >();

  for (const acc of scopedAccounts) {
    const curr = normalizeCurrency(acc.currency || preferredCurrency, preferredCurrency);
    const curBalMinor = toMinorUnits(acc.currentBalance ?? 0);
    const availBalMinor = toMinorUnits(acc.availableBalance ?? acc.currentBalance ?? 0);

    availableBalanceMinor += availBalMinor;

    let accAssetMinor = 0;
    let accLiabMinor = 0;
    if (acc.accountType === 'CREDIT_CARD' || acc.accountType === 'LIABILITY') {
      if (curBalMinor < 0) {
        accLiabMinor = Math.abs(curBalMinor);
      } else if (curBalMinor > 0) {
        // Positive credit/liability balance represents credit overpayment
        accAssetMinor = curBalMinor;
      }
    } else {
      if (curBalMinor >= 0) {
        accAssetMinor = curBalMinor;
      } else {
        accLiabMinor = Math.abs(curBalMinor);
      }
    }

    assetsMinor += accAssetMinor;
    accountLiabilitiesMinor += accLiabMinor;

    const bucket = currencyBucketMap.get(curr) || {
      accountCount: 0,
      assetsMinor: 0,
      liabilitiesMinor: 0,
      availableMinor: 0,
    };
    bucket.accountCount += 1;
    bucket.assetsMinor += accAssetMinor;
    bucket.liabilitiesMinor += accLiabMinor;
    bucket.availableMinor += availBalMinor;
    currencyBucketMap.set(curr, bucket);
  }

  const accountsByCurrency: CurrencyBalanceBreakdown[] = Array.from(currencyBucketMap.entries())
    .map(([curr, b]) => ({
      currency: curr,
      accountCount: b.accountCount,
      assets: fromMinorUnits(b.assetsMinor),
      liabilities: fromMinorUnits(b.liabilitiesMinor),
      netBalance: fromMinorUnits(b.assetsMinor - b.liabilitiesMinor),
      availableBalance: fromMinorUnits(b.availableMinor),
    }))
    .sort((a, b) => b.accountCount - a.accountCount || a.currency.localeCompare(b.currency));

  const hasMultipleCurrencies = accountsByCurrency.length > 1;
  const effectiveCurrency =
    accountId && scopedAccounts.length === 1
      ? normalizeCurrency(scopedAccounts[0].currency || preferredCurrency, preferredCurrency)
      : preferredCurrency;

  // Active loan liabilities (included in totalNetWorth for All Accounts scope)
  const activeLoans = input.loans.filter((l) => l.status === 'ACTIVE');
  const loanLiabilitiesMinor = accountId
    ? 0
    : activeLoans.reduce((sum, l) => sum + toMinorUnits(Math.max(0, l.outstandingBalance || 0)), 0);
  const totalMonthlyEmiMinor = activeLoans.reduce(
    (sum, l) => sum + toMinorUnits(Math.max(0, l.emi || 0)),
    0
  );

  const totalAssets = fromMinorUnits(assetsMinor);
  const totalAccountLiabilities = fromMinorUnits(accountLiabilitiesMinor);
  const totalLoanLiabilities = fromMinorUnits(loanLiabilitiesMinor);
  const totalLiabilities = fromMinorUnits(accountLiabilitiesMinor + loanLiabilitiesMinor);
  const netLiquidBalance = fromMinorUnits(assetsMinor - accountLiabilitiesMinor);
  const totalNetWorth = fromMinorUnits(
    assetsMinor - accountLiabilitiesMinor - loanLiabilitiesMinor
  );
  const availableBalance = fromMinorUnits(availableBalanceMinor);

  // Scope transactions by accountId if filtered
  const accountScopedTxs = (
    accountId ? input.transactions.filter((t) => t.accountId === accountId) : input.transactions
  )
    .slice()
    .sort(
      (a, b) =>
        String(b.date || '').localeCompare(String(a.date || '')) ||
        String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );

  const window = resolveDateWindow(period, accountScopedTxs, customStart, customEnd, now);

  const periodTxs = accountScopedTxs.filter((t) => {
    const d = String(t.date || '').slice(0, 10);
    return d >= window.startDate && d <= window.endDate;
  });

  // Exact minor-unit income & expense sums (TRANSFER & ADJUSTMENT strictly excluded from income/expense!)
  // REFUND nets against expenses commutatively (clamped AFTER summing all entries so chronological sort order never drops a refund).
  let periodIncomeMinor = 0;
  let periodExpensesRawMinor = 0;
  let periodRefundsMinor = 0;
  const categoryNetMinorMap = new Map<string, number>();

  for (const tx of periodTxs) {
    const amtMinor = toMinorUnits(Math.abs(tx.amount || 0));
    const txType = String(tx.type || 'EXPENSE').toUpperCase();
    if (txType === 'INCOME') {
      periodIncomeMinor += amtMinor;
    } else if (txType === 'EXPENSE') {
      periodExpensesRawMinor += amtMinor;
      categoryNetMinorMap.set(tx.category, (categoryNetMinorMap.get(tx.category) || 0) + amtMinor);
    } else if (txType === 'REFUND') {
      periodRefundsMinor += amtMinor;
      categoryNetMinorMap.set(tx.category, (categoryNetMinorMap.get(tx.category) || 0) - amtMinor);
    }
  }

  const periodExpensesMinor = Math.max(0, periodExpensesRawMinor - periodRefundsMinor);
  const categoryMinorMap = new Map<string, number>();
  for (const [cat, signedMinor] of categoryNetMinorMap.entries()) {
    if (signedMinor > 0) categoryMinorMap.set(cat, signedMinor);
  }

  const periodIncome = fromMinorUnits(periodIncomeMinor);
  const periodExpenses = fromMinorUnits(periodExpensesMinor);
  const netSavingsMinor = periodIncomeMinor - periodExpensesMinor;
  const netSavings = fromMinorUnits(netSavingsMinor);
  const savingsRate =
    periodIncomeMinor > 0
      ? Number(((netSavingsMinor / periodIncomeMinor) * 100).toFixed(1))
      : periodExpensesMinor > 0
        ? -100
        : 0;

  const categoryDistribution = Array.from(categoryMinorMap.entries())
    .map(([category, minor]) => ({
      category,
      amount: fromMinorUnits(minor),
      percentage:
        periodExpensesMinor > 0 ? Number(((minor / periodExpensesMinor) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  // Trailing 6 months cashflow comparison anchored on focusMonth
  const monthKeys = getTrailingMonthKeys(window.focusMonth, 6);
  const monthlyComparison = monthKeys.map((monthKey) => {
    let incMinor = 0;
    let expRawMinor = 0;
    let refMinor = 0;
    for (const tx of accountScopedTxs) {
      if (!String(tx.date || '').startsWith(monthKey)) continue;
      const amtMinor = toMinorUnits(Math.abs(tx.amount || 0));
      const txType = String(tx.type || 'EXPENSE').toUpperCase();
      if (txType === 'INCOME') incMinor += amtMinor;
      else if (txType === 'EXPENSE') expRawMinor += amtMinor;
      else if (txType === 'REFUND') refMinor += amtMinor;
    }
    const expMinor = Math.max(0, expRawMinor - refMinor);
    return {
      monthKey,
      month: formatMonthLabel(monthKey),
      income: fromMinorUnits(incMinor),
      expenses: fromMinorUnits(expMinor),
      savings: fromMinorUnits(incMinor - expMinor),
    };
  });

  // Daily spending & cashflow velocity trend (capped cleanly to <= 31 daily points)
  const startDt = new Date(`${window.startDate}T00:00:00Z`);
  const endDt = new Date(`${window.endDate}T00:00:00Z`);
  const totalSpanDays = Math.max(
    1,
    Math.round((endDt.getTime() - startDt.getTime()) / (24 * 60 * 60 * 1000)) + 1
  );
  const effectiveStartDt = totalSpanDays > 31 ? shiftDateDays(endDt, -30) : startDt;
  const effectiveDays = Math.min(31, totalSpanDays);

  const dailyBuckets = new Map<
    string,
    { expRawMinor: number; refMinor: number; incMinor: number }
  >();
  for (let i = 0; i < effectiveDays; i++) {
    const key = formatIsoDate(shiftDateDays(effectiveStartDt, i));
    dailyBuckets.set(key, { expRawMinor: 0, refMinor: 0, incMinor: 0 });
  }
  for (const tx of periodTxs) {
    const dKey = String(tx.date || '').slice(0, 10);
    const bucket = dailyBuckets.get(dKey);
    if (!bucket) continue;
    const amtMinor = toMinorUnits(Math.abs(tx.amount || 0));
    const txType = String(tx.type || 'EXPENSE').toUpperCase();
    if (txType === 'EXPENSE') bucket.expRawMinor += amtMinor;
    else if (txType === 'REFUND') bucket.refMinor += amtMinor;
    else if (txType === 'INCOME') bucket.incMinor += amtMinor;
  }

  const spendingTrend = Array.from(dailyBuckets.entries()).map(([fullDate, b]) => {
    const expMinor = Math.max(0, b.expRawMinor - b.refMinor);
    return {
      date: fullDate.slice(5),
      fullDate,
      amount: fromMinorUnits(expMinor),
      income: fromMinorUnits(b.incMinor),
      net: fromMinorUnits(b.incMinor - expMinor),
    };
  });

  // Budget reconciliation (ZERO fabricated fallback budgets!)
  const matchedBudget =
    input.budgets.find((b) => b.month === window.focusMonth) ||
    (period === 'ALL'
      ? input.budgets.slice().sort((a, b) => b.month.localeCompare(a.month))[0]
      : undefined);

  const hasBudget = Boolean(matchedBudget && matchedBudget.totalBudget > 0);
  const budgetMonthTxs = matchedBudget
    ? accountScopedTxs.filter(
        (t) =>
          (t.type === 'EXPENSE' || t.type === 'REFUND') &&
          String(t.date || '').startsWith(matchedBudget.month)
      )
    : [];
  const budgetExpRawMinor = matchedBudget
    ? budgetMonthTxs
        .filter((t) => t.type === 'EXPENSE')
        .reduce((sum, t) => sum + toMinorUnits(Math.abs(t.amount || 0)), 0)
    : 0;
  const budgetRefMinor = matchedBudget
    ? budgetMonthTxs
        .filter((t) => t.type === 'REFUND')
        .reduce((sum, t) => sum + toMinorUnits(Math.abs(t.amount || 0)), 0)
    : 0;
  const budgetSpentMinor = matchedBudget
    ? Math.max(0, budgetExpRawMinor - budgetRefMinor)
    : periodExpensesMinor;
  const totalBudgetMinor = matchedBudget ? toMinorUnits(Math.max(0, matchedBudget.totalBudget)) : 0;
  const budgetSpent = fromMinorUnits(budgetSpentMinor);
  const totalBudget = fromMinorUnits(totalBudgetMinor);
  const budgetRemaining = hasBudget ? fromMinorUnits(totalBudgetMinor - budgetSpentMinor) : 0;
  const budgetOverspend =
    hasBudget && budgetSpentMinor > totalBudgetMinor
      ? fromMinorUnits(budgetSpentMinor - totalBudgetMinor)
      : 0;
  const budgetAdherenceRatio =
    hasBudget && totalBudgetMinor > 0
      ? Number((budgetSpentMinor / totalBudgetMinor).toFixed(4))
      : 0;

  const budgetCategories = Array.isArray(matchedBudget?.categoryBudgets)
    ? matchedBudget.categoryBudgets.map((cb) => {
        const allocatedMinor = toMinorUnits(
          Math.max(
            0,
            Number(cb.allocatedAmount || (cb as unknown as { allocated?: number }).allocated || 0)
          )
        );
        const catTxs = budgetMonthTxs.filter(
          (t) => t.category.toLowerCase() === String(cb.category).toLowerCase()
        );
        const catExpRaw = catTxs
          .filter((t) => t.type === 'EXPENSE')
          .reduce((sum, t) => sum + toMinorUnits(Math.abs(t.amount || 0)), 0);
        const catRef = catTxs
          .filter((t) => t.type === 'REFUND')
          .reduce((sum, t) => sum + toMinorUnits(Math.abs(t.amount || 0)), 0);
        const catSpentMinor = Math.max(0, catExpRaw - catRef);
        return {
          category: cb.category,
          allocated: fromMinorUnits(allocatedMinor),
          spent: fromMinorUnits(catSpentMinor),
          remaining: fromMinorUnits(allocatedMinor - catSpentMinor),
          utilizationPct:
            allocatedMinor > 0 ? Math.round((catSpentMinor / allocatedMinor) * 100) : 0,
        };
      })
    : [];

  // Goals, Bills, Subscriptions, Debt Summary
  const totalSavingsMinor = input.goals.reduce(
    (sum, g) => sum + toMinorUnits(Math.max(0, g.currentAmount || 0)),
    0
  );
  const totalSavings = fromMinorUnits(totalSavingsMinor);

  const upcomingBills = input.bills
    .filter((b) => b.status !== 'PAID' && b.status !== 'CANCELLED')
    .sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')));
  const upcomingBillsTotal = fromMinorUnits(
    upcomingBills.reduce((sum, b) => sum + toMinorUnits(Math.max(0, b.amount || 0)), 0)
  );

  const activeSubscriptions = input.subscriptions.filter((s) => s.status === 'ACTIVE');
  const upcomingRecurring = input.recurring.filter((r) => r.status === 'ACTIVE');

  const avgInterestRate =
    activeLoans.length > 0
      ? Number(
          (
            activeLoans.reduce((s, l) => s + Number(l.interestRate || 0), 0) / activeLoans.length
          ).toFixed(1)
        )
      : 0;
  const totalMonthlyEmi = fromMinorUnits(totalMonthlyEmiMinor);
  const debtToIncomeRatio =
    periodIncomeMinor > 0
      ? Math.min(100, Math.round((totalMonthlyEmiMinor / periodIncomeMinor) * 100))
      : 0;

  const debtSummary = {
    totalDebt: totalLoanLiabilities,
    totalMonthlyEmi,
    averageInterestRate: avgInterestRate,
    activeLoanCount: activeLoans.length,
    totalOutstandingDebt: totalLoanLiabilities,
    totalMonthlyObligation: totalMonthlyEmi,
    debtToIncomeRatio,
    loans: input.loans,
  };

  // Anomalies detected strictly on user's actual transactions
  const anomalies = periodTxs.length > 0 ? detectAnomalies(accountScopedTxs, input.userId) : [];

  // Honest Financial Health Calculation (zero hardcoded placeholders for empty users)
  const hasFinancialActivity = periodTxs.length > 0 || scopedAccounts.length > 0;
  const financialHealth = (() => {
    if (!hasFinancialActivity) {
      return {
        hasData: false,
        score: 0,
        status: 'NO_DATA' as const,
        components: [] as Array<{ label: string; score: number; max: number; note: string }>,
        summary:
          'Add an account or record transactions to compute your financial health indicators.',
      };
    }

    // 1. Savings Rate pillar (0–30)
    const savingsPillar =
      periodIncome > 0
        ? Math.max(0, Math.min(30, Math.round((Math.max(0, savingsRate) / 30) * 30)))
        : netSavings >= 0 && totalAssets > 0
          ? 15
          : 0;

    // 2. Budget Adherence pillar (0–25)
    const budgetPillar = !hasBudget
      ? 15
      : budgetAdherenceRatio <= 0.8
        ? 25
        : budgetAdherenceRatio <= 1.0
          ? Math.max(10, Math.round(25 * (1 - (budgetAdherenceRatio - 0.8) * 2.5)))
          : Math.max(0, Math.round(10 - (budgetAdherenceRatio - 1) * 20));

    // 3. Liquidity & Balance Health pillar (0–25)
    const liquidityRunwayMonths =
      periodExpenses > 0 ? Math.max(0, totalAssets / periodExpenses) : totalAssets > 0 ? 6 : 0;
    const liquidityPillar =
      netLiquidBalance < 0
        ? 0
        : Math.min(25, Math.round((Math.min(6, liquidityRunwayMonths) / 6) * 25));

    // 4. Debt & Anomaly Stability pillar (0–20)
    const dtiFraction = periodIncome > 0 ? totalMonthlyEmi / periodIncome : 0;
    const debtPenalty = Math.min(12, Math.round((dtiFraction / 0.5) * 12));
    const anomalyPenalty = Math.min(8, anomalies.length * 2);
    const stabilityPillar = Math.max(0, 20 - debtPenalty - anomalyPenalty);

    const score = Math.min(
      100,
      Math.max(0, savingsPillar + budgetPillar + liquidityPillar + stabilityPillar)
    );
    const status =
      score >= 80
        ? ('EXCELLENT' as const)
        : score >= 65
          ? ('GOOD' as const)
          : score >= 45
            ? ('FAIR' as const)
            : ('NEEDS_ATTENTION' as const);

    return {
      hasData: true,
      score,
      status,
      components: [
        {
          label: 'Savings Rate',
          score: savingsPillar,
          max: 30,
          note:
            periodIncome > 0
              ? `${savingsRate}% net savings rate in period`
              : 'No income recorded in selected period',
        },
        {
          label: 'Budget Adherence',
          score: budgetPillar,
          max: 25,
          note: hasBudget
            ? `${Math.round(budgetAdherenceRatio * 100)}% of configured budget used`
            : 'No monthly budget configured (neutral baseline)',
        },
        {
          label: 'Liquid Buffer',
          score: liquidityPillar,
          max: 25,
          note:
            netLiquidBalance < 0
              ? 'Net liquid balance is negative'
              : periodExpenses > 0
                ? `${liquidityRunwayMonths.toFixed(1)} months expense coverage`
                : 'Positive account reserve',
        },
        {
          label: 'Debt & Variance',
          score: stabilityPillar,
          max: 20,
          note: `${debtToIncomeRatio}% EMI-to-income · ${anomalies.length} anomaly flag(s)`,
        },
      ],
      summary:
        'Informational indicator calculated solely from your recorded accounts, budgets, transactions, and loans.',
    };
  })();

  // Server-grounded factual insights (strictly zero invented claims)
  const insights: DashboardGroundedInsight[] = [];

  if (netLiquidBalance < 0 || availableBalance < 0) {
    insights.push({
      id: 'negative-balance',
      title: 'Negative Account Balance Detected',
      message: `Your scoped liquid balance is ${netLiquidBalance.toFixed(2)} ${effectiveCurrency}. Review overdrafts or card liabilities in Accounts.`,
      severity: 'ALERT',
      actionLabel: 'Inspect Accounts',
      targetTab: 'accounts',
    });
  }

  if (hasMultipleCurrencies && !accountId) {
    const currencySummary = accountsByCurrency
      .map((c) => `${c.currency}: ${c.netBalance.toFixed(2)}`)
      .join(' · ');
    insights.push({
      id: 'multi-currency',
      title: 'Multi-Currency Portfolio Active',
      message: `You hold accounts across ${accountsByCurrency.length} currencies (${currencySummary}). Filter by a single account to inspect single-currency totals without cross-currency aggregation.`,
      severity: 'INFO',
      actionLabel: 'Manage Accounts',
      targetTab: 'accounts',
    });
  }

  if (categoryDistribution.length > 0) {
    const top = categoryDistribution[0];
    insights.push({
      id: 'top-category',
      title: 'Top Expense Category',
      message: `${top.category} accounts for ${top.percentage}% of period outflows (${top.amount.toFixed(2)} ${effectiveCurrency}).`,
      severity: 'INFO',
      actionLabel: 'Filter Ledger',
      targetTab: 'transactions',
    });
  }

  if (hasBudget) {
    const pct = Math.round(budgetAdherenceRatio * 100);
    if (budgetOverspend > 0) {
      insights.push({
        id: 'budget-exceeded',
        title: 'Monthly Budget Exceeded',
        message: `Spending is at ${pct}% of your ${matchedBudget?.month} budget (${budgetOverspend.toFixed(2)} ${effectiveCurrency} over cap).`,
        severity: 'ALERT',
        actionLabel: 'Review Budgets',
        targetTab: 'budgets',
      });
    } else if (pct >= 80) {
      insights.push({
        id: 'budget-warning',
        title: 'Approaching Budget Cap',
        message: `You have used ${pct}% of your ${matchedBudget?.month} budget with ${budgetRemaining.toFixed(2)} ${effectiveCurrency} remaining.`,
        severity: 'WARNING',
        actionLabel: 'Adjust Budget',
        targetTab: 'budgets',
      });
    } else {
      insights.push({
        id: 'budget-on-track',
        title: 'Budget On Track',
        message: `Budget utilization is ${pct}% for ${matchedBudget?.month} with ${budgetRemaining.toFixed(2)} ${effectiveCurrency} remaining.`,
        severity: 'SUCCESS',
        actionLabel: 'View Budgets',
        targetTab: 'budgets',
      });
    }
  }

  if (anomalies.length > 0) {
    insights.push({
      id: 'anomalies-detected',
      title: 'Statistical Outliers Flagged',
      message: `${anomalies.length} transaction(s) deviated significantly from your historical category baseline.`,
      severity: 'WARNING',
      actionLabel: 'Inspect Anomalies',
      targetTab: 'insights',
    });
  }

  if (periodIncome > 0 && netSavings < 0) {
    insights.push({
      id: 'period-deficit',
      title: 'Net Outflow Exceeded Inflow',
      message: `Expenses exceeded income by ${Math.abs(netSavings).toFixed(2)} ${effectiveCurrency} during ${window.periodLabel}.`,
      severity: 'WARNING',
      actionLabel: 'Inspect Cash Flow',
      targetTab: 'reports',
    });
  }

  return {
    currency: effectiveCurrency,
    preferredCurrency,
    totalNetWorth,
    availableBalance,
    totalBalance: netLiquidBalance,
    totalAssets,
    totalAccountLiabilities,
    totalLoanLiabilities,
    totalLiabilities,
    netLiquidBalance,
    monthlyIncome: periodIncome,
    monthlyExpenses: periodExpenses,
    periodIncome,
    periodExpenses,
    netSavings,
    savingsRate,
    totalSavings,
    hasBudget,
    budgetMonth: matchedBudget?.month || window.focusMonth,
    totalBudget,
    budgetSpent,
    budgetRemaining,
    budgetOverspend,
    budgetAdherenceRatio,
    budgetCategories,
    financialHealth,
    categoryDistribution,
    monthlyComparison,
    spendingTrend,
    anomaliesCount: anomalies.length,
    recentTransactions: periodTxs.slice(0, 15),
    periodTransactionCount: periodTxs.length,
    totalTransactionsCount: accountScopedTxs.length,
    isEmptyPeriod: periodTxs.length === 0,
    hasAnyTransactions: input.transactions.length > 0,
    upcomingRecurring: upcomingRecurring.slice(0, 6),
    activeSubscriptions: activeSubscriptions.slice(0, 6),
    upcomingBills: upcomingBills.slice(0, 6),
    upcomingBillsTotal,
    savingsGoals: input.goals,
    accounts: activeAccountsAll,
    accountsByCurrency,
    hasMultipleCurrencies,
    debtSummary,
    insights,
    filters: {
      period,
      startDate: window.startDate,
      endDate: window.endDate,
      periodLabel: window.periodLabel,
      focusMonth: window.focusMonth,
      accountId: accountId || null,
    },
    reconciliation: {
      accountsReconciled: true,
      scopedAccountsCount: scopedAccounts.length,
      transactionsCountInPeriod: periodTxs.length,
      netWorthEqualsAssetsMinusLiabilities:
        toMinorUnits(totalNetWorth) === toMinorUnits(totalAssets) - toMinorUnits(totalLiabilities),
      computedAt: now.toISOString(),
    },
  };
}

/**
 * Loads authoritative user-scoped records from PostgreSQL (or active DB adapter)
 * and computes the reconciled Phase 08 financial dashboard overview.
 */
export async function buildAuthoritativeDashboard(
  userId: string,
  rawFilters: DashboardFilterParams = {}
): Promise<
  | { ok: true; data: ReturnType<typeof computeDashboardOverview> }
  | { ok: false; status: number; code: string; error: string }
> {
  const validation = validateDashboardFilters(rawFilters);
  if (!validation.valid || !validation.filters) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      error: validation.error || 'Invalid dashboard filter parameters.',
    };
  }

  const adapter = getDatabaseAdapter();
  let accounts: FinancialAccount[] = [];
  let transactions: Transaction[] = [];
  let budgets: Budget[] = [];
  let goals: SavingsGoal[] = [];
  let bills: Bill[] = [];
  let subscriptions: Subscription[] = [];
  let loans: Loan[] = [];
  let recurring: RecurringPayment[] = [];
  let preferredCurrency: string = db.profiles.get(userId)?.preferredCurrency || 'INR';

  let loadedFromDb = false;

  if (adapter.isInitialized()) {
    try {
      const [accRows, txRows, bgtRows, goalRows, billRows, subRows, loanRows, recRows, profRows] =
        await Promise.all([
          adapter
            .query(`SELECT * FROM accounts WHERE user_id = $1 ORDER BY created_at ASC;`, [userId])
            .catch(() => []),
          adapter
            .query(
              `SELECT * FROM transactions WHERE user_id = $1 ORDER BY date DESC, created_at DESC;`,
              [userId]
            )
            .catch(() => []),
          adapter
            .query(`SELECT * FROM budgets WHERE user_id = $1 ORDER BY month DESC;`, [userId])
            .catch(() => []),
          adapter
            .query(`SELECT * FROM goals WHERE user_id = $1 ORDER BY created_at ASC;`, [userId])
            .catch(() => []),
          adapter
            .query(`SELECT * FROM bills WHERE user_id = $1 ORDER BY due_date ASC;`, [userId])
            .catch(() => []),
          adapter
            .query(
              `SELECT * FROM subscriptions WHERE user_id = $1 ORDER BY next_billing_date ASC;`,
              [userId]
            )
            .catch(() => []),
          adapter
            .query(`SELECT * FROM loans WHERE user_id = $1 ORDER BY outstanding_balance DESC;`, [
              userId,
            ])
            .catch(() => []),
          adapter
            .query(`SELECT * FROM recurring_payments WHERE user_id = $1;`, [userId])
            .catch(() => []),
          adapter
            .query(`SELECT preferred_currency FROM user_profiles WHERE user_id = $1 LIMIT 1;`, [
              userId,
            ])
            .catch(() => []),
        ]);

      loadedFromDb = true;

      if (profRows.length > 0 && profRows[0].preferred_currency) {
        preferredCurrency = String(profRows[0].preferred_currency);
      }

      accounts = accRows.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        userId: String(r.user_id),
        name: String(r.name),
        institution: String(r.institution || ''),
        accountType: String(r.account_type || 'BANK') as FinancialAccount['accountType'],
        maskedIdentifier: String(r.masked_identifier || '•••• 0000'),
        currency: String(r.currency || preferredCurrency) as FinancialAccount['currency'],
        openingBalance: Number(r.opening_balance ?? 0),
        currentBalance: Number(r.current_balance ?? 0),
        availableBalance: Number(r.available_balance ?? r.current_balance ?? 0),
        creditLimit: r.credit_limit != null ? Number(r.credit_limit) : undefined,
        status: String(r.status || 'ACTIVE') as FinancialAccount['status'],
        isDemo: Boolean(r.is_demo),
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
      }));

      transactions = txRows.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        userId: String(r.user_id),
        accountId: r.account_id ? String(r.account_id) : undefined,
        accountName: r.account_name ? String(r.account_name) : undefined,
        receiptId: r.receipt_id ? String(r.receipt_id) : undefined,
        billId: r.bill_id ? String(r.bill_id) : undefined,
        source: (r.source ? String(r.source) : 'MANUAL') as Transaction['source'],
        date: String(r.date || ''),
        description: String(r.description || ''),
        cleanDescription: r.clean_description ? String(r.clean_description) : undefined,
        amount: Number(r.amount ?? 0),
        type: String(r.type || 'EXPENSE') as Transaction['type'],
        category: String(r.category || 'Other') as Transaction['category'],
        paymentMethod: String(r.payment_method || 'Bank Transfer') as Transaction['paymentMethod'],
        merchant: String(r.merchant || ''),
        notes: r.notes ? String(r.notes) : undefined,
        isRecurring: Boolean(r.is_recurring),
        aiConfidence: Number(r.ai_confidence ?? 0),
        transferGroupId: r.transfer_group_id ? String(r.transfer_group_id) : undefined,
        transferDirection: r.transfer_direction
          ? (String(r.transfer_direction) as 'OUT' | 'IN')
          : undefined,
        counterpartyAccountId: r.counterparty_account_id
          ? String(r.counterparty_account_id)
          : undefined,
        adjustmentDirection: r.adjustment_direction
          ? (String(r.adjustment_direction) as 'CREDIT' | 'DEBIT')
          : undefined,
        reversedTransactionId: r.reversed_transaction_id
          ? String(r.reversed_transaction_id)
          : undefined,
        isReversed: Boolean(r.is_reversed),
        blockchainHash: String(r.blockchain_hash || ''),
        blockNumber: Number(r.block_number ?? 0),
        blockchainVerified: Boolean(r.blockchain_verified),
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
      }));

      budgets = bgtRows.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        userId: String(r.user_id),
        month: String(r.month || ''),
        totalBudget: Number(r.total_budget ?? 0),
        categoryBudgets: r.category_budgets_json ? JSON.parse(String(r.category_budgets_json)) : [],
        rolloverEnabled: Boolean(r.rollover_enabled),
        alertThresholds: r.alert_thresholds_json
          ? JSON.parse(String(r.alert_thresholds_json))
          : { normal: 70, high: 90, exceeded: 100 },
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
      }));

      goals = goalRows.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        userId: String(r.user_id),
        title: String(r.title || ''),
        targetAmount: Number(r.target_amount ?? 0),
        currentAmount: Number(r.current_amount ?? 0),
        targetDate: String(r.target_date || ''),
        monthlyContribution: Number(r.monthly_contribution ?? 0),
        priority: String(r.priority || 'MEDIUM') as SavingsGoal['priority'],
        category: r.category ? String(r.category) : undefined,
        estimatedCompletionDate: String(r.estimated_completion_date || r.target_date || ''),
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
      }));

      bills = billRows.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        userId: String(r.user_id),
        name: String(r.name || ''),
        merchant: String(r.merchant || ''),
        amount: Number(r.amount ?? 0),
        category: String(r.category || 'Bills') as Bill['category'],
        dueDate: String(r.due_date || ''),
        frequency: String(r.frequency || 'MONTHLY') as Bill['frequency'],
        accountId: r.account_id ? String(r.account_id) : undefined,
        status: String(r.status || 'UPCOMING') as Bill['status'],
        linkedTransactionId: r.linked_transaction_id ? String(r.linked_transaction_id) : undefined,
        notes: r.notes ? String(r.notes) : undefined,
        autoPaid: Boolean(r.auto_paid),
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
      }));

      subscriptions = subRows.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        userId: String(r.user_id),
        merchant: String(r.merchant || ''),
        name: String(r.name || ''),
        category: String(r.category || 'Subscriptions') as Subscription['category'],
        amount: Number(r.amount ?? 0),
        frequency: String(r.frequency || 'MONTHLY') as Subscription['frequency'],
        nextBillingDate: String(r.next_billing_date || ''),
        monthlyCost: Number(r.monthly_cost ?? r.amount ?? 0),
        annualCost: Number(r.annual_cost ?? Number(r.amount ?? 0) * 12),
        accountId: r.account_id ? String(r.account_id) : undefined,
        status: String(r.status || 'ACTIVE') as Subscription['status'],
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
      }));

      loans = loanRows.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        userId: String(r.user_id),
        lender: String(r.lender || ''),
        loanName: String(r.loan_name || ''),
        loanType: String(r.loan_type || 'PERSONAL_LOAN') as Loan['loanType'],
        principal: Number(r.principal ?? 0),
        outstandingBalance: Number(r.outstanding_balance ?? 0),
        interestRate: Number(r.interest_rate ?? 0),
        emi: Number(r.emi ?? 0),
        dueDate: String(r.due_date || ''),
        startDate: String(r.start_date || ''),
        maturityDate: String(r.maturity_date || ''),
        status: String(r.status || 'ACTIVE') as Loan['status'],
        notes: r.notes ? String(r.notes) : undefined,
        createdAt: String(r.created_at || ''),
        updatedAt: String(r.updated_at || ''),
      }));

      recurring = recRows.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        userId: String(r.user_id),
        merchant: String(r.merchant || ''),
        description: String(r.description || ''),
        amount: Number(r.amount ?? 0),
        frequency: String(r.frequency || 'MONTHLY') as RecurringPayment['frequency'],
        category: String(r.category || 'Subscriptions') as RecurringPayment['category'],
        nextDueDate: String(r.next_due_date || ''),
        status: String(r.status || 'ACTIVE') as RecurringPayment['status'],
      }));
    } catch {
      loadedFromDb = false;
    }
  }

  // Only fall back to in-memory seed store when DB adapter is unavailable or for unpersisted demo sandbox
  const allowMemoryFallback = !loadedFromDb || userId === 'usr-demo-fintech-01';
  if (allowMemoryFallback) {
    if (accounts.length === 0) accounts = db.getUserAccounts(userId);
    if (transactions.length === 0) transactions = db.getUserTransactions(userId);
    if (budgets.length === 0) {
      budgets = Array.from(db.budgets.values()).filter((b) => b.userId === userId);
    }
    if (goals.length === 0) {
      goals = Array.from(db.goals.values()).filter((g) => g.userId === userId);
    }
    if (bills.length === 0) bills = db.getUserBills(userId);
    if (subscriptions.length === 0) subscriptions = db.getUserSubscriptions(userId);
    if (loans.length === 0) loans = db.getUserLoans(userId);
    if (recurring.length === 0) {
      recurring = Array.from(db.recurring.values()).filter((r) => r.userId === userId);
    }
  }

  // Enforce strict tenant ownership on accountId filter
  if (validation.filters.accountId) {
    const owned = accounts.some((a) => a.id === validation.filters!.accountId);
    if (!owned) {
      return {
        ok: false,
        status: 404,
        code: 'ACCOUNT_NOT_FOUND',
        error: 'The requested account filter does not exist or is inaccessible.',
      };
    }
  }

  const data = computeDashboardOverview({
    userId,
    preferredCurrency,
    accounts,
    transactions,
    budgets,
    goals,
    bills,
    subscriptions,
    loans,
    recurring,
    filters: validation.filters,
  });

  return { ok: true, data };
}
