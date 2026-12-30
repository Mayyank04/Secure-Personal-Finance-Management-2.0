import { toMinorUnits, fromMinorUnits, normalizeCurrency } from '../core/money.js';
import type { AccountType, FinancialAccount, Loan, Transaction } from '../types.js';

export const VALID_ACCOUNT_TYPES: ReadonlyArray<AccountType> = [
  'BANK',
  'SAVINGS',
  'CASH',
  'UPI',
  'DEBIT_CARD',
  'CREDIT_CARD',
  'INVESTMENT',
  'ASSET',
  'LIABILITY',
];

export const LIABILITY_ACCOUNT_TYPES = new Set<AccountType>(['CREDIT_CARD', 'LIABILITY']);

export interface AccountBalanceHistoryPoint {
  date: string;
  label: string;
  delta: number;
  balance: number;
  type: 'OPENING' | 'INCOME' | 'EXPENSE' | 'ADJUSTMENT';
  transactionId?: string;
  category?: string;
}

export interface AccountReconciliationReport {
  accountId: string;
  currency: string;
  openingBalance: number;
  expectedBalance: number;
  storedBalance: number;
  discrepancy: number;
  isReconciled: boolean;
  expectedAvailableBalance: number;
  storedAvailableBalance: number;
  transactionCount: number;
  totalInflows: number;
  totalOutflows: number;
  history: AccountBalanceHistoryPoint[];
}

export interface AccountsCurrencySummary {
  currency: string;
  accountCount: number;
  assets: number;
  liabilities: number;
  netBalance: number;
  availableBalance: number;
}

export interface AccountsPortfolioSummary {
  totalAssets: number;
  totalAccountLiabilities: number;
  totalLoanLiabilities: number;
  totalLiabilities: number;
  netLiquidBalance: number;
  totalNetWorth: number;
  availableBalance: number;
  accountCount: number;
  activeAccountCount: number;
  archivedAccountCount: number;
  accountsByCurrency: AccountsCurrencySummary[];
  hasMultipleCurrencies: boolean;
  reconciled: boolean;
}

export function isValidAccountType(value: unknown): value is AccountType {
  return typeof value === 'string' && VALID_ACCOUNT_TYPES.includes(value as AccountType);
}

/**
 * Authoritative available balance derivation in exact minor units.
 * Matches PostgreSQL trigger/adapter formula cleanly.
 */
export function computeAvailableBalance(
  accountType: AccountType,
  currentBalance: number,
  creditLimit?: number
): number {
  const curMinor = toMinorUnits(currentBalance);
  if (accountType === 'CREDIT_CARD' && creditLimit !== undefined && creditLimit !== null) {
    const limitMinor = toMinorUnits(creditLimit);
    return fromMinorUnits(Math.max(0, limitMinor + curMinor));
  }
  return fromMinorUnits(curMinor);
}

/**
 * Computes authoritative ledger balance and chronological running-balance history
 * for a single account from its opening balance and linked transactions.
 */
export function computeAccountReconciliation(
  account: FinancialAccount,
  linkedTransactions: Transaction[]
): AccountReconciliationReport {
  const openingMinor = toMinorUnits(account.openingBalance ?? 0);
  const storedMinor = toMinorUnits(account.currentBalance ?? 0);
  const storedAvailMinor = toMinorUnits(account.availableBalance ?? account.currentBalance ?? 0);

  const sortedTxs = linkedTransactions
    .filter((t) => t.accountId === account.id && t.userId === account.userId)
    .slice()
    .sort(
      (a, b) =>
        String(a.date || '').localeCompare(String(b.date || '')) ||
        String(a.createdAt || '').localeCompare(String(b.createdAt || '')) ||
        a.id.localeCompare(b.id)
    );

  let runningMinor = openingMinor;
  let totalInflowsMinor = 0;
  let totalOutflowsMinor = 0;

  const openingDate =
    (account.createdAt && String(account.createdAt).slice(0, 10)) ||
    (sortedTxs[0]?.date
      ? String(sortedTxs[0].date).slice(0, 10)
      : new Date().toISOString().slice(0, 10));

  const history: AccountBalanceHistoryPoint[] = [
    {
      date: openingDate,
      label: 'Opening Balance',
      delta: fromMinorUnits(openingMinor),
      balance: fromMinorUnits(runningMinor),
      type: 'OPENING',
    },
  ];

  for (const tx of sortedTxs) {
    const amtMinor = toMinorUnits(Math.abs(tx.amount || 0));
    const txType = String(tx.type || 'EXPENSE').toUpperCase();
    let deltaMinor = 0;
    if (txType === 'INCOME' || txType === 'REFUND') {
      deltaMinor = amtMinor;
      totalInflowsMinor += amtMinor;
    } else if (txType === 'EXPENSE') {
      deltaMinor = -amtMinor;
      totalOutflowsMinor += amtMinor;
    } else if (txType === 'ADJUSTMENT') {
      deltaMinor = toMinorUnits(tx.amount || 0);
      if (deltaMinor >= 0) totalInflowsMinor += deltaMinor;
      else totalOutflowsMinor += Math.abs(deltaMinor);
    }
    runningMinor += deltaMinor;

    history.push({
      date: String(tx.date || '').slice(0, 10),
      label: tx.description || tx.merchant || 'Ledger Entry',
      delta: fromMinorUnits(deltaMinor),
      balance: fromMinorUnits(runningMinor),
      type:
        txType === 'INCOME' || txType === 'REFUND'
          ? 'INCOME'
          : txType === 'ADJUSTMENT'
            ? 'ADJUSTMENT'
            : 'EXPENSE',
      transactionId: tx.id,
      category: tx.category,
    });
  }

  const expectedBalance = fromMinorUnits(runningMinor);
  const discrepancyMinor = runningMinor - storedMinor;
  const expectedAvailableBalance = computeAvailableBalance(
    account.accountType,
    expectedBalance,
    account.creditLimit
  );

  return {
    accountId: account.id,
    currency: normalizeCurrency(account.currency || 'INR', 'INR'),
    openingBalance: fromMinorUnits(openingMinor),
    expectedBalance,
    storedBalance: fromMinorUnits(storedMinor),
    discrepancy: fromMinorUnits(discrepancyMinor),
    isReconciled:
      discrepancyMinor === 0 && toMinorUnits(expectedAvailableBalance) === storedAvailMinor,
    expectedAvailableBalance,
    storedAvailableBalance: fromMinorUnits(storedAvailMinor),
    transactionCount: sortedTxs.length,
    totalInflows: fromMinorUnits(totalInflowsMinor),
    totalOutflows: fromMinorUnits(totalOutflowsMinor),
    history,
  };
}

/**
 * Computes exact minor-unit net-worth, assets, liabilities, available balance,
 * and per-currency portfolio summaries across active accounts (strictly excluding CLOSED/archived).
 */
export function computeAccountsPortfolioSummary(
  accounts: FinancialAccount[],
  loans: Loan[] = []
): AccountsPortfolioSummary {
  const activeAccounts = accounts.filter((a) => a.status !== 'CLOSED');
  const archivedAccounts = accounts.filter((a) => a.status === 'CLOSED');

  let assetsMinor = 0;
  let accountLiabilitiesMinor = 0;
  let availableMinor = 0;

  const byCurrency = new Map<
    string,
    { accountCount: number; assetsMinor: number; liabilitiesMinor: number; availableMinor: number }
  >();

  for (const acc of activeAccounts) {
    const curr = normalizeCurrency(acc.currency || 'INR', 'INR');
    const curMinor = toMinorUnits(acc.currentBalance ?? 0);
    const availMinor = toMinorUnits(
      computeAvailableBalance(acc.accountType, acc.currentBalance ?? 0, acc.creditLimit)
    );

    availableMinor += availMinor;

    let accAssetMinor = 0;
    let accLiabMinor = 0;
    if (LIABILITY_ACCOUNT_TYPES.has(acc.accountType)) {
      if (curMinor < 0) accLiabMinor = Math.abs(curMinor);
      else if (curMinor > 0) accAssetMinor = curMinor;
    } else {
      if (curMinor >= 0) accAssetMinor = curMinor;
      else accLiabMinor = Math.abs(curMinor);
    }

    assetsMinor += accAssetMinor;
    accountLiabilitiesMinor += accLiabMinor;

    const bucket = byCurrency.get(curr) || {
      accountCount: 0,
      assetsMinor: 0,
      liabilitiesMinor: 0,
      availableMinor: 0,
    };
    bucket.accountCount += 1;
    bucket.assetsMinor += accAssetMinor;
    bucket.liabilitiesMinor += accLiabMinor;
    bucket.availableMinor += availMinor;
    byCurrency.set(curr, bucket);
  }

  const loanLiabilitiesMinor = loans
    .filter((l) => l.status === 'ACTIVE')
    .reduce((sum, l) => sum + toMinorUnits(Math.max(0, l.outstandingBalance || 0)), 0);

  const totalAssets = fromMinorUnits(assetsMinor);
  const totalAccountLiabilities = fromMinorUnits(accountLiabilitiesMinor);
  const totalLoanLiabilities = fromMinorUnits(loanLiabilitiesMinor);
  const totalLiabilities = fromMinorUnits(accountLiabilitiesMinor + loanLiabilitiesMinor);
  const netLiquidBalance = fromMinorUnits(assetsMinor - accountLiabilitiesMinor);
  const totalNetWorth = fromMinorUnits(
    assetsMinor - accountLiabilitiesMinor - loanLiabilitiesMinor
  );
  const availableBalance = fromMinorUnits(availableMinor);

  const accountsByCurrency: AccountsCurrencySummary[] = Array.from(byCurrency.entries())
    .map(([currency, b]) => ({
      currency,
      accountCount: b.accountCount,
      assets: fromMinorUnits(b.assetsMinor),
      liabilities: fromMinorUnits(b.liabilitiesMinor),
      netBalance: fromMinorUnits(b.assetsMinor - b.liabilitiesMinor),
      availableBalance: fromMinorUnits(b.availableMinor),
    }))
    .sort((a, b) => b.accountCount - a.accountCount || a.currency.localeCompare(b.currency));

  return {
    totalAssets,
    totalAccountLiabilities,
    totalLoanLiabilities,
    totalLiabilities,
    netLiquidBalance,
    totalNetWorth,
    availableBalance,
    accountCount: accounts.length,
    activeAccountCount: activeAccounts.length,
    archivedAccountCount: archivedAccounts.length,
    accountsByCurrency,
    hasMultipleCurrencies: accountsByCurrency.length > 1,
    reconciled:
      toMinorUnits(totalNetWorth) === toMinorUnits(totalAssets) - toMinorUnits(totalLiabilities),
  };
}
