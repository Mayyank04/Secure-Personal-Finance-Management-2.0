import { describe, it, expect } from 'vitest';
import {
  buildAuthoritativeAnalyticsSummary,
  buildAuthoritativeCashFlowProjection,
  buildDailyExpenseSeries,
  buildValidatedSpendingForecast,
  computeHonestAnalyticsEvaluation,
  detectExplainableAnomalies,
} from '../../server/services/financialIntelligenceService.js';
import { addCalendarDays } from '../../server/services/recurringService.js';
import type {
  AnomalyFeedbackRecord,
  Bill,
  Budget,
  FinancialAccount,
  Transaction,
  TransactionCategory,
} from '../../server/types.js';

function makeTx(
  overrides: Partial<Transaction> & { id: string; date: string; amount: number }
): Transaction {
  return {
    userId: 'user-1',
    description: overrides.description || 'Sample Expense',
    cleanDescription: overrides.description || 'Sample Expense',
    type: overrides.type || 'EXPENSE',
    category: (overrides.category || 'Food') as TransactionCategory,
    paymentMethod: 'Debit Card',
    merchant: overrides.merchant || 'Local Merchant',
    aiConfidence: 90,
    aiPredictedCategory: (overrides.category || 'Food') as TransactionCategory,
    userCorrected: false,
    blockchainHash: 'hash-' + overrides.id,
    blockNumber: 1,
    blockchainVerified: true,
    createdAt: `${overrides.date}T10:00:00.000Z`,
    updatedAt: `${overrides.date}T10:00:00.000Z`,
    ...overrides,
  };
}

function makeAccount(balance: number): FinancialAccount {
  return {
    id: 'acc-1',
    userId: 'user-1',
    name: 'Primary Checking',
    institution: 'Meridian Bank',
    accountType: 'BANK',
    currency: 'USD',
    openingBalance: balance,
    currentBalance: balance,
    availableBalance: balance,
    maskedIdentifier: '****4412',
    isDemo: false,
    status: 'ACTIVE',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('Phase 18 — Financial Intelligence Unit Verification', () => {
  it('refuses to fabricate predictions or error metrics on sparse transaction history', () => {
    const sparse: Transaction[] = [
      makeTx({ id: 't1', date: '2026-07-01', amount: 45 }),
      makeTx({ id: 't2', date: '2026-07-04', amount: 60 }),
      makeTx({ id: 't3', date: '2026-07-08', amount: 30 }),
    ];

    const res = buildValidatedSpendingForecast({
      userId: 'user-1',
      currency: 'USD',
      transactions: sparse,
      horizon: '30D',
    });

    expect(res.insufficientData).toBe(true);
    expect(res.insufficientDataReason).toBeTruthy();
    expect(res.backtest.status).toBe('INSUFFICIENT_DATA');
    expect(res.backtest.mae).toBeNull();
    expect(res.backtest.rmse).toBeNull();
    expect(res.backtest.smape).toBeNull();
    expect(res.modelMetrics.meanAbsoluteError).toBeNull();
    expect(res.dailyPoints).toHaveLength(0);
  });

  it('fills missing zero-spend days explicitly and excludes reversed/transfer entries while netting refunds', () => {
    const txs: Transaction[] = [
      makeTx({ id: 't1', date: '2026-07-01', amount: 100 }),
      makeTx({ id: 't2', date: '2026-07-01', amount: 40, type: 'REFUND' }),
      makeTx({ id: 't3', date: '2026-07-02', amount: 500, isReversed: true }),
      makeTx({ id: 't4', date: '2026-07-03', amount: 300, type: 'TRANSFER' }),
      makeTx({ id: 't5', date: '2026-07-05', amount: 80 }),
    ];

    const { series, activeSpendDays, missingZeroDays } = buildDailyExpenseSeries(txs, 'user-1');

    expect(series.map((s) => [s.date, s.amount, s.isMissingZeroDay])).toEqual([
      ['2026-07-01', 60, false],
      ['2026-07-02', 0, true],
      ['2026-07-03', 0, true],
      ['2026-07-04', 0, true],
      ['2026-07-05', 80, false],
    ]);
    expect(activeSpendDays).toBe(2);
    expect(missingZeroDays).toBe(3);
  });

  it('validates seasonal weekly spending on strict chronological 70/30 holdout without target leakage and winsorizes extreme spikes', () => {
    const start = '2026-05-01';
    const txs: Transaction[] = [];
    // 42 days (6 full weeks): weekdays $25, weekends $130, plus one extreme $2400 outlier on day 12
    for (let i = 0; i < 42; i++) {
      const date = addCalendarDays(start, i);
      const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
      const baseAmount = dow === 0 || dow === 6 ? 130 : 25;
      const amount = i === 12 ? 2400 : baseAmount;
      txs.push(makeTx({ id: `s-${i}`, date, amount, category: 'Groceries' }));
    }

    const budgets: Budget[] = [
      {
        id: 'b-1',
        userId: 'user-1',
        month: '2026-06',
        totalBudget: 1200,
        categoryBudgets: [],
        rolloverEnabled: false,
        alertThresholds: { normal: 75, high: 90, exceeded: 100 },
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: '2026-06-01T00:00:00.000Z',
      },
    ];

    const res = buildValidatedSpendingForecast({
      userId: 'user-1',
      currency: 'USD',
      transactions: txs,
      budgets,
      currentLiquidBalance: 5000,
      horizon: '30D',
    });

    expect(res.insufficientData).toBe(false);
    expect(res.backtest.status).toBe('MEASURED');
    expect(res.backtest.trainEndDate).toBeTruthy();
    expect(res.backtest.testStartDate).toBeTruthy();
    // Strict chronological separation (zero leakage)
    expect(res.backtest.trainEndDate! < res.backtest.testStartDate!).toBe(true);
    expect(res.backtest.mae).not.toBeNull();
    expect(res.backtest.naiveBaselineMae).not.toBeNull();
    expect(res.backtest.seasonalModelMae).not.toBeNull();
    // Weekly seasonal model outperforms flat naive moving average on strong weekend pattern
    expect(res.backtest.seasonalModelMae!).toBeLessThan(res.backtest.naiveBaselineMae!);
    expect(res.backtest.selectedModel).toBe('EWMA_DOW_SEASONAL');
    // Winsorization keeps 30-day forecast near ~1,650 rather than blowing up to >3,500
    expect(res.expectedSpending).toBeGreaterThan(1000);
    expect(res.expectedSpending).toBeLessThan(2600);
    expect(res.budgetRisk.configuredMonthlyBudget).toBe(1200);
    expect(res.budgetRisk.isAtRisk).toBe(true);
    expect(res.dailyPoints).toHaveLength(30);
    for (const pt of res.dailyPoints) {
      expect(pt.lowerBound).toBeLessThanOrEqual(pt.expectedSpending);
      expect(pt.upperBound).toBeGreaterThanOrEqual(pt.expectedSpending);
    }
  });

  it('detects extreme outliers via LOO Median+MAD without self-masking, handles uniform clusters, and suppresses matched refunds', () => {
    const txs: Transaction[] = [
      // Uniform cluster in Coffee/Food ($12 x 5 -> MAD = 0!) + one $180 spike
      makeTx({ id: 'f1', date: '2026-07-01', amount: 12, category: 'Food', merchant: 'Cafe' }),
      makeTx({ id: 'f2', date: '2026-07-02', amount: 12, category: 'Food', merchant: 'Cafe' }),
      makeTx({ id: 'f3', date: '2026-07-03', amount: 12, category: 'Food', merchant: 'Cafe' }),
      makeTx({ id: 'f4', date: '2026-07-04', amount: 12, category: 'Food', merchant: 'Cafe' }),
      makeTx({ id: 'f5', date: '2026-07-05', amount: 12, category: 'Food', merchant: 'Cafe' }),
      makeTx({
        id: 'f-spike',
        date: '2026-07-06',
        amount: 180,
        category: 'Food',
        merchant: 'Grand Banquet',
        description: 'Unexpected Banquet Charge',
      }),
      // Large shopping charge matched by a full refund 3 days later -> should be suppressed!
      makeTx({
        id: 's-refunded',
        date: '2026-07-07',
        amount: 950,
        category: 'Food',
        merchant: 'Catering Co',
        description: 'Duplicate Catering Hold',
      }),
      makeTx({
        id: 's-refund-credit',
        date: '2026-07-10',
        amount: 950,
        type: 'REFUND',
        category: 'Food',
        merchant: 'Catering Co',
        description: 'Refund Duplicate Catering Hold',
      }),
    ];

    const result = detectExplainableAnomalies({
      userId: 'user-1',
      currency: 'USD',
      transactions: txs,
      feedback: [],
    });

    expect(result.refundAdjustedCount).toBe(1);
    expect(result.anomalies.map((a) => a.transactionId)).toEqual(['f-spike']);
    const flagged = result.anomalies[0];
    expect(flagged.looMedian).toBe(12);
    expect(flagged.deviationMultiplier).toBe(15);
    expect(flagged.status).toBe('PENDING_REVIEW');
    expect(flagged.flaggedReasons[0]).toContain('$180.00');
  });

  it('diagnoses projected cash-flow shortages accurately without clamping negative balances', () => {
    const today = new Date().toISOString().slice(0, 10);
    const dueIn5 = addCalendarDays(today, 5);
    const bills: Bill[] = [
      {
        id: 'bill-rent',
        userId: 'user-1',
        name: 'Apartment Rent',
        merchant: 'Skyline Properties',
        amount: 2200,
        category: 'Rent',
        dueDate: dueIn5,
        frequency: 'MONTHLY',
        status: 'UPCOMING',
        createdAt: `${today}T00:00:00.000Z`,
        updatedAt: `${today}T00:00:00.000Z`,
      },
    ];

    const cf = buildAuthoritativeCashFlowProjection({
      userId: 'user-1',
      currency: 'USD',
      accounts: [makeAccount(1500)],
      transactions: [],
      bills,
      subscriptions: [],
      loans: [],
      horizonDays: 30,
    });

    expect(cf.shortage.detected).toBe(true);
    expect(cf.shortage.firstShortageDate).toBe(dueIn5);
    expect(cf.shortage.lowestProjectedBalance).toBe(-700);
    expect(cf.shortage.shortfallAmount).toBe(700);
    expect(cf.shortage.drivers[0]?.title).toContain('Apartment Rent');
    expect(cf.projectedEndOfHorizonBalance).toBe(-700);
  });

  it('reports unmeasured precision when unreviewed and exact measured precision/FPR once reviewed', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'a1', date: '2026-07-01', amount: 20, category: 'Food' }),
      makeTx({ id: 'a2', date: '2026-07-02', amount: 22, category: 'Food' }),
      makeTx({ id: 'a3', date: '2026-07-03', amount: 18, category: 'Food' }),
      makeTx({ id: 'a4', date: '2026-07-04', amount: 21, category: 'Food' }),
      makeTx({ id: 'a5', date: '2026-07-05', amount: 250, category: 'Food' }),
      makeTx({ id: 'a6', date: '2026-07-06', amount: 300, category: 'Food' }),
    ];

    const unreviewed = computeHonestAnalyticsEvaluation({
      userId: 'user-1',
      currency: 'USD',
      transactions: txs,
      feedback: [],
    });
    expect(unreviewed.anomalyDetection.status).toBe('UNMEASURED_NO_USER_LABELS');
    expect(unreviewed.anomalyDetection.measuredPrecision).toBeNull();
    expect(unreviewed.anomalyDetection.measuredFalsePositiveRate).toBeNull();
    expect(unreviewed.anomalyDetection.recall).toBeNull();

    const feedback: AnomalyFeedbackRecord[] = [
      {
        id: 'fb1',
        userId: 'user-1',
        anomalyId: 'anom-a5',
        transactionId: 'a5',
        decision: 'CONFIRMED_SUSPICIOUS',
        timestamp: '2026-07-07T00:00:00.000Z',
      },
      {
        id: 'fb2',
        userId: 'user-1',
        anomalyId: 'anom-a6',
        transactionId: 'a6',
        decision: 'DISMISSED',
        timestamp: '2026-07-07T00:05:00.000Z',
      },
    ];

    const reviewed = computeHonestAnalyticsEvaluation({
      userId: 'user-1',
      currency: 'USD',
      transactions: txs,
      feedback,
    });
    expect(reviewed.anomalyDetection.status).toBe('MEASURED_FROM_USER_FEEDBACK');
    expect(reviewed.anomalyDetection.measuredPrecision).toBe(50);
    expect(reviewed.anomalyDetection.measuredFalsePositiveRate).toBe(50);
    expect(reviewed.anomalyDetection.recall).toBeNull();
  });

  it('computes authoritative analytics summary without hardcoded metrics', () => {
    const emptySummary = buildAuthoritativeAnalyticsSummary({
      userId: 'user-1',
      currency: 'USD',
      accounts: [makeAccount(4000)],
      transactions: [],
    });
    expect(emptySummary.insufficientData).toBe(true);
    expect(emptySummary.measuredSavingsRatePct).toBeNull();
    expect(emptySummary.emergencyRunwayMonths).toBeNull();

    const populated = buildAuthoritativeAnalyticsSummary({
      userId: 'user-1',
      currency: 'USD',
      accounts: [makeAccount(6000)],
      transactions: [
        makeTx({
          id: 'inc1',
          date: '2026-07-01',
          amount: 4000,
          type: 'INCOME',
          category: 'Salary',
        }),
        makeTx({ id: 'exp1', date: '2026-07-03', amount: 1500, category: 'Rent' }), // Fri (weekday, fixed)
        makeTx({ id: 'exp2', date: '2026-07-04', amount: 500, category: 'Food' }), // Sat (weekend, discretionary)
      ],
    });
    expect(populated.insufficientData).toBe(false);
    expect(populated.measuredSavingsRatePct).toBe(50);
    expect(populated.emergencyRunwayMonths).toBe(3);
    expect(populated.cadence.weekdayPct).toBe(75);
    expect(populated.cadence.weekendPct).toBe(25);
    expect(populated.essentialSplit.fixedPct).toBe(75);
    expect(populated.essentialSplit.discretionaryPct).toBe(25);
  });
});
