import { describe, it, expect } from 'vitest';
import {
  buildAnnualReport,
  buildBudgetPerformanceReport,
  buildMonthlyReport,
  buildNetWorthReport,
  buildSpendingSummaryReport,
  serializeReportToSafeCsv,
} from '../../server/services/reportsService.js';
import {
  getDefaultNotificationPreferences,
  getNotificationDeliveryCapabilities,
  isNotificationAllowedByPreferences,
} from '../../server/services/notificationService.js';
import type { Budget, FinancialAccount, Loan, Transaction } from '../../server/types.js';

const TEST_USER = {
  id: 'u-p20-unit',
  name: 'Rohan Mehta',
  email: 'rohan@cipherledger.test',
};

function makeAccount(overrides: Partial<FinancialAccount> = {}): FinancialAccount {
  return {
    id: overrides.id || 'acc-usd',
    userId: TEST_USER.id,
    name: overrides.name || 'Primary Checking',
    institution: overrides.institution || 'Meridian Bank',
    accountType: overrides.accountType || 'BANK',
    currency: overrides.currency || 'USD',
    openingBalance: overrides.openingBalance ?? 0,
    currentBalance: overrides.currentBalance ?? 5000,
    availableBalance: overrides.availableBalance ?? 5000,
    status: overrides.status || 'ACTIVE',
    maskedIdentifier: '****4421',
    isDemo: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: overrides.id || 'tx-1',
    userId: overrides.userId || TEST_USER.id,
    accountId: overrides.accountId || 'acc-usd',
    date: overrides.date || '2026-08-10',
    description: overrides.description || 'Grocery Run',
    merchant: overrides.merchant || 'Fresh Market',
    category: overrides.category || 'Groceries',
    type: overrides.type || 'EXPENSE',
    amount: overrides.amount ?? 100,
    paymentMethod: overrides.paymentMethod || 'Debit Card',
    notes: '',
    aiConfidence: 0.9,
    blockchainHash: 'a'.repeat(64),
    blockNumber: 1,
    blockchainVerified: true,
    createdAt: '2026-08-10T10:00:00.000Z',
    updatedAt: '2026-08-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 20 — Authoritative Financial Reports, Safe CSV & Notification Logic', () => {
  it('handles completely empty datasets gracefully across all 5 report types', () => {
    const monthly = buildMonthlyReport({
      user: TEST_USER,
      currency: 'USD',
      month: '2026-08',
      accounts: [],
      transactions: [],
      anomalyFeedback: [],
      blockHeight: 1,
    });
    expect(monthly.summary.isEmpty).toBe(true);
    expect(monthly.summary.totalIncome).toBe(0);
    expect(monthly.summary.totalExpense).toBe(0);
    expect(monthly.summary.savingsRate).toBeNull();
    expect(monthly.cryptographicSeal.ledgerType).toBe('LOCAL_APPEND_ONLY_HASH_CHAIN');
    expect(monthly.cryptographicSeal.sha256Attestation).toMatch(/^[a-f0-9]{64}$/);

    const annual = buildAnnualReport({
      user: TEST_USER,
      currency: 'USD',
      year: '2026',
      accounts: [],
      transactions: [],
      blockHeight: 1,
    });
    expect(annual.summary.isEmpty).toBe(true);
    expect(annual.summary.activeMonths).toBe(0);
    expect(annual.summary.savingsRate).toBeNull();
    expect(annual.monthlySeries).toHaveLength(12);

    const spending = buildSpendingSummaryReport({
      user: TEST_USER,
      currency: 'USD',
      startDate: '2026-08-01',
      endDate: '2026-08-31',
      accounts: [],
      transactions: [],
      blockHeight: 1,
    });
    expect(spending.summary.isEmpty).toBe(true);
    expect(spending.summary.netSpending).toBe(0);

    const netWorth = buildNetWorthReport({
      user: TEST_USER,
      currency: 'USD',
      accounts: [],
      loans: [],
      blockHeight: 1,
    });
    expect(netWorth.summary.isEmpty).toBe(true);
    expect(netWorth.summary.netWorth).toBe(0);

    const budget = buildBudgetPerformanceReport({
      user: TEST_USER,
      currency: 'USD',
      month: '2026-08',
      budgets: [],
      accounts: [],
      transactions: [],
      blockHeight: 1,
    });
    expect(budget.hasBudget).toBe(false);
    expect(budget.summary.status).toBe('NO_BUDGET');
  });

  it('reconciles large 500-transaction datasets with exact minor-unit arithmetic and zero IEEE-754 drift', () => {
    const accounts = [makeAccount({ id: 'acc-usd', currency: 'USD', currentBalance: 25000 })];
    const txs: Transaction[] = [
      makeTx({
        id: 'tx-inc',
        type: 'INCOME',
        category: 'Salary',
        amount: 10000.0,
        date: '2026-08-01',
      }),
    ];

    // 500 transactions of $10.10 = exactly $5,050.00 (famous float trap when summed naively)
    for (let i = 0; i < 500; i++) {
      const day = String((i % 28) + 1).padStart(2, '0');
      txs.push(
        makeTx({
          id: `tx-bulk-${i}`,
          type: 'EXPENSE',
          category: i % 2 === 0 ? 'Groceries' : 'Food',
          amount: 10.1,
          date: `2026-08-${day}`,
          merchant: `Merchant ${i % 10}`,
        })
      );
    }

    // Add a $50.00 refund and an internal transfer (transfer must be excluded from income/expense)
    txs.push(
      makeTx({
        id: 'tx-ref',
        type: 'REFUND',
        category: 'Groceries',
        amount: 50.0,
        date: '2026-08-20',
      }),
      makeTx({
        id: 'tx-xfer',
        type: 'TRANSFER',
        category: 'Other',
        amount: 1500.0,
        date: '2026-08-21',
      })
    );

    const monthly = buildMonthlyReport({
      user: TEST_USER,
      currency: 'USD',
      month: '2026-08',
      accounts,
      transactions: txs,
      anomalyFeedback: [],
      blockHeight: 42,
    });

    expect(monthly.summary.totalIncome).toBe(10000);
    expect(monthly.summary.totalRefunds).toBe(50);
    expect(monthly.summary.totalExpense).toBe(5000); // 5050 - 50 refund
    expect(monthly.summary.netSavings).toBe(5000);
    expect(monthly.summary.savingsRate).toBe(50);
    expect(monthly.summary.transactionCount).toBe(502); // excludes TRANSFER
  });

  it('discloses multi-currency records separately without fabricating exchange conversions', () => {
    const accounts = [
      makeAccount({ id: 'acc-usd', name: 'USD Checking', currency: 'USD', currentBalance: 8000 }),
      makeAccount({ id: 'acc-eur', name: 'EUR Travel', currency: 'EUR', currentBalance: 2400 }),
      makeAccount({
        id: 'acc-cc',
        name: 'Visa Card',
        accountType: 'CREDIT_CARD',
        currency: 'USD',
        currentBalance: -1200,
      }),
    ];
    const loans: Loan[] = [
      {
        id: 'loan-1',
        userId: TEST_USER.id,
        loanName: 'Auto Loan',
        lender: 'Horizon Credit',
        loanType: 'VEHICLE_LOAN',
        principal: 10000,
        outstandingBalance: 3800,
        interestRate: 6.5,
        tenureMonths: 36,
        emi: 306.49,
        startDate: '2025-01-01',
        dueDate: '2026-09-01',
        maturityDate: '2028-01-01',
        status: 'ACTIVE',
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2025-01-01T00:00:00.000Z',
      },
    ];
    const txs = [
      makeTx({ id: 't1', accountId: 'acc-usd', type: 'INCOME', amount: 4000, date: '2026-08-02' }),
      makeTx({ id: 't2', accountId: 'acc-usd', type: 'EXPENSE', amount: 1200, date: '2026-08-05' }),
      makeTx({ id: 't3', accountId: 'acc-eur', type: 'EXPENSE', amount: 350, date: '2026-08-07' }),
    ];

    const monthly = buildMonthlyReport({
      user: TEST_USER,
      currency: 'USD',
      month: '2026-08',
      accounts,
      transactions: txs,
      anomalyFeedback: [],
      blockHeight: 10,
    });

    expect(monthly.hasMultipleCurrencies).toBe(true);
    expect(monthly.currencyBreakdown).toHaveLength(2);
    // Primary USD summary must NOT add 350 EUR directly into USD expense!
    expect(monthly.summary.totalIncome).toBe(4000);
    expect(monthly.summary.totalExpense).toBe(1200);
    expect(monthly.summary.netSavings).toBe(2800);

    // Filtering by EUR account switches effective currency to EUR
    const eurMonthly = buildMonthlyReport({
      user: TEST_USER,
      currency: 'USD',
      month: '2026-08',
      accountId: 'acc-eur',
      accounts,
      transactions: txs,
      anomalyFeedback: [],
      blockHeight: 10,
    });
    expect(eurMonthly.currency).toBe('EUR');
    expect(eurMonthly.summary.totalExpense).toBe(350);

    // Net worth reconciles USD assets - (USD account liabilities + active loan liabilities)
    const nw = buildNetWorthReport({
      user: TEST_USER,
      currency: 'USD',
      accounts,
      loans,
      blockHeight: 10,
    });
    expect(nw.hasMultipleCurrencies).toBe(true);
    expect(nw.summary.totalAssets).toBe(8000);
    expect(nw.summary.totalAccountLiabilities).toBe(1200);
    expect(nw.summary.totalLoanLiabilities).toBe(3800);
    expect(nw.summary.totalLiabilities).toBe(5000);
    expect(nw.summary.netWorth).toBe(3000);
  });

  it('reconciles budget rollover reports and neutralizes CSV spreadsheet formula injection payloads', () => {
    const accounts = [makeAccount({ id: 'acc-usd', currency: 'USD', currentBalance: 5000 })];
    const budgets: Budget[] = [
      {
        id: 'bud-jul',
        userId: TEST_USER.id,
        month: '2026-07',
        totalBudget: 1000,
        categoryBudgets: [{ category: 'Groceries', allocatedAmount: 500 }],
        rolloverEnabled: true,
        alertThresholds: { normal: 75, high: 90, exceeded: 100 },
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-01T00:00:00.000Z',
      },
      {
        id: 'bud-aug',
        userId: TEST_USER.id,
        month: '2026-08',
        totalBudget: 1000,
        categoryBudgets: [{ category: 'Groceries', allocatedAmount: 500 }],
        rolloverEnabled: true,
        alertThresholds: { normal: 75, high: 90, exceeded: 100 },
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-01T00:00:00.000Z',
      },
    ];
    const txs = [
      makeTx({ id: 'jul-1', date: '2026-07-10', category: 'Groceries', amount: 800 }),
      makeTx({
        id: 'aug-1',
        date: '2026-08-12',
        category: 'Groceries',
        description: '=HYPERLINK("http://evil.test","Click")',
        merchant: '@SUM(1+1)',
        amount: 600,
      }),
    ];

    const budgetReport = buildBudgetPerformanceReport({
      user: TEST_USER,
      currency: 'USD',
      month: '2026-08',
      budgets,
      accounts,
      transactions: txs,
      blockHeight: 15,
    });
    expect(budgetReport.hasBudget).toBe(true);
    expect(budgetReport.summary.rolloverCarryIn).toBe(200);
    expect(budgetReport.summary.effectiveBudget).toBe(1200);
    expect(budgetReport.summary.spentAmount).toBe(600);
    expect(budgetReport.summary.remainingAmount).toBe(600);

    const spendingReport = buildSpendingSummaryReport({
      user: TEST_USER,
      currency: 'USD',
      startDate: '2026-08-01',
      endDate: '2026-08-31',
      accounts,
      transactions: txs,
      blockHeight: 15,
    });
    const { csv, fileName } = serializeReportToSafeCsv(spendingReport);
    expect(fileName).toBe('cipherledger-spending-2026-08-01-to-2026-08-31.csv');
    // Formula payloads must be neutralized with leading single quote
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.test"",""Click"")"`);
    expect(csv).toContain("'@SUM(1+1)");
  });

  it('enforces notification preferences while keeping security alerts active and honestly reporting unconfigured email/push', () => {
    const prefs = getDefaultNotificationPreferences(TEST_USER.id);
    expect(prefs.emailEnabled).toBe(false);
    expect(prefs.pushEnabled).toBe(false);

    const mutedPrefs = { ...prefs, budgetAlerts: false, inAppEnabled: false };
    expect(isNotificationAllowedByPreferences('BUDGET_EXCEEDED', mutedPrefs)).toBe(false);
    expect(isNotificationAllowedByPreferences('BILL_REMINDER', mutedPrefs)).toBe(false);
    // Critical security alerts ALWAYS bypass user mutes
    expect(isNotificationAllowedByPreferences('SECURITY_ALERT', mutedPrefs)).toBe(true);

    const caps = getNotificationDeliveryCapabilities();
    expect(caps.inApp.available).toBe(true);
    expect(caps.push.available).toBe(false);
    expect(caps.email.available).toBe(false);
  });
});
