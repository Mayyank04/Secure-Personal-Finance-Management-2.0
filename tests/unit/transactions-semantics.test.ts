import { describe, it, expect } from 'vitest';
import { computeTransactionBalanceDelta } from '../../server/core/money.js';
import { computeAccountReconciliation } from '../../server/services/accountService.js';
import { computeDashboardOverview } from '../../server/services/dashboardService.js';
import type { FinancialAccount, Transaction } from '../../server/types.js';

const NOW = new Date('2026-12-20T12:00:00.000Z');

function makeAccount(overrides: Partial<FinancialAccount>): FinancialAccount {
  return {
    id: 'acc-checking',
    userId: 'usr-tx-1',
    name: 'Checking',
    institution: 'Metro Bank',
    accountType: 'BANK',
    maskedIdentifier: '•••• 1001',
    currency: 'USD',
    openingBalance: 1000,
    currentBalance: 1000,
    availableBalance: 1000,
    status: 'ACTIVE',
    isDemo: false,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-20T00:00:00Z',
    ...overrides,
  };
}

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: 'tx-1',
    userId: 'usr-tx-1',
    accountId: 'acc-checking',
    date: '2026-12-12',
    description: 'Entry',
    amount: 100,
    type: 'EXPENSE',
    category: 'Shopping',
    paymentMethod: 'Debit Card',
    merchant: 'Store',
    aiConfidence: 95,
    blockchainHash: 'hash',
    blockNumber: 1,
    blockchainVerified: true,
    createdAt: '2026-12-12T10:00:00Z',
    updatedAt: '2026-12-12T10:00:00Z',
    ...overrides,
  };
}

describe('Phase 10 — Transaction Types, Transfer Accounting & Reconciliation Semantics', () => {
  it('computes exact signed balance deltas for INCOME, EXPENSE, REFUND, TRANSFER, and ADJUSTMENT', () => {
    expect(computeTransactionBalanceDelta('INCOME', 250.5)).toBe(250.5);
    expect(computeTransactionBalanceDelta('EXPENSE', 75.25)).toBe(-75.25);
    expect(computeTransactionBalanceDelta('REFUND', 40.1)).toBe(40.1);
    expect(computeTransactionBalanceDelta('TRANSFER', 300, { transferDirection: 'OUT' })).toBe(
      -300
    );
    expect(computeTransactionBalanceDelta('TRANSFER', 300, { transferDirection: 'IN' })).toBe(300);
    expect(
      computeTransactionBalanceDelta('ADJUSTMENT', 12.34, { adjustmentDirection: 'CREDIT' })
    ).toBe(12.34);
    expect(
      computeTransactionBalanceDelta('ADJUSTMENT', 12.34, { adjustmentDirection: 'DEBIT' })
    ).toBe(-12.34);
  });

  it('excludes TRANSFER and ADJUSTMENT from dashboard income/expenses and nets REFUND against expenses', () => {
    const checking = makeAccount({
      id: 'acc-checking',
      name: 'Checking',
      openingBalance: 1000,
      currentBalance: 1580,
      availableBalance: 1580,
    });
    const savings = makeAccount({
      id: 'acc-savings',
      name: 'Savings',
      accountType: 'SAVINGS',
      openingBalance: 500,
      currentBalance: 1000,
      availableBalance: 1000,
    });

    const txs: Transaction[] = [
      // +1200 salary income
      makeTx({
        id: 'tx-inc',
        accountId: 'acc-checking',
        type: 'INCOME',
        amount: 1200,
        category: 'Salary',
      }),
      // -200 expense (earlier timestamp)
      makeTx({
        id: 'tx-exp',
        accountId: 'acc-checking',
        type: 'EXPENSE',
        amount: 200,
        category: 'Shopping',
        date: '2026-12-10',
        createdAt: '2026-12-10T10:00:00Z',
      }),
      // +50 refund (NEWER date & timestamp than expense -> proves commutative order-independent netting!)
      makeTx({
        id: 'tx-ref',
        accountId: 'acc-checking',
        type: 'REFUND',
        amount: 50,
        category: 'Shopping',
        date: '2026-12-12',
        createdAt: '2026-12-12T15:00:00Z',
      }),
      // 500 atomic transfer from checking -> savings (must NOT count as income or expense!)
      makeTx({
        id: 'tx-trf-out',
        accountId: 'acc-checking',
        type: 'TRANSFER',
        transferGroupId: 'trf-1',
        transferDirection: 'OUT',
        counterpartyAccountId: 'acc-savings',
        amount: 500,
        category: 'Other',
      }),
      makeTx({
        id: 'tx-trf-in',
        accountId: 'acc-savings',
        type: 'TRANSFER',
        transferGroupId: 'trf-1',
        transferDirection: 'IN',
        counterpartyAccountId: 'acc-checking',
        amount: 500,
        category: 'Other',
      }),
      // +30 balance adjustment -> excluded from income/expense KPIs
      makeTx({
        id: 'tx-adj',
        accountId: 'acc-checking',
        type: 'ADJUSTMENT',
        adjustmentDirection: 'CREDIT',
        amount: 30,
        category: 'Other',
      }),
    ];

    const overview = computeDashboardOverview({
      userId: 'usr-tx-1',
      preferredCurrency: 'USD',
      accounts: [checking, savings],
      transactions: txs,
      budgets: [],
      goals: [],
      bills: [],
      subscriptions: [],
      loans: [],
      recurring: [],
      filters: { period: 'ALL' },
      now: NOW,
    });

    expect(overview.monthlyIncome).toBe(1200);
    expect(overview.monthlyExpenses).toBe(150);
    expect(overview.netSavings).toBe(1050);
    // Total net worth = 1580 + 1000 = 2580 (transfer moved 500 internally, net worth invariant)
    expect(overview.totalNetWorth).toBe(2580);
    // Category distribution reflects net Shopping = 200 - 50 = 150, zero transfer/adjustment noise
    expect(overview.categoryDistribution).toEqual([
      expect.objectContaining({ category: 'Shopping', amount: 150, percentage: 100 }),
    ]);

    // Both accounts reconcile to exact cent via computeAccountReconciliation
    const checkingReport = computeAccountReconciliation(checking, txs);
    const savingsReport = computeAccountReconciliation(savings, txs);
    expect(checkingReport.isReconciled).toBe(true);
    expect(checkingReport.expectedBalance).toBe(1580);
    expect(savingsReport.isReconciled).toBe(true);
    expect(savingsReport.expectedBalance).toBe(1000);
  });
});
