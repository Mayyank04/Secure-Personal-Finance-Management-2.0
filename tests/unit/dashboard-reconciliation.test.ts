import { describe, it, expect } from 'vitest';
import {
  computeDashboardOverview,
  validateDashboardFilters,
} from '../../server/services/dashboardService.js';
import type { Bill, Budget, FinancialAccount, Loan, Transaction } from '../../server/types.js';

const NOW = new Date('2026-12-15T12:00:00.000Z');

function makeAccount(overrides: Partial<FinancialAccount>): FinancialAccount {
  return {
    id: 'acc-1',
    userId: 'usr-1',
    name: 'Primary Checking',
    institution: 'Metro Bank',
    accountType: 'BANK',
    maskedIdentifier: '•••• 1111',
    currency: 'USD',
    openingBalance: 0,
    currentBalance: 0,
    availableBalance: 0,
    status: 'ACTIVE',
    isDemo: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: 'tx-1',
    userId: 'usr-1',
    accountId: 'acc-1',
    date: '2026-12-10',
    description: 'Sample Entry',
    amount: 100,
    type: 'EXPENSE',
    category: 'Groceries',
    paymentMethod: 'Bank Transfer',
    merchant: 'Market',
    aiConfidence: 95,
    blockchainHash: 'abc123',
    blockNumber: 1,
    blockchainVerified: true,
    createdAt: '2026-12-10T10:00:00Z',
    updatedAt: '2026-12-10T10:00:00Z',
    ...overrides,
  };
}

describe('Phase 08 — Authoritative Financial Dashboard Reconciliation', () => {
  it('returns strict zeros and NO_DATA for brand-new users with zero fabricated fallback values', () => {
    const result = computeDashboardOverview({
      userId: 'usr-new',
      preferredCurrency: 'USD',
      accounts: [],
      transactions: [],
      budgets: [],
      goals: [],
      bills: [],
      subscriptions: [],
      loans: [],
      recurring: [],
      filters: { period: 'LATEST' },
      now: NOW,
    });

    expect(result.currency).toBe('USD');
    expect(result.totalNetWorth).toBe(0);
    expect(result.availableBalance).toBe(0);
    expect(result.totalBalance).toBe(0);
    expect(result.monthlyIncome).toBe(0);
    expect(result.monthlyExpenses).toBe(0);
    expect(result.netSavings).toBe(0);
    expect(result.savingsRate).toBe(0);
    expect(result.hasBudget).toBe(false);
    expect(result.totalBudget).toBe(0);
    expect(result.budgetAdherenceRatio).toBe(0);
    expect(result.isEmptyPeriod).toBe(true);
    expect(result.financialHealth.hasData).toBe(false);
    expect(result.financialHealth.status).toBe('NO_DATA');
    expect(result.financialHealth.score).toBe(0);
    expect(result.insights).toEqual([]);
    expect(result.reconciliation.netWorthEqualsAssetsMinusLiabilities).toBe(true);
  });

  it('reconciles exact decimal assets, credit card debt, active loans, income, expenses, budgets, and bills', () => {
    const accounts: FinancialAccount[] = [
      makeAccount({
        id: 'acc-checking',
        currentBalance: 5000.45,
        availableBalance: 5000.45,
        currency: 'USD',
      }),
      makeAccount({
        id: 'acc-card',
        name: 'Visa Signature',
        accountType: 'CREDIT_CARD',
        currentBalance: -420.15,
        availableBalance: 4579.85,
        creditLimit: 5000,
        currency: 'USD',
      }),
    ];

    const loans: Loan[] = [
      {
        id: 'loan-1',
        userId: 'usr-1',
        lender: 'Auto Finance',
        loanName: 'Car Loan',
        loanType: 'VEHICLE_LOAN',
        principal: 10000,
        outstandingBalance: 1500.3,
        interestRate: 6.5,
        emi: 320,
        dueDate: '2026-12-20',
        startDate: '2025-01-01',
        maturityDate: '2028-01-01',
        status: 'ACTIVE',
        createdAt: '2025-01-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ];

    const transactions: Transaction[] = [
      makeTx({
        id: 'tx-inc',
        accountId: 'acc-checking',
        type: 'INCOME',
        category: 'Salary',
        amount: 4000.5,
        date: '2026-12-01',
      }),
      makeTx({
        id: 'tx-exp-1',
        accountId: 'acc-checking',
        type: 'EXPENSE',
        category: 'Rent',
        amount: 1200.25,
        date: '2026-12-02',
      }),
      makeTx({
        id: 'tx-exp-2',
        accountId: 'acc-card',
        type: 'EXPENSE',
        category: 'Groceries',
        amount: 300.1,
        date: '2026-12-08',
      }),
    ];

    const budgets: Budget[] = [
      {
        id: 'bgt-1',
        userId: 'usr-1',
        month: '2026-12',
        totalBudget: 2000,
        categoryBudgets: [{ category: 'Rent', allocatedAmount: 1200 }],
        rolloverEnabled: false,
        alertThresholds: { normal: 70, high: 90, exceeded: 100 },
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ];

    const bills: Bill[] = [
      {
        id: 'bill-1',
        userId: 'usr-1',
        name: 'Fiber Internet',
        merchant: 'Sonic',
        amount: 79.99,
        category: 'Utilities',
        dueDate: '2026-12-22',
        frequency: 'MONTHLY',
        status: 'DUE_SOON',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ];

    const result = computeDashboardOverview({
      userId: 'usr-1',
      preferredCurrency: 'USD',
      accounts,
      transactions,
      budgets,
      goals: [],
      bills,
      subscriptions: [],
      loans,
      recurring: [],
      filters: { period: 'LATEST' },
      now: NOW,
    });

    expect(result.totalAssets).toBe(5000.45);
    expect(result.totalAccountLiabilities).toBe(420.15);
    expect(result.totalLoanLiabilities).toBe(1500.3);
    expect(result.totalLiabilities).toBe(1920.45);
    expect(result.netLiquidBalance).toBe(4580.3);
    expect(result.totalNetWorth).toBe(3080); // 5000.45 - 420.15 - 1500.30
    expect(result.availableBalance).toBe(9580.3); // 5000.45 + 4579.85
    expect(result.monthlyIncome).toBe(4000.5);
    expect(result.monthlyExpenses).toBe(1500.35);
    expect(result.netSavings).toBe(2500.15);
    expect(result.savingsRate).toBe(62.5);
    expect(result.hasBudget).toBe(true);
    expect(result.budgetSpent).toBe(1500.35);
    expect(result.budgetRemaining).toBe(499.65);
    expect(result.upcomingBillsTotal).toBe(79.99);
    expect(result.categoryDistribution[0].category).toBe('Rent');
    expect(result.categoryDistribution[0].amount).toBe(1200.25);
    expect(result.reconciliation.netWorthEqualsAssetsMinusLiabilities).toBe(true);
  });

  it('handles negative balances, overdrafts, overspent budgets, and deficit savings rates accurately', () => {
    const accounts: FinancialAccount[] = [
      makeAccount({
        id: 'acc-overdrawn',
        currentBalance: -350.5,
        availableBalance: -350.5,
        currency: 'GBP',
      }),
    ];
    const transactions: Transaction[] = [
      makeTx({
        id: 'tx-inc',
        accountId: 'acc-overdrawn',
        type: 'INCOME',
        category: 'Salary',
        amount: 1000,
        date: '2026-12-03',
      }),
      makeTx({
        id: 'tx-exp',
        accountId: 'acc-overdrawn',
        type: 'EXPENSE',
        category: 'Rent',
        amount: 1400,
        date: '2026-12-04',
      }),
    ];
    const budgets: Budget[] = [
      {
        id: 'bgt-over',
        userId: 'usr-1',
        month: '2026-12',
        totalBudget: 1000,
        categoryBudgets: [],
        rolloverEnabled: false,
        alertThresholds: { normal: 70, high: 90, exceeded: 100 },
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ];

    const result = computeDashboardOverview({
      userId: 'usr-1',
      preferredCurrency: 'GBP',
      accounts,
      transactions,
      budgets,
      goals: [],
      bills: [],
      subscriptions: [],
      loans: [],
      recurring: [],
      filters: { period: 'MTD' },
      now: NOW,
    });

    expect(result.totalAssets).toBe(0);
    expect(result.totalLiabilities).toBe(350.5);
    expect(result.totalNetWorth).toBe(-350.5);
    expect(result.availableBalance).toBe(-350.5);
    expect(result.netSavings).toBe(-400);
    expect(result.savingsRate).toBe(-40);
    expect(result.budgetOverspend).toBe(400);
    expect(result.budgetRemaining).toBe(-400);
    expect(result.insights.some((i) => i.id === 'negative-balance')).toBe(true);
    expect(result.insights.some((i) => i.id === 'budget-exceeded')).toBe(true);
    expect(result.insights.some((i) => i.id === 'period-deficit')).toBe(true);
  });

  it('tracks multi-currency portfolios transparently and scopes currency when filtered to a single account', () => {
    const accounts: FinancialAccount[] = [
      makeAccount({
        id: 'acc-inr',
        currency: 'INR',
        currentBalance: 50000,
        availableBalance: 50000,
      }),
      makeAccount({ id: 'acc-eur', currency: 'EUR', currentBalance: 1200, availableBalance: 1200 }),
    ];

    const allScope = computeDashboardOverview({
      userId: 'usr-1',
      preferredCurrency: 'INR',
      accounts,
      transactions: [],
      budgets: [],
      goals: [],
      bills: [],
      subscriptions: [],
      loans: [],
      recurring: [],
      filters: { period: 'ALL' },
      now: NOW,
    });

    expect(allScope.hasMultipleCurrencies).toBe(true);
    expect(allScope.accountsByCurrency).toHaveLength(2);
    expect(allScope.insights.some((i) => i.id === 'multi-currency')).toBe(true);

    const eurScope = computeDashboardOverview({
      userId: 'usr-1',
      preferredCurrency: 'INR',
      accounts,
      transactions: [],
      budgets: [],
      goals: [],
      bills: [],
      subscriptions: [],
      loans: [],
      recurring: [],
      filters: { period: 'ALL', accountId: 'acc-eur' },
      now: NOW,
    });

    expect(eurScope.currency).toBe('EUR');
    expect(eurScope.hasMultipleCurrencies).toBe(false);
    expect(eurScope.totalNetWorth).toBe(1200);
  });

  it('returns empty period cleanly for custom ranges with zero transactions and rejects invalid date bounds', () => {
    const invalid = validateDashboardFilters({
      period: 'CUSTOM',
      startDate: '2026-12-31',
      endDate: '2026-01-01',
    });
    expect(invalid.valid).toBe(false);

    const malformed = validateDashboardFilters({
      period: 'CUSTOM',
      startDate: 'not-a-date',
      endDate: '2026-12-01',
    });
    expect(malformed.valid).toBe(false);

    const emptyPeriod = computeDashboardOverview({
      userId: 'usr-1',
      preferredCurrency: 'USD',
      accounts: [makeAccount({ currentBalance: 1000, availableBalance: 1000 })],
      transactions: [makeTx({ date: '2026-12-10', amount: 250 })],
      budgets: [],
      goals: [],
      bills: [],
      subscriptions: [],
      loans: [],
      recurring: [],
      filters: { period: 'CUSTOM', startDate: '2024-01-01', endDate: '2024-01-31' },
      now: NOW,
    });

    expect(emptyPeriod.isEmptyPeriod).toBe(true);
    expect(emptyPeriod.monthlyIncome).toBe(0);
    expect(emptyPeriod.monthlyExpenses).toBe(0);
    expect(emptyPeriod.categoryDistribution).toEqual([]);
    expect(emptyPeriod.recentTransactions).toEqual([]);
    expect(emptyPeriod.totalNetWorth).toBe(1000);
  });
});
