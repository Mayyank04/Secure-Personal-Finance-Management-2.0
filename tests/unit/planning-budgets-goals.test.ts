import { describe, it, expect } from 'vitest';
import { computeBudgetsWithRollover } from '../../server/services/budgetService.js';
import { computeGoalsPortfolio } from '../../server/services/goalService.js';
import type { Budget, FinancialAccount, SavingsGoal, Transaction } from '../../server/types.js';

function makeAccount(overrides: Partial<FinancialAccount>): FinancialAccount {
  return {
    id: 'acc-usd',
    userId: 'usr-plan',
    name: 'USD Checking',
    institution: 'Metro Bank',
    accountType: 'BANK',
    maskedIdentifier: '•••• 1010',
    currency: 'USD',
    openingBalance: 5000,
    currentBalance: 5000,
    availableBalance: 5000,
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
    userId: 'usr-plan',
    accountId: 'acc-usd',
    date: '2026-11-15',
    description: 'Entry',
    amount: 100,
    type: 'EXPENSE',
    category: 'Groceries',
    paymentMethod: 'Debit Card',
    merchant: 'Market',
    aiConfidence: 95,
    blockchainHash: 'hash',
    blockNumber: 1,
    blockchainVerified: true,
    createdAt: '2026-11-15T10:00:00Z',
    updatedAt: '2026-11-15T10:00:00Z',
    ...overrides,
  };
}

function makeBudget(overrides: Partial<Budget>): Budget {
  return {
    id: 'bgt-1',
    userId: 'usr-plan',
    month: '2026-11',
    totalBudget: 1000,
    categoryBudgets: [{ category: 'Groceries', allocatedAmount: 400 }],
    rolloverEnabled: true,
    alertThresholds: { normal: 80, high: 90, exceeded: 100 },
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

describe('Phase 11 — Budgets & Savings Goals Authoritative Calculations', () => {
  it('enforces period boundaries, commutative refund netting, transfer/adjustment exclusion, and multi-currency disclosure', () => {
    const usdAcc = makeAccount({ id: 'acc-usd', currency: 'USD' });
    const eurAcc = makeAccount({ id: 'acc-eur', name: 'EUR Travel', currency: 'EUR' });

    const budgets = [makeBudget({ id: 'bgt-nov', month: '2026-11', totalBudget: 500 })];
    const transactions: Transaction[] = [
      // Outside November (Oct 31 & Dec 01) — must be excluded
      makeTx({ id: 'tx-oct', date: '2026-10-31', amount: 200, category: 'Groceries' }),
      makeTx({ id: 'tx-dec', date: '2026-12-01', amount: 200, category: 'Groceries' }),
      // Inside November: newer REFUND + older EXPENSE -> net $360 (order-independent!)
      makeTx({
        id: 'tx-ref',
        date: '2026-11-20',
        type: 'REFUND',
        amount: 40,
        category: 'Groceries',
      }),
      makeTx({
        id: 'tx-exp',
        date: '2026-11-10',
        type: 'EXPENSE',
        amount: 400,
        category: 'Groceries',
      }),
      // TRANSFER, INCOME, and ADJUSTMENT in November — must be strictly excluded
      makeTx({
        id: 'tx-trf',
        date: '2026-11-12',
        type: 'TRANSFER',
        transferDirection: 'OUT',
        amount: 900,
        category: 'Other',
      }),
      makeTx({
        id: 'tx-adj',
        date: '2026-11-13',
        type: 'ADJUSTMENT',
        adjustmentDirection: 'DEBIT',
        amount: 300,
        category: 'Investment',
      }),
      makeTx({
        id: 'tx-inc',
        date: '2026-11-14',
        type: 'INCOME',
        amount: 3000,
        category: 'Salary',
      }),
      // Foreign-currency (EUR) expense in November — excluded from USD budget sum & disclosed explicitly
      makeTx({
        id: 'tx-eur',
        accountId: 'acc-eur',
        date: '2026-11-18',
        type: 'EXPENSE',
        amount: 120,
        category: 'Travel',
      }),
    ];

    const [nov] = computeBudgetsWithRollover({
      budgets,
      transactions,
      accounts: [usdAcc, eurAcc],
      preferredCurrency: 'USD',
      now: new Date('2026-11-25T12:00:00Z'),
    });

    expect(nov.rolloverCarryIn).toBe(0); // No prior month budget => zero fabricated rollover!
    expect(nov.spentAmount).toBe(360);
    expect(nov.remainingAmount).toBe(140);
    expect(nov.progressPercent).toBe(72);
    expect(nov.status).toBe('ON_TRACK');
    expect(nov.categoryBudgets[0].spent).toBe(360);
    expect(nov.categoryBudgets[0].status).toBe('CRITICAL'); // 360/400 = 90%
    expect(nov.excludedForeignCurrency).toEqual({
      count: 1,
      currencies: ['EUR'],
      totalByCurrency: { EUR: 120 },
    });
  });

  it('computes authentic consecutive-month rollover carry-in and handles zero budgets & overspending alerts cleanly', () => {
    const usdAcc = makeAccount({ id: 'acc-usd', currency: 'USD' });
    const budgets = [
      makeBudget({
        id: 'bgt-oct',
        month: '2026-10',
        totalBudget: 1000,
        categoryBudgets: [],
        rolloverEnabled: false,
      }),
      makeBudget({
        id: 'bgt-nov',
        month: '2026-11',
        totalBudget: 1000,
        categoryBudgets: [],
        rolloverEnabled: true,
      }),
      makeBudget({
        id: 'bgt-zero-clean',
        month: '2026-08',
        totalBudget: 0,
        categoryBudgets: [],
        rolloverEnabled: false,
      }),
      makeBudget({
        id: 'bgt-zero-spent',
        month: '2026-09',
        totalBudget: 0,
        categoryBudgets: [],
        rolloverEnabled: false,
      }),
    ];

    const transactions: Transaction[] = [
      // Sep: $25 spent on zero budget -> EXCEEDED without NaN/Infinity
      makeTx({ id: 'tx-sep', date: '2026-09-05', amount: 25 }),
      // Oct: $750 spent of $1000 -> $250 unspent rolls over into Nov ($1250 effective cap)
      makeTx({ id: 'tx-oct', date: '2026-10-12', amount: 750 }),
      // Nov: $1300 spent against $1250 effective cap -> EXCEEDED by $50
      makeTx({ id: 'tx-nov', date: '2026-11-12', amount: 1300 }),
    ];

    const result = computeBudgetsWithRollover({
      budgets,
      transactions,
      accounts: [usdAcc],
      preferredCurrency: 'USD',
      now: new Date('2026-11-20T12:00:00Z'),
    });

    const nov = result.find((b) => b.month === '2026-11')!;
    const sep = result.find((b) => b.month === '2026-09')!;
    const aug = result.find((b) => b.month === '2026-08')!;

    expect(nov.rolloverCarryIn).toBe(250);
    expect(nov.effectiveBudget).toBe(1250);
    expect(nov.overspendAmount).toBe(50);
    expect(nov.status).toBe('EXCEEDED');
    expect(nov.alerts.some((a) => a.scope === 'OVERALL' && a.severity === 'EXCEEDED')).toBe(true);

    expect(sep.status).toBe('EXCEEDED');
    expect(sep.progressPercent).toBe(100);
    expect(sep.overspendAmount).toBe(25);

    expect(aug.status).toBe('ZERO_BUDGET');
    expect(aug.progressPercent).toBe(0);
    expect(aug.alerts).toHaveLength(0);
  });

  it('calculates completed goals, required pace, and flags overallocated earmarked accounts without double-counting', () => {
    const savingsAcc = makeAccount({
      id: 'acc-sav',
      name: 'High-Yield Savings',
      accountType: 'SAVINGS',
      currentBalance: 3000,
    });

    const goals: SavingsGoal[] = [
      {
        id: 'goal-done',
        userId: 'usr-plan',
        title: 'Laptop Fund',
        targetAmount: 2000,
        currentAmount: 2000,
        targetDate: '2026-12-31',
        monthlyContribution: 400,
        priority: 'MEDIUM',
        linkedAccountId: 'acc-sav',
        estimatedCompletionDate: '2026-12-31',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z',
      },
      {
        id: 'goal-active',
        userId: 'usr-plan',
        title: 'Emergency Reserve',
        targetAmount: 6000,
        currentAmount: 2000,
        targetDate: '2027-05-01',
        monthlyContribution: 200, // Behind pace: needs ~$800/mo over 5 months
        priority: 'HIGH',
        linkedAccountId: 'acc-sav',
        estimatedCompletionDate: '2028-07-01',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z',
      },
    ];

    const portfolio = computeGoalsPortfolio(goals, [savingsAcc], new Date('2026-12-01T00:00:00Z'));

    expect(portfolio.summary.doubleCountingProtected).toBe(true);
    expect(portfolio.summary.completedCount).toBe(1);
    expect(portfolio.summary.activeCount).toBe(1);
    expect(portfolio.summary.totalSaved).toBe(4000);
    expect(portfolio.summary.totalTarget).toBe(8000);
    expect(portfolio.summary.overallProgressPercent).toBe(50);

    // 2000 + 2000 = 4000 earmarked > 3000 currentBalance on acc-sav -> flagged cleanly!
    expect(portfolio.summary.overallocatedAccounts).toEqual([
      {
        accountId: 'acc-sav',
        accountName: 'High-Yield Savings',
        accountBalance: 3000,
        earmarkedTotal: 4000,
      },
    ]);

    const doneGoal = portfolio.goals.find((g) => g.id === 'goal-done')!;
    const activeGoal = portfolio.goals.find((g) => g.id === 'goal-active')!;
    expect(doneGoal.isCompleted).toBe(true);
    expect(doneGoal.status).toBe('COMPLETED');
    expect(activeGoal.status).toBe('BEHIND');
    expect(activeGoal.requiredMonthlyPace).toBeGreaterThan(750);
  });
});
