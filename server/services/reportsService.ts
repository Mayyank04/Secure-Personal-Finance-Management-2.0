import crypto from 'crypto';
import { fromMinorUnits, roundMoney, toMinorUnits } from '../core/money.js';
import { canonicalSerialize } from '../canonicalHash.js';
import { computeBudgetsWithRollover } from './budgetService.js';
import { detectExplainableAnomalies } from './financialIntelligenceService.js';
import { serializeCsv } from './statementImportService.js';
import type {
  AnomalyFeedbackRecord,
  Budget,
  FinancialAccount,
  Loan,
  Transaction,
  TransactionCategory,
} from '../types.js';

export type ReportType = 'monthly' | 'annual' | 'spending' | 'net-worth' | 'budget';

export interface ReportCurrencySummary {
  currency: string;
  income: number;
  expense: number;
  net: number;
  transactionCount: number;
}

export interface ReportAttestationSeal {
  sha256Attestation: string;
  ledgerChannel: string;
  ledgerType: 'LOCAL_APPEND_ONLY_HASH_CHAIN';
  blockHeight: number;
  timestamp: string;
  note: string;
}

export interface MonthlyReportData {
  reportType: 'monthly';
  month: string;
  currency: string;
  filters: {
    month: string;
    accountId: string | null;
    category: string | null;
  };
  user: { id: string; name: string; email: string };
  summary: {
    totalIncome: number;
    totalExpense: number;
    totalRefunds: number;
    netSavings: number;
    savingsRate: number | null;
    transactionCount: number;
    anomalyCount: number;
    isEmpty: boolean;
  };
  hasMultipleCurrencies: boolean;
  currencyBreakdown: ReportCurrencySummary[];
  categoryBreakdown: Array<{
    category: string;
    amount: number;
    percentage: number;
    transactionCount: number;
  }>;
  dailyCashflow: Array<{
    date: string;
    income: number;
    expense: number;
    net: number;
  }>;
  anomaliesSummary: Array<{
    description: string;
    amount: number;
    date: string;
    category: string;
    deviation: number;
    status: string;
  }>;
  transactionsPreview: Array<{
    id: string;
    date: string;
    description: string;
    merchant: string;
    category: string;
    type: string;
    amount: number;
    currency: string;
    paymentMethod: string;
  }>;
  cryptographicSeal: ReportAttestationSeal;
}

export interface AnnualReportData {
  reportType: 'annual';
  year: string;
  currency: string;
  filters: {
    year: string;
    accountId: string | null;
  };
  user: { id: string; name: string; email: string };
  summary: {
    totalIncome: number;
    totalExpense: number;
    netSavings: number;
    savingsRate: number | null;
    avgMonthlyIncome: number;
    avgMonthlyExpense: number;
    transactionCount: number;
    activeMonths: number;
    bestSavingsMonth: { month: string; netSavings: number } | null;
    highestSpendMonth: { month: string; expense: number } | null;
    isEmpty: boolean;
  };
  hasMultipleCurrencies: boolean;
  currencyBreakdown: ReportCurrencySummary[];
  monthlySeries: Array<{
    month: string;
    label: string;
    income: number;
    expense: number;
    netSavings: number;
    savingsRate: number | null;
    transactionCount: number;
  }>;
  categoryBreakdown: Array<{
    category: string;
    amount: number;
    percentage: number;
  }>;
  cryptographicSeal: ReportAttestationSeal;
}

export interface SpendingSummaryReportData {
  reportType: 'spending';
  currency: string;
  filters: {
    startDate: string;
    endDate: string;
    accountId: string | null;
    category: string | null;
  };
  user: { id: string; name: string; email: string };
  summary: {
    totalOutflow: number;
    totalRefunds: number;
    netSpending: number;
    transactionCount: number;
    averageTransaction: number;
    weekdayAmount: number;
    weekendAmount: number;
    fixedAmount: number;
    discretionaryAmount: number;
    isEmpty: boolean;
  };
  hasMultipleCurrencies: boolean;
  currencyBreakdown: ReportCurrencySummary[];
  categoryBreakdown: Array<{
    category: string;
    amount: number;
    percentage: number;
    count: number;
  }>;
  topMerchants: Array<{
    merchant: string;
    amount: number;
    count: number;
    sharePct: number;
  }>;
  paymentMethods: Array<{
    method: string;
    amount: number;
    count: number;
    sharePct: number;
  }>;
  transactionsPreview: Array<{
    id: string;
    date: string;
    description: string;
    merchant: string;
    category: string;
    type: string;
    amount: number;
    currency: string;
    paymentMethod: string;
  }>;
  cryptographicSeal: ReportAttestationSeal;
}

export interface NetWorthReportData {
  reportType: 'net-worth';
  asOfDate: string;
  currency: string;
  user: { id: string; name: string; email: string };
  summary: {
    totalAssets: number;
    totalAccountLiabilities: number;
    totalLoanLiabilities: number;
    totalLiabilities: number;
    netWorth: number;
    liquidAssets: number;
    investmentAssets: number;
    activeAccountCount: number;
    activeLoanCount: number;
    isEmpty: boolean;
  };
  hasMultipleCurrencies: boolean;
  accountsByCurrency: Array<{
    currency: string;
    accountCount: number;
    assets: number;
    liabilities: number;
    netBalance: number;
  }>;
  accounts: Array<{
    id: string;
    name: string;
    institution: string;
    accountType: string;
    currency: string;
    currentBalance: number;
    availableBalance: number;
    status: string;
  }>;
  loans: Array<{
    id: string;
    loanName: string;
    lender: string;
    loanType: string;
    principal: number;
    outstandingBalance: number;
    interestRate: number;
    emi: number;
    status: string;
  }>;
  cryptographicSeal: ReportAttestationSeal;
}

export interface BudgetReportData {
  reportType: 'budget';
  month: string;
  currency: string;
  user: { id: string; name: string; email: string };
  hasBudget: boolean;
  summary: {
    configuredBudget: number;
    rolloverCarryIn: number;
    effectiveBudget: number;
    spentAmount: number;
    remainingAmount: number;
    overspendAmount: number;
    utilizationPct: number;
    status: string;
  };
  categories: Array<{
    category: string;
    allocated: number;
    spent: number;
    remaining: number;
    overage: number;
    utilizationPct: number;
    status: string;
  }>;
  excludedForeignCurrency: {
    count: number;
    currencies: string[];
    totalByCurrency: Record<string, number>;
  };
  alerts: Array<{
    scope: string;
    category?: string;
    severity: string;
    message: string;
  }>;
  cryptographicSeal: ReportAttestationSeal;
}

const FIXED_EXPENSE_CATEGORIES = new Set<TransactionCategory>([
  'Rent',
  'Bills',
  'Utilities',
  'Insurance',
  'Subscriptions',
  'Education',
]);

function resolveTxCurrency(
  tx: Transaction,
  accountCurrencyMap: Map<string, string>,
  preferredCurrency: string
): string {
  if (tx.convertedCurrency) return tx.convertedCurrency.toUpperCase();
  if (tx.accountId && accountCurrencyMap.has(tx.accountId)) {
    return accountCurrencyMap.get(tx.accountId)!;
  }
  return preferredCurrency.toUpperCase();
}

function buildCurrencyMap(
  accounts: ReadonlyArray<FinancialAccount>,
  preferredCurrency: string
): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of accounts) {
    m.set(a.id, (a.currency || preferredCurrency || 'INR').toUpperCase());
  }
  return m;
}

function computeCurrencyBreakdown(
  txs: ReadonlyArray<Transaction>,
  accountCurrencyMap: Map<string, string>,
  preferredCurrency: string
): { hasMultipleCurrencies: boolean; currencyBreakdown: ReportCurrencySummary[] } {
  const byCurr = new Map<string, { incomeMinor: number; expenseMinor: number; count: number }>();
  for (const tx of txs) {
    const curr = resolveTxCurrency(tx, accountCurrencyMap, preferredCurrency);
    const entry = byCurr.get(curr) || { incomeMinor: 0, expenseMinor: 0, count: 0 };
    const amt = toMinorUnits(tx.amount);
    if (tx.type === 'INCOME') {
      entry.incomeMinor += amt;
    } else if (tx.type === 'EXPENSE') {
      entry.expenseMinor += amt;
    } else if (tx.type === 'REFUND') {
      entry.expenseMinor = Math.max(0, entry.expenseMinor - amt);
    }
    entry.count += 1;
    byCurr.set(curr, entry);
  }
  const currencyBreakdown: ReportCurrencySummary[] = Array.from(byCurr.entries())
    .map(([currency, v]) => ({
      currency,
      income: fromMinorUnits(v.incomeMinor),
      expense: fromMinorUnits(v.expenseMinor),
      net: fromMinorUnits(v.incomeMinor - v.expenseMinor),
      transactionCount: v.count,
    }))
    .sort((a, b) => b.transactionCount - a.transactionCount);

  return {
    hasMultipleCurrencies: currencyBreakdown.length > 1,
    currencyBreakdown,
  };
}

function buildSeal(payload: Record<string, unknown>, blockHeight: number): ReportAttestationSeal {
  const canonical = canonicalSerialize(payload);
  const sha256Attestation = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  return {
    sha256Attestation,
    ledgerChannel: 'local-audit-chain',
    ledgerType: 'LOCAL_APPEND_ONLY_HASH_CHAIN',
    blockHeight,
    timestamp: new Date().toISOString(),
    note: 'Canonical SHA-256 digest computed over authoritative ledger report totals at generation time.',
  };
}

function filterAuthoritativeTxs(
  transactions: ReadonlyArray<Transaction>,
  userId: string,
  opts?: { accountId?: string | null; category?: string | null }
): Transaction[] {
  return transactions.filter((t) => {
    if (t.userId !== userId) return false;
    if (t.isReversed) return false;
    if (t.type === 'TRANSFER') return false;
    if (opts?.accountId && t.accountId !== opts.accountId) return false;
    if (opts?.category && t.category !== opts.category) return false;
    return true;
  });
}

export function buildMonthlyReport(params: {
  user: { id: string; name: string; email: string };
  currency: string;
  month: string;
  accountId?: string | null;
  category?: string | null;
  accounts: ReadonlyArray<FinancialAccount>;
  transactions: ReadonlyArray<Transaction>;
  anomalyFeedback: ReadonlyArray<AnomalyFeedbackRecord>;
  blockHeight: number;
}): MonthlyReportData {
  const preferredCurrency = (params.currency || 'INR').toUpperCase();
  const accountCurrencyMap = buildCurrencyMap(params.accounts, preferredCurrency);
  const scoped = filterAuthoritativeTxs(params.transactions, params.user.id, {
    accountId: params.accountId,
    category: params.category,
  }).filter((t) => t.date.startsWith(params.month));

  const { hasMultipleCurrencies, currencyBreakdown } = computeCurrencyBreakdown(
    scoped,
    accountCurrencyMap,
    preferredCurrency
  );

  // Primary-currency reconciliation totals (if multi-currency exists, primary-currency items reconcile cleanly;
  // if user holds only foreign currency in selected account/period, report totals in that currency)
  const effectiveCurrency =
    params.accountId && accountCurrencyMap.has(params.accountId)
      ? accountCurrencyMap.get(params.accountId)!
      : preferredCurrency;

  const primaryTxs = hasMultipleCurrencies
    ? scoped.filter(
        (t) => resolveTxCurrency(t, accountCurrencyMap, preferredCurrency) === effectiveCurrency
      )
    : scoped;

  let incomeMinor = 0;
  let grossExpenseMinor = 0;
  let refundMinor = 0;
  const catMinor = new Map<string, { minor: number; count: number }>();
  const dailyMap = new Map<string, { incomeMinor: number; expenseMinor: number }>();

  for (const t of primaryTxs) {
    const amt = toMinorUnits(t.amount);
    const day = dailyMap.get(t.date) || { incomeMinor: 0, expenseMinor: 0 };
    if (t.type === 'INCOME') {
      incomeMinor += amt;
      day.incomeMinor += amt;
    } else if (t.type === 'EXPENSE') {
      grossExpenseMinor += amt;
      day.expenseMinor += amt;
      const cur = catMinor.get(t.category) || { minor: 0, count: 0 };
      cur.minor += amt;
      cur.count += 1;
      catMinor.set(t.category, cur);
    } else if (t.type === 'REFUND') {
      refundMinor += amt;
      day.expenseMinor = Math.max(0, day.expenseMinor - amt);
      const cur = catMinor.get(t.category) || { minor: 0, count: 0 };
      cur.minor = Math.max(0, cur.minor - amt);
      catMinor.set(t.category, cur);
    }
    dailyMap.set(t.date, day);
  }

  const netExpenseMinor = Math.max(0, grossExpenseMinor - refundMinor);
  const netSavingsMinor = incomeMinor - netExpenseMinor;
  const totalIncome = fromMinorUnits(incomeMinor);
  const totalExpense = fromMinorUnits(netExpenseMinor);
  const totalRefunds = fromMinorUnits(refundMinor);
  const netSavings = fromMinorUnits(netSavingsMinor);
  const savingsRate =
    incomeMinor > 0 ? Number(((netSavingsMinor / incomeMinor) * 100).toFixed(1)) : null;

  const categoryBreakdown = Array.from(catMinor.entries())
    .map(([category, v]) => ({
      category,
      amount: fromMinorUnits(v.minor),
      percentage: netExpenseMinor > 0 ? Number(((v.minor / netExpenseMinor) * 100).toFixed(1)) : 0,
      transactionCount: v.count,
    }))
    .filter((c) => c.amount > 0)
    .sort((a, b) => b.amount - a.amount);

  const dailyCashflow = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({
      date,
      income: fromMinorUnits(v.incomeMinor),
      expense: fromMinorUnits(v.expenseMinor),
      net: fromMinorUnits(v.incomeMinor - v.expenseMinor),
    }));

  const anomaliesRes = detectExplainableAnomalies({
    userId: params.user.id,
    currency: effectiveCurrency,
    transactions: params.transactions,
    feedback: params.anomalyFeedback,
  });
  const monthAnomalies = anomaliesRes.anomalies.filter((a) =>
    a.transactionDate.startsWith(params.month)
  );

  const transactionsPreview = [...scoped]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 200)
    .map((t) => ({
      id: t.id,
      date: t.date,
      description: t.description,
      merchant: t.merchant,
      category: t.category,
      type: t.type,
      amount: roundMoney(t.amount),
      currency: resolveTxCurrency(t, accountCurrencyMap, preferredCurrency),
      paymentMethod: t.paymentMethod,
    }));

  const seal = buildSeal(
    {
      reportType: 'monthly',
      userId: params.user.id,
      month: params.month,
      currency: effectiveCurrency,
      totalIncome,
      totalExpense,
      netSavings,
      txCount: scoped.length,
    },
    params.blockHeight
  );

  return {
    reportType: 'monthly',
    month: params.month,
    currency: effectiveCurrency,
    filters: {
      month: params.month,
      accountId: params.accountId || null,
      category: params.category || null,
    },
    user: params.user,
    summary: {
      totalIncome,
      totalExpense,
      totalRefunds,
      netSavings,
      savingsRate,
      transactionCount: scoped.length,
      anomalyCount: monthAnomalies.length,
      isEmpty: scoped.length === 0,
    },
    hasMultipleCurrencies,
    currencyBreakdown,
    categoryBreakdown,
    dailyCashflow,
    anomaliesSummary: monthAnomalies.map((a) => ({
      description: a.transactionDescription,
      amount: a.transactionAmount,
      date: a.transactionDate,
      category: a.category,
      deviation: a.deviationMultiplier,
      status: a.status,
    })),
    transactionsPreview,
    cryptographicSeal: seal,
  };
}

export function buildAnnualReport(params: {
  user: { id: string; name: string; email: string };
  currency: string;
  year: string;
  accountId?: string | null;
  accounts: ReadonlyArray<FinancialAccount>;
  transactions: ReadonlyArray<Transaction>;
  blockHeight: number;
}): AnnualReportData {
  const preferredCurrency = (params.currency || 'INR').toUpperCase();
  const accountCurrencyMap = buildCurrencyMap(params.accounts, preferredCurrency);
  const scoped = filterAuthoritativeTxs(params.transactions, params.user.id, {
    accountId: params.accountId,
  }).filter((t) => t.date.startsWith(`${params.year}-`));

  const { hasMultipleCurrencies, currencyBreakdown } = computeCurrencyBreakdown(
    scoped,
    accountCurrencyMap,
    preferredCurrency
  );

  const effectiveCurrency =
    params.accountId && accountCurrencyMap.has(params.accountId)
      ? accountCurrencyMap.get(params.accountId)!
      : preferredCurrency;

  const primaryTxs = hasMultipleCurrencies
    ? scoped.filter(
        (t) => resolveTxCurrency(t, accountCurrencyMap, preferredCurrency) === effectiveCurrency
      )
    : scoped;

  const monthNames = [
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
  const buckets = Array.from({ length: 12 }, (_, idx) => ({
    month: `${params.year}-${String(idx + 1).padStart(2, '0')}`,
    label: monthNames[idx],
    incomeMinor: 0,
    expenseMinor: 0,
    count: 0,
  }));

  const catMinor = new Map<string, number>();

  for (const t of primaryTxs) {
    const mIdx = Number(t.date.slice(5, 7)) - 1;
    if (mIdx < 0 || mIdx > 11) continue;
    const b = buckets[mIdx];
    const amt = toMinorUnits(t.amount);
    if (t.type === 'INCOME') {
      b.incomeMinor += amt;
    } else if (t.type === 'EXPENSE') {
      b.expenseMinor += amt;
      catMinor.set(t.category, (catMinor.get(t.category) || 0) + amt);
    } else if (t.type === 'REFUND') {
      b.expenseMinor = Math.max(0, b.expenseMinor - amt);
      catMinor.set(t.category, Math.max(0, (catMinor.get(t.category) || 0) - amt));
    }
    b.count += 1;
  }

  let totalIncomeMinor = 0;
  let totalExpenseMinor = 0;
  let activeMonths = 0;
  let bestSavingsMonth: { month: string; netSavings: number } | null = null;
  let highestSpendMonth: { month: string; expense: number } | null = null;

  const monthlySeries = buckets.map((b) => {
    totalIncomeMinor += b.incomeMinor;
    totalExpenseMinor += b.expenseMinor;
    if (b.count > 0) activeMonths += 1;
    const income = fromMinorUnits(b.incomeMinor);
    const expense = fromMinorUnits(b.expenseMinor);
    const netSavings = fromMinorUnits(b.incomeMinor - b.expenseMinor);
    const savingsRate =
      b.incomeMinor > 0
        ? Number((((b.incomeMinor - b.expenseMinor) / b.incomeMinor) * 100).toFixed(1))
        : null;

    if (b.count > 0) {
      if (!bestSavingsMonth || netSavings > bestSavingsMonth.netSavings) {
        bestSavingsMonth = { month: b.month, netSavings };
      }
      if (!highestSpendMonth || expense > highestSpendMonth.expense) {
        highestSpendMonth = { month: b.month, expense };
      }
    }

    return {
      month: b.month,
      label: b.label,
      income,
      expense,
      netSavings,
      savingsRate,
      transactionCount: b.count,
    };
  });

  const totalIncome = fromMinorUnits(totalIncomeMinor);
  const totalExpense = fromMinorUnits(totalExpenseMinor);
  const netSavings = fromMinorUnits(totalIncomeMinor - totalExpenseMinor);
  const savingsRate =
    totalIncomeMinor > 0
      ? Number((((totalIncomeMinor - totalExpenseMinor) / totalIncomeMinor) * 100).toFixed(1))
      : null;
  const divisor = Math.max(1, activeMonths);

  const categoryBreakdown = Array.from(catMinor.entries())
    .map(([category, minor]) => ({
      category,
      amount: fromMinorUnits(minor),
      percentage:
        totalExpenseMinor > 0 ? Number(((minor / totalExpenseMinor) * 100).toFixed(1)) : 0,
    }))
    .filter((c) => c.amount > 0)
    .sort((a, b) => b.amount - a.amount);

  return {
    reportType: 'annual',
    year: params.year,
    currency: effectiveCurrency,
    filters: {
      year: params.year,
      accountId: params.accountId || null,
    },
    user: params.user,
    summary: {
      totalIncome,
      totalExpense,
      netSavings,
      savingsRate,
      avgMonthlyIncome: activeMonths > 0 ? roundMoney(totalIncome / divisor) : 0,
      avgMonthlyExpense: activeMonths > 0 ? roundMoney(totalExpense / divisor) : 0,
      transactionCount: scoped.length,
      activeMonths,
      bestSavingsMonth,
      highestSpendMonth,
      isEmpty: scoped.length === 0,
    },
    hasMultipleCurrencies,
    currencyBreakdown,
    monthlySeries,
    categoryBreakdown,
    cryptographicSeal: buildSeal(
      {
        reportType: 'annual',
        userId: params.user.id,
        year: params.year,
        currency: effectiveCurrency,
        totalIncome,
        totalExpense,
        netSavings,
        txCount: scoped.length,
      },
      params.blockHeight
    ),
  };
}

export function buildSpendingSummaryReport(params: {
  user: { id: string; name: string; email: string };
  currency: string;
  startDate: string;
  endDate: string;
  accountId?: string | null;
  category?: string | null;
  accounts: ReadonlyArray<FinancialAccount>;
  transactions: ReadonlyArray<Transaction>;
  blockHeight: number;
}): SpendingSummaryReportData {
  const preferredCurrency = (params.currency || 'INR').toUpperCase();
  const accountCurrencyMap = buildCurrencyMap(params.accounts, preferredCurrency);

  const scoped = filterAuthoritativeTxs(params.transactions, params.user.id, {
    accountId: params.accountId,
    category: params.category,
  }).filter(
    (t) =>
      (t.type === 'EXPENSE' || t.type === 'REFUND') &&
      t.date >= params.startDate &&
      t.date <= params.endDate
  );

  const { hasMultipleCurrencies, currencyBreakdown } = computeCurrencyBreakdown(
    scoped,
    accountCurrencyMap,
    preferredCurrency
  );

  const effectiveCurrency =
    params.accountId && accountCurrencyMap.has(params.accountId)
      ? accountCurrencyMap.get(params.accountId)!
      : preferredCurrency;

  const primaryTxs = hasMultipleCurrencies
    ? scoped.filter(
        (t) => resolveTxCurrency(t, accountCurrencyMap, preferredCurrency) === effectiveCurrency
      )
    : scoped;

  let grossOutflowMinor = 0;
  let refundsMinor = 0;
  let weekdayMinor = 0;
  let weekendMinor = 0;
  let fixedMinor = 0;
  let discMinor = 0;
  let expenseCount = 0;

  const catMap = new Map<string, { minor: number; count: number }>();
  const merchMap = new Map<string, { minor: number; count: number }>();
  const methodMap = new Map<string, { minor: number; count: number }>();

  for (const t of primaryTxs) {
    const amt = toMinorUnits(t.amount);
    const dow = new Date(`${t.date.slice(0, 10)}T00:00:00Z`).getUTCDay();
    const isWeekend = dow === 0 || dow === 6;

    if (t.type === 'EXPENSE') {
      grossOutflowMinor += amt;
      expenseCount += 1;
      if (isWeekend) weekendMinor += amt;
      else weekdayMinor += amt;
      if (FIXED_EXPENSE_CATEGORIES.has(t.category)) fixedMinor += amt;
      else discMinor += amt;

      const c = catMap.get(t.category) || { minor: 0, count: 0 };
      c.minor += amt;
      c.count += 1;
      catMap.set(t.category, c);

      const mKey = (t.merchant || t.description || 'Unknown Merchant').trim();
      const m = merchMap.get(mKey) || { minor: 0, count: 0 };
      m.minor += amt;
      m.count += 1;
      merchMap.set(mKey, m);

      const pKey = t.paymentMethod || 'Other';
      const p = methodMap.get(pKey) || { minor: 0, count: 0 };
      p.minor += amt;
      p.count += 1;
      methodMap.set(pKey, p);
    } else if (t.type === 'REFUND') {
      refundsMinor += amt;
      if (isWeekend) weekendMinor = Math.max(0, weekendMinor - amt);
      else weekdayMinor = Math.max(0, weekdayMinor - amt);
      if (FIXED_EXPENSE_CATEGORIES.has(t.category)) fixedMinor = Math.max(0, fixedMinor - amt);
      else discMinor = Math.max(0, discMinor - amt);

      const c = catMap.get(t.category);
      if (c) c.minor = Math.max(0, c.minor - amt);
    }
  }

  const netMinor = Math.max(0, grossOutflowMinor - refundsMinor);
  const categoryBreakdown = Array.from(catMap.entries())
    .map(([category, v]) => ({
      category,
      amount: fromMinorUnits(v.minor),
      percentage: netMinor > 0 ? Number(((v.minor / netMinor) * 100).toFixed(1)) : 0,
      count: v.count,
    }))
    .filter((c) => c.amount > 0)
    .sort((a, b) => b.amount - a.amount);

  const topMerchants = Array.from(merchMap.entries())
    .map(([merchant, v]) => ({
      merchant,
      amount: fromMinorUnits(v.minor),
      count: v.count,
      sharePct:
        grossOutflowMinor > 0 ? Number(((v.minor / grossOutflowMinor) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 15);

  const paymentMethods = Array.from(methodMap.entries())
    .map(([method, v]) => ({
      method,
      amount: fromMinorUnits(v.minor),
      count: v.count,
      sharePct:
        grossOutflowMinor > 0 ? Number(((v.minor / grossOutflowMinor) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  const transactionsPreview = [...scoped]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 250)
    .map((t) => ({
      id: t.id,
      date: t.date,
      description: t.description,
      merchant: t.merchant,
      category: t.category,
      type: t.type,
      amount: roundMoney(t.amount),
      currency: resolveTxCurrency(t, accountCurrencyMap, preferredCurrency),
      paymentMethod: t.paymentMethod,
    }));

  return {
    reportType: 'spending',
    currency: effectiveCurrency,
    filters: {
      startDate: params.startDate,
      endDate: params.endDate,
      accountId: params.accountId || null,
      category: params.category || null,
    },
    user: params.user,
    summary: {
      totalOutflow: fromMinorUnits(grossOutflowMinor),
      totalRefunds: fromMinorUnits(refundsMinor),
      netSpending: fromMinorUnits(netMinor),
      transactionCount: scoped.length,
      averageTransaction:
        expenseCount > 0 ? roundMoney(fromMinorUnits(grossOutflowMinor) / expenseCount) : 0,
      weekdayAmount: fromMinorUnits(weekdayMinor),
      weekendAmount: fromMinorUnits(weekendMinor),
      fixedAmount: fromMinorUnits(fixedMinor),
      discretionaryAmount: fromMinorUnits(discMinor),
      isEmpty: scoped.length === 0,
    },
    hasMultipleCurrencies,
    currencyBreakdown,
    categoryBreakdown,
    topMerchants,
    paymentMethods,
    transactionsPreview,
    cryptographicSeal: buildSeal(
      {
        reportType: 'spending',
        userId: params.user.id,
        startDate: params.startDate,
        endDate: params.endDate,
        currency: effectiveCurrency,
        netSpending: fromMinorUnits(netMinor),
        txCount: scoped.length,
      },
      params.blockHeight
    ),
  };
}

export function buildNetWorthReport(params: {
  user: { id: string; name: string; email: string };
  currency: string;
  accounts: ReadonlyArray<FinancialAccount>;
  loans: ReadonlyArray<Loan>;
  blockHeight: number;
}): NetWorthReportData {
  const preferredCurrency = (params.currency || 'INR').toUpperCase();
  const activeAccounts = params.accounts.filter((a) => a.status !== 'CLOSED');
  const activeLoans = params.loans.filter((l) => l.status === 'ACTIVE' || l.status === 'DEFAULTED');

  const byCurr = new Map<string, { count: number; assetsMinor: number; liabMinor: number }>();
  let totalAssetsMinor = 0;
  let totalAccLiabMinor = 0;
  let liquidMinor = 0;
  let investmentMinor = 0;

  for (const a of activeAccounts) {
    const curr = (a.currency || preferredCurrency).toUpperCase();
    const bucket = byCurr.get(curr) || { count: 0, assetsMinor: 0, liabMinor: 0 };
    bucket.count += 1;
    const balMinor = toMinorUnits(a.currentBalance);
    const isLiability = a.accountType === 'CREDIT_CARD' || a.accountType === 'LIABILITY';

    if (isLiability) {
      const absLiab = Math.abs(balMinor);
      bucket.liabMinor += absLiab;
      if (curr === preferredCurrency) totalAccLiabMinor += absLiab;
    } else if (balMinor < 0) {
      const absLiab = Math.abs(balMinor);
      bucket.liabMinor += absLiab;
      if (curr === preferredCurrency) totalAccLiabMinor += absLiab;
    } else {
      bucket.assetsMinor += balMinor;
      if (curr === preferredCurrency) {
        totalAssetsMinor += balMinor;
        if (a.accountType === 'INVESTMENT') investmentMinor += balMinor;
        else liquidMinor += balMinor;
      }
    }
    byCurr.set(curr, bucket);
  }

  // If user has accounts ONLY in a single non-preferred currency, compute headline totals in that currency
  const currencies = Array.from(byCurr.keys());
  const effectiveCurrency =
    currencies.length === 1 && currencies[0] !== preferredCurrency
      ? currencies[0]
      : preferredCurrency;

  if (effectiveCurrency !== preferredCurrency) {
    const b = byCurr.get(effectiveCurrency)!;
    totalAssetsMinor = b.assetsMinor;
    totalAccLiabMinor = b.liabMinor;
    liquidMinor = activeAccounts
      .filter(
        (a) =>
          a.accountType !== 'INVESTMENT' &&
          a.accountType !== 'CREDIT_CARD' &&
          a.accountType !== 'LIABILITY' &&
          a.currentBalance > 0
      )
      .reduce((s, a) => s + toMinorUnits(a.currentBalance), 0);
    investmentMinor = activeAccounts
      .filter((a) => a.accountType === 'INVESTMENT' && a.currentBalance > 0)
      .reduce((s, a) => s + toMinorUnits(a.currentBalance), 0);
  }

  const totalLoanLiabMinor = activeLoans.reduce(
    (s, l) => s + Math.max(0, toMinorUnits(l.outstandingBalance)),
    0
  );
  const totalLiabMinor = totalAccLiabMinor + totalLoanLiabMinor;
  const netWorthMinor = totalAssetsMinor - totalLiabMinor;

  const accountsByCurrency = Array.from(byCurr.entries()).map(([currency, v]) => ({
    currency,
    accountCount: v.count,
    assets: fromMinorUnits(v.assetsMinor),
    liabilities: fromMinorUnits(v.liabMinor),
    netBalance: fromMinorUnits(v.assetsMinor - v.liabMinor),
  }));

  const asOfDate = new Date().toISOString().slice(0, 10);

  return {
    reportType: 'net-worth',
    asOfDate,
    currency: effectiveCurrency,
    user: params.user,
    summary: {
      totalAssets: fromMinorUnits(totalAssetsMinor),
      totalAccountLiabilities: fromMinorUnits(totalAccLiabMinor),
      totalLoanLiabilities: fromMinorUnits(totalLoanLiabMinor),
      totalLiabilities: fromMinorUnits(totalLiabMinor),
      netWorth: fromMinorUnits(netWorthMinor),
      liquidAssets: fromMinorUnits(liquidMinor),
      investmentAssets: fromMinorUnits(investmentMinor),
      activeAccountCount: activeAccounts.length,
      activeLoanCount: activeLoans.length,
      isEmpty: activeAccounts.length === 0 && activeLoans.length === 0,
    },
    hasMultipleCurrencies: accountsByCurrency.length > 1,
    accountsByCurrency,
    accounts: activeAccounts.map((a) => ({
      id: a.id,
      name: a.name,
      institution: a.institution,
      accountType: a.accountType,
      currency: (a.currency || preferredCurrency).toUpperCase(),
      currentBalance: roundMoney(a.currentBalance),
      availableBalance: roundMoney(a.availableBalance),
      status: a.status,
    })),
    loans: activeLoans.map((l) => ({
      id: l.id,
      loanName: l.loanName,
      lender: l.lender,
      loanType: l.loanType,
      principal: roundMoney(l.principal),
      outstandingBalance: roundMoney(l.outstandingBalance),
      interestRate: l.interestRate,
      emi: roundMoney(l.emi),
      status: l.status,
    })),
    cryptographicSeal: buildSeal(
      {
        reportType: 'net-worth',
        userId: params.user.id,
        asOfDate,
        currency: effectiveCurrency,
        totalAssets: fromMinorUnits(totalAssetsMinor),
        totalLiabilities: fromMinorUnits(totalLiabMinor),
        netWorth: fromMinorUnits(netWorthMinor),
      },
      params.blockHeight
    ),
  };
}

export function buildBudgetPerformanceReport(params: {
  user: { id: string; name: string; email: string };
  currency: string;
  month: string;
  budgets: ReadonlyArray<Budget>;
  accounts: ReadonlyArray<FinancialAccount>;
  transactions: ReadonlyArray<Transaction>;
  blockHeight: number;
}): BudgetReportData {
  const preferredCurrency = (params.currency || 'INR').toUpperCase();
  const enriched = computeBudgetsWithRollover({
    budgets: [...params.budgets],
    transactions: [...params.transactions],
    accounts: [...params.accounts],
    preferredCurrency,
  });

  const target = enriched.find((b) => b.month === params.month);
  if (!target) {
    return {
      reportType: 'budget',
      month: params.month,
      currency: preferredCurrency,
      user: params.user,
      hasBudget: false,
      summary: {
        configuredBudget: 0,
        rolloverCarryIn: 0,
        effectiveBudget: 0,
        spentAmount: 0,
        remainingAmount: 0,
        overspendAmount: 0,
        utilizationPct: 0,
        status: 'NO_BUDGET',
      },
      categories: [],
      excludedForeignCurrency: { count: 0, currencies: [], totalByCurrency: {} },
      alerts: [],
      cryptographicSeal: buildSeal(
        {
          reportType: 'budget',
          userId: params.user.id,
          month: params.month,
          hasBudget: false,
        },
        params.blockHeight
      ),
    };
  }

  return {
    reportType: 'budget',
    month: params.month,
    currency: preferredCurrency,
    user: params.user,
    hasBudget: true,
    summary: {
      configuredBudget: target.totalBudget,
      rolloverCarryIn: target.rolloverCarryIn,
      effectiveBudget: target.effectiveBudget,
      spentAmount: target.spentAmount,
      remainingAmount: target.remainingAmount,
      overspendAmount: target.overspendAmount,
      utilizationPct: target.progressPercent,
      status: target.status,
    },
    categories: target.categoryBudgets.map((c) => ({
      category: c.category,
      allocated: c.allocatedAmount,
      spent: c.spent,
      remaining: c.remaining,
      overage: c.overage,
      utilizationPct: c.utilizationPct,
      status: c.status,
    })),
    excludedForeignCurrency: target.excludedForeignCurrency,
    alerts: target.alerts.map((a) => ({
      scope: a.scope,
      category: a.category,
      severity: a.severity,
      message: a.message,
    })),
    cryptographicSeal: buildSeal(
      {
        reportType: 'budget',
        userId: params.user.id,
        month: params.month,
        effectiveBudget: target.effectiveBudget,
        spentAmount: target.spentAmount,
        overspendAmount: target.overspendAmount,
      },
      params.blockHeight
    ),
  };
}

/**
 * Generates formula-injection-safe CSV documents for any of the 5 authoritative report types.
 */
export function serializeReportToSafeCsv(
  report:
    | MonthlyReportData
    | AnnualReportData
    | SpendingSummaryReportData
    | NetWorthReportData
    | BudgetReportData
): { fileName: string; csv: string } {
  if (report.reportType === 'monthly') {
    const headers = [
      'Section',
      'Date_Or_Category',
      'Description_Or_Merchant',
      'Type',
      'Currency',
      'Amount',
      'Percent_Or_Method',
    ];
    const rows: unknown[][] = [
      [
        'SUMMARY',
        report.month,
        'Total Income',
        'INCOME',
        report.currency,
        report.summary.totalIncome,
        '',
      ],
      [
        'SUMMARY',
        report.month,
        'Total Expense',
        'EXPENSE',
        report.currency,
        report.summary.totalExpense,
        '',
      ],
      [
        'SUMMARY',
        report.month,
        'Net Savings',
        'NET',
        report.currency,
        report.summary.netSavings,
        report.summary.savingsRate !== null ? `${report.summary.savingsRate}%` : 'N/A',
      ],
      ...report.categoryBreakdown.map((c) => [
        'CATEGORY',
        c.category,
        `${c.transactionCount} transactions`,
        'EXPENSE',
        report.currency,
        c.amount,
        `${c.percentage}%`,
      ]),
      ...report.transactionsPreview.map((t) => [
        'TRANSACTION',
        t.date,
        `${t.description} (${t.merchant})`,
        t.type,
        t.currency,
        t.amount,
        t.paymentMethod,
      ]),
    ];
    return {
      fileName: `cipherledger-monthly-report-${report.month}.csv`,
      csv: serializeCsv(headers, rows),
    };
  }

  if (report.reportType === 'annual') {
    const headers = [
      'Month',
      'Currency',
      'Income',
      'Expenses',
      'Net_Savings',
      'Savings_Rate_Pct',
      'Transactions',
    ];
    const rows: unknown[][] = [
      ...report.monthlySeries.map((m) => [
        m.month,
        report.currency,
        m.income,
        m.expense,
        m.netSavings,
        m.savingsRate !== null ? `${m.savingsRate}%` : 'N/A',
        m.transactionCount,
      ]),
      [
        `TOTAL_${report.year}`,
        report.currency,
        report.summary.totalIncome,
        report.summary.totalExpense,
        report.summary.netSavings,
        report.summary.savingsRate !== null ? `${report.summary.savingsRate}%` : 'N/A',
        report.summary.transactionCount,
      ],
    ];
    return {
      fileName: `cipherledger-annual-report-${report.year}.csv`,
      csv: serializeCsv(headers, rows),
    };
  }

  if (report.reportType === 'spending') {
    const headers = [
      'Date',
      'Description',
      'Merchant',
      'Category',
      'Type',
      'Currency',
      'Amount',
      'Payment_Method',
    ];
    const rows = report.transactionsPreview.map((t) => [
      t.date,
      t.description,
      t.merchant,
      t.category,
      t.type,
      t.currency,
      t.amount,
      t.paymentMethod,
    ]);
    return {
      fileName: `cipherledger-spending-${report.filters.startDate}-to-${report.filters.endDate}.csv`,
      csv: serializeCsv(headers, rows),
    };
  }

  if (report.reportType === 'net-worth') {
    const headers = [
      'Classification',
      'Name',
      'Institution_Or_Lender',
      'Type',
      'Currency',
      'Balance',
      'Status',
    ];
    const rows: unknown[][] = [
      ...report.accounts.map((a) => [
        a.accountType === 'CREDIT_CARD' || a.accountType === 'LIABILITY' ? 'LIABILITY' : 'ASSET',
        a.name,
        a.institution,
        a.accountType,
        a.currency,
        a.currentBalance,
        a.status,
      ]),
      ...report.loans.map((l) => [
        'LOAN_LIABILITY',
        l.loanName,
        l.lender,
        l.loanType,
        report.currency,
        -Math.abs(l.outstandingBalance),
        l.status,
      ]),
      [
        'NET_WORTH',
        'Total Net Worth',
        'Reconciled Balance Sheet',
        'SUMMARY',
        report.currency,
        report.summary.netWorth,
        report.asOfDate,
      ],
    ];
    return {
      fileName: `cipherledger-net-worth-${report.asOfDate}.csv`,
      csv: serializeCsv(headers, rows),
    };
  }

  // budget
  const headers = [
    'Category',
    'Currency',
    'Allocated',
    'Spent',
    'Remaining',
    'Overage',
    'Utilization_Pct',
    'Status',
  ];
  const rows: unknown[][] = [
    ...report.categories.map((c) => [
      c.category,
      report.currency,
      c.allocated,
      c.spent,
      c.remaining,
      c.overage,
      `${c.utilizationPct}%`,
      c.status,
    ]),
    [
      'TOTAL_EFFECTIVE_BUDGET',
      report.currency,
      report.summary.effectiveBudget,
      report.summary.spentAmount,
      report.summary.remainingAmount,
      report.summary.overspendAmount,
      `${report.summary.utilizationPct}%`,
      report.summary.status,
    ],
  ];
  return {
    fileName: `cipherledger-budget-report-${report.month}.csv`,
    csv: serializeCsv(headers, rows),
  };
}
