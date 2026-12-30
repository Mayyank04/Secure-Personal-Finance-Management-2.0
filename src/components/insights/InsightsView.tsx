import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  AlertTriangle,
  BrainCircuit,
  Calendar,
  CheckCircle2,
  HelpCircle,
  Play,
  RefreshCw,
  ShieldAlert,
  Sliders,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from 'recharts';
import type {
  Anomaly,
  AuthoritativeCashFlowResult,
  BudgetRecommendation,
  GoalRecommendation,
  HonestEvaluationReport,
  MultiHorizonSpendingForecast,
  TransactionCategory,
  WhatIfSimulationResult,
} from '../../types';
import { api } from '../../lib/api';
import { formatCurrency, formatDate } from '../../lib/utils';
import { useAuth } from '../../context/AuthContext';
import { MetricCardsGridSkeleton, ChartCardSkeleton } from '../common/Skeleton';
import {
  Button,
  ChartContainer,
  CurrencyValue,
  EmptyState,
  ErrorState,
  FinancialCard,
  FormField,
  MetricStatCard,
  SelectInput,
  StatusBadge,
  TextInput,
} from '../ui';

const ALL_CATEGORIES: TransactionCategory[] = [
  'Food',
  'Groceries',
  'Transport',
  'Shopping',
  'Entertainment',
  'Bills',
  'Utilities',
  'Healthcare',
  'Education',
  'Travel',
  'Subscriptions',
  'Rent',
  'Insurance',
  'Investment',
  'Salary',
  'Freelance',
  'Other',
];

type InsightsTab = 'anomalies' | 'forecast' | 'cashflow' | 'whatif' | 'evaluation';
type AnomalyFilter = 'ALL' | 'PENDING_REVIEW' | 'RESOLVED' | 'REPORTED';

function formatCompactAxis(value: number, currency: string): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  return formatCurrency(value, currency);
}

export const InsightsView: React.FC = () => {
  const { currency, openExplainModal } = useAuth();
  const [activeTab, setActiveTab] = useState<InsightsTab>('anomalies');
  const [anomalyFilter, setAnomalyFilter] = useState<AnomalyFilter>('ALL');

  const [anomalies, setAnomalies] = useState<Anomaly[]>([]);
  const [refundAdjustedCount, setRefundAdjustedCount] = useState<number>(0);
  const [forecastHorizon, setForecastHorizon] = useState<'7D' | '30D' | '90D'>('30D');
  const [forecast, setForecast] = useState<MultiHorizonSpendingForecast | null>(null);
  const [cashFlow, setCashFlow] = useState<AuthoritativeCashFlowResult | null>(null);
  const [modelMetrics, setModelMetrics] = useState<HonestEvaluationReport | null>(null);
  const [budgetRecs, setBudgetRecs] = useState<BudgetRecommendation[]>([]);
  const [goalRecs, setGoalRecs] = useState<GoalRecommendation[]>([]);

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isForecastLoading, setIsForecastLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{ tone: 'positive' | 'negative'; text: string } | null>(null);
  const [busyAnomalyId, setBusyAnomalyId] = useState<string | null>(null);
  const [categoryDrafts, setCategoryDrafts] = useState<Record<string, TransactionCategory>>({});

  // What-If Simulator State
  const [simName, setSimName] = useState<string>('Equipment or Planned Outlay');
  const [simAmount, setSimAmount] = useState<string>('15000');
  const [simCategory, setSimCategory] = useState<TransactionCategory>('Shopping');
  const [simRecurring, setSimRecurring] = useState<boolean>(false);
  const [isSimulating, setIsSimulating] = useState<boolean>(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simulationResult, setSimulationResult] = useState<WhatIfSimulationResult | null>(null);

  const loadInsightsData = useCallback(async () => {
    try {
      setIsLoading(true);
      setLoadError(null);
      const [anomRes, fcastRes, cfRes, mmRes, bRecRes, gRecRes] = await Promise.all([
        api.getAnomalies(),
        api.getForecast(forecastHorizon),
        api.getCashFlowForecast(),
        api.getModelMetrics(),
        api.getBudgetRecommendations().catch(() => ({ recommendations: [] })),
        api.getGoalRecommendations().catch(() => ({ recommendations: [] })),
      ]);

      setAnomalies(anomRes.anomalies || []);
      setRefundAdjustedCount(anomRes.refundAdjustedCount || 0);
      setForecast(fcastRes);
      setCashFlow(cfRes);
      setModelMetrics(mmRes);
      setBudgetRecs(bRecRes.recommendations || []);
      setGoalRecs(gRecRes.recommendations || []);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load financial intelligence data.');
    } finally {
      setIsLoading(false);
    }
  }, [forecastHorizon]);

  useEffect(() => {
    loadInsightsData();
  }, [currency, loadInsightsData]);

  const handleHorizonChange = async (horizon: '7D' | '30D' | '90D') => {
    setForecastHorizon(horizon);
    try {
      setIsForecastLoading(true);
      const res = await api.getForecast(horizon);
      setForecast(res);
    } catch (err: unknown) {
      setActionNotice({
        tone: 'negative',
        text: err instanceof Error ? err.message : 'Could not update forecast horizon.',
      });
    } finally {
      setIsForecastLoading(false);
    }
  };

  const handleAnomalyAction = async (
    anomaly: Anomaly,
    status: 'CONFIRMED_NORMAL' | 'DISMISSED' | 'CONFIRMED_SUSPICIOUS' | 'CORRECTED_CATEGORY',
    correctedCategory?: TransactionCategory
  ) => {
    try {
      setBusyAnomalyId(anomaly.id);
      setActionNotice(null);
      const res = await api.updateAnomalyAction(anomaly.id, status, {
        correctedCategory,
      });

      const [refreshedAnomalies, refreshedMetrics] = await Promise.all([
        api.getAnomalies(),
        api.getModelMetrics(),
      ]);
      setAnomalies(refreshedAnomalies.anomalies || []);
      setRefundAdjustedCount(refreshedAnomalies.refundAdjustedCount || 0);
      setModelMetrics(refreshedMetrics);
      setActionNotice({ tone: 'positive', text: res.message });
    } catch (err: unknown) {
      setActionNotice({
        tone: 'negative',
        text: err instanceof Error ? err.message : 'Failed to save anomaly decision.',
      });
    } finally {
      setBusyAnomalyId(null);
    }
  };

  const handleRunSimulation = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const parsedAmount = Number(simAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setSimError('Enter a positive amount to simulate.');
      return;
    }
    try {
      setIsSimulating(true);
      setSimError(null);
      const res = await api.simulateWhatIf({
        scenarioName: simName.trim() || `Spend on ${simCategory}`,
        amount: parsedAmount,
        category: simCategory,
        isRecurring: simRecurring,
      });
      setSimulationResult(res);
    } catch (err: unknown) {
      setSimError(err instanceof Error ? err.message : 'Simulation could not be completed.');
    } finally {
      setIsSimulating(false);
    }
  };

  const displayCurrency = forecast?.currency || cashFlow?.currency || currency;
  const pendingCount = anomalies.filter((a) => a.status === 'PENDING_REVIEW').length;
  const filteredAnomalies = anomalies.filter((a) => {
    if (anomalyFilter === 'ALL') return true;
    if (anomalyFilter === 'PENDING_REVIEW') return a.status === 'PENDING_REVIEW';
    if (anomalyFilter === 'RESOLVED') {
      return a.status === 'CONFIRMED_NORMAL' || a.status === 'DISMISSED';
    }
    return a.status === 'REPORTED';
  });

  if (isLoading) {
    return (
      <div className="space-y-6 pb-12">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="h-6 w-64 rounded bg-[var(--cl-surface-2)] animate-pulse" />
            <div className="h-4 w-96 max-w-full rounded bg-[var(--cl-surface-2)] animate-pulse" />
          </div>
          <div className="h-9 w-28 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface-2)] animate-pulse" />
        </div>
        <MetricCardsGridSkeleton count={4} />
        <ChartCardSkeleton height="h-72" />
      </div>
    );
  }

  if (loadError) {
    return (
      <ErrorState
        title="Unable to load financial intelligence"
        description={loadError}
        onRetry={loadInsightsData}
      />
    );
  }

  return (
    <div className="space-y-6 pb-12" data-testid="insights-view">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold text-[var(--cl-text)] tracking-tight">
              Forecasting & Anomaly Intelligence
            </h1>
            <StatusBadge tone="ai">BACKTESTED · LOO ROBUST</StatusBadge>
          </div>
          <p className="text-xs text-[var(--cl-text-secondary)] mt-1">
            Chronological spending forecasts, leave-one-out anomaly detection, cash-flow shortage diagnostics, and measured model metrics.
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          onClick={loadInsightsData}
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          className="self-start sm:self-auto"
        >
          Recalculate
        </Button>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <MetricStatCard
          label="Pending Anomalies"
          formattedValue={String(pendingCount)}
          accent={pendingCount > 0 ? 'warning' : 'primary'}
          icon={<AlertTriangle className="w-4 h-4" />}
          helperText={
            refundAdjustedCount > 0
              ? `${anomalies.length} total · ${refundAdjustedCount} refund-adjusted`
              : `${anomalies.length} total flagged in ledger`
          }
        />

        <MetricStatCard
          label={`${forecastHorizon} Forecast Outflow`}
          amount={forecast && !forecast.insufficientData ? forecast.expectedSpending : undefined}
          formattedValue={
            !forecast || forecast.insufficientData ? 'Insufficient data' : undefined
          }
          currency={displayCurrency}
          accent="ai"
          icon={<TrendingUp className="w-4 h-4" />}
          helperText={
            forecast?.backtest?.status === 'MEASURED' && forecast.backtest.mae !== null
              ? `Holdout MAE: ${formatCurrency(forecast.backtest.mae, displayCurrency)}/day`
              : forecast?.backtest
                ? `${forecast.backtest.activeSpendDays} active spend days recorded`
                : 'Awaiting transaction history'
          }
        />

        <MetricStatCard
          label="30D Projected Balance"
          amount={cashFlow ? cashFlow.projectedEndOfHorizonBalance : 0}
          currency={displayCurrency}
          accent={cashFlow?.shortage.detected ? 'expense' : 'primary'}
          icon={
            cashFlow?.shortage.detected ? (
              <TrendingDown className="w-4 h-4" />
            ) : (
              <Calendar className="w-4 h-4" />
            )
          }
          deltaText={cashFlow?.shortage.detected ? 'Shortage Projected' : 'Liquid'}
          deltaTone={cashFlow?.shortage.detected ? 'negative' : 'positive'}
          helperText={`Liquid now: ${formatCurrency(cashFlow?.currentLiquidBalance ?? 0, displayCurrency)}`}
        />

        <MetricStatCard
          label="Measured Precision"
          formattedValue={
            modelMetrics?.anomalyDetection.measuredPrecision !== null &&
            modelMetrics?.anomalyDetection.measuredPrecision !== undefined
              ? `${modelMetrics.anomalyDetection.measuredPrecision}%`
              : 'Not measured'
          }
          accent="neutral"
          icon={<Activity className="w-4 h-4" />}
          helperText={
            modelMetrics && modelMetrics.anomalyDetection.reviewedCount > 0
              ? `From ${modelMetrics.anomalyDetection.reviewedCount} persisted user ${modelMetrics.anomalyDetection.reviewedCount === 1 ? 'label' : 'labels'}`
              : 'Review anomalies to measure'
          }
        />
      </div>

      {/* Feedback Banner */}
      {actionNotice && (
        <div
          role="status"
          data-testid="insights-action-notice"
          className={`px-4 py-3 rounded-[var(--cl-radius-md)] border text-xs flex items-center justify-between gap-3 ${
            actionNotice.tone === 'positive'
              ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary-border)] text-[var(--cl-primary)]'
              : 'bg-[var(--cl-expense-subtle)] border-[var(--cl-expense-border)] text-[var(--cl-expense)]'
          }`}
        >
          <div className="flex items-center gap-2">
            {actionNotice.tone === 'positive' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span className="font-medium">{actionNotice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="text-xs underline opacity-80 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div
        role="tablist"
        aria-label="Financial Intelligence Sections"
        className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-border)]"
      >
        {(
          [
            { id: 'anomalies', label: 'Anomalies', count: anomalies.length },
            { id: 'forecast', label: 'Spending Forecast', badge: forecastHorizon },
            {
              id: 'cashflow',
              label: 'Cash Flow & Shortages',
              alert: Boolean(cashFlow?.shortage.detected),
            },
            { id: 'whatif', label: 'What-If Simulator' },
            {
              id: 'evaluation',
              label: 'Evaluation & Advice',
              count: budgetRecs.length + goalRecs.length,
            },
          ] as Array<{
            id: InsightsTab;
            label: string;
            count?: number;
            badge?: string;
            alert?: boolean;
          }>
        ).map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-testid={`insights-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 rounded-[var(--cl-radius-md)] text-xs font-semibold transition-colors cursor-pointer flex items-center gap-2 ${
                isActive
                  ? 'bg-[var(--cl-primary)] text-[var(--cl-primary-fg)]'
                  : 'text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]'
              }`}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span
                  className={`px-1.5 py-0.5 rounded-[var(--cl-radius-sm)] text-[10px] font-mono ${
                    isActive
                      ? 'bg-black/20 text-[var(--cl-primary-fg)]'
                      : 'bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)]'
                  }`}
                >
                  {tab.count}
                </span>
              )}
              {tab.badge && (
                <span
                  className={`px-1.5 py-0.5 rounded-[var(--cl-radius-sm)] text-[10px] font-mono ${
                    isActive
                      ? 'bg-black/20 text-[var(--cl-primary-fg)]'
                      : 'bg-[var(--cl-ai-subtle)] text-[var(--cl-ai)]'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
              {tab.alert && (
                <span
                  className={`w-2 h-2 rounded-full ${
                    isActive ? 'bg-[var(--cl-primary-fg)]' : 'bg-[var(--cl-expense)]'
                  }`}
                  aria-label="Shortage alert"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: ANOMALIES */}
      {activeTab === 'anomalies' && (
        <div className="space-y-4">
          <FinancialCard padding="sm" className="bg-[var(--cl-bg-elevated)]">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-[var(--cl-radius-md)] bg-[var(--cl-ai-subtle)] border border-[var(--cl-ai-border)] flex items-center justify-center shrink-0 text-[var(--cl-ai)]">
                  <BrainCircuit className="w-4 h-4" />
                </div>
                <div className="space-y-0.5">
                  <h2 className="text-xs font-semibold text-[var(--cl-text)] uppercase tracking-wider">
                    Leave-One-Out Robust Outlier Detection (Median + MAD)
                  </h2>
                  <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">
                    Each expense is compared against peer transactions excluding itself so extreme charges cannot mask themselves. Reversed entries are excluded and matched refunds within 14 days are netted before scoring.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {(
                  [
                    { id: 'ALL', label: `All (${anomalies.length})` },
                    { id: 'PENDING_REVIEW', label: `Pending (${pendingCount})` },
                    {
                      id: 'RESOLVED',
                      label: `Resolved (${anomalies.filter((a) => a.status === 'CONFIRMED_NORMAL' || a.status === 'DISMISSED').length})`,
                    },
                    {
                      id: 'REPORTED',
                      label: `Reported (${anomalies.filter((a) => a.status === 'REPORTED').length})`,
                    },
                  ] as Array<{ id: AnomalyFilter; label: string }>
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setAnomalyFilter(f.id)}
                    className={`px-2.5 py-1 rounded-[var(--cl-radius-sm)] text-[11px] font-medium border transition-colors cursor-pointer ${
                      anomalyFilter === f.id
                        ? 'bg-[var(--cl-surface-2)] border-[var(--cl-primary)] text-[var(--cl-text)]'
                        : 'bg-transparent border-[var(--cl-border)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          </FinancialCard>

          {filteredAnomalies.length === 0 ? (
            <FinancialCard>
              <EmptyState
                icon={<CheckCircle2 className="w-6 h-6 text-[var(--cl-primary)]" />}
                title={
                  anomalies.length === 0
                    ? 'No spending anomalies detected'
                    : 'No anomalies match this review filter'
                }
                description={
                  anomalies.length === 0
                    ? 'All recorded expenses fall within your leave-one-out category and ledger baselines.'
                    : 'Switch filter tabs to view pending, resolved, or reported records.'
                }
                actionLabel={anomalyFilter !== 'ALL' ? 'Show all anomalies' : undefined}
                onAction={anomalyFilter !== 'ALL' ? () => setAnomalyFilter('ALL') : undefined}
              />
            </FinancialCard>
          ) : (
            <div className="space-y-3">
              {filteredAnomalies.map((anom) => {
                const isBusy = busyAnomalyId === anom.id;
                const draftCat = categoryDrafts[anom.id] || anom.category;
                const statusTone =
                  anom.status === 'REPORTED'
                    ? 'negative'
                    : anom.status === 'CONFIRMED_NORMAL' || anom.status === 'DISMISSED'
                      ? 'positive'
                      : 'warning';
                const statusLabel =
                  anom.status === 'PENDING_REVIEW'
                    ? 'Pending Review'
                    : anom.status === 'CONFIRMED_NORMAL'
                      ? 'Confirmed Normal'
                      : anom.status === 'DISMISSED'
                        ? 'Dismissed'
                        : 'Reported Suspicious';

                return (
                  <FinancialCard
                    key={anom.id}
                    data-testid={`anomaly-card-${anom.transactionId}`}
                    className="space-y-4"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-[var(--cl-expense)] flex items-center justify-center shrink-0">
                          <AlertTriangle className="w-5 h-5" />
                        </div>
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-semibold text-[var(--cl-text)] truncate">
                              {anom.transactionDescription}
                            </h3>
                            <StatusBadge tone="negative">
                              {anom.deviationMultiplier}x Baseline
                            </StatusBadge>
                            <StatusBadge tone={statusTone}>{statusLabel}</StatusBadge>
                          </div>
                          <p className="text-xs text-[var(--cl-text-muted)]">
                            {formatDate(anom.transactionDate)} · Category:{' '}
                            <span className="text-[var(--cl-text-secondary)] font-medium">
                              {anom.category}
                            </span>
                            {anom.peerCount !== undefined && (
                              <> · Compared against {anom.peerCount} peer expenses</>
                            )}
                          </p>
                        </div>
                      </div>

                      <div className="text-left sm:text-right shrink-0">
                        <div className="text-lg font-bold text-[var(--cl-text)]">
                          <CurrencyValue amount={anom.transactionAmount} currency={displayCurrency} />
                        </div>
                        <p className="text-[11px] font-mono text-[var(--cl-text-muted)]">
                          LOO Median:{' '}
                          {formatCurrency(
                            anom.looMedian ?? anom.categoryHistoricalAverage,
                            displayCurrency
                          )}{' '}
                          · Z: {anom.zScore}σ
                        </p>
                      </div>
                    </div>

                    {/* Transparent Measured Signals */}
                    <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[var(--cl-text-secondary)]">
                          Measured Signal Breakdown
                        </span>
                        <span className="text-[11px] font-mono text-[var(--cl-text-muted)]">
                          {anom.scope === 'GLOBAL_EXTREME_VALUE'
                            ? 'Global Sparse-Category Baseline'
                            : 'Category LOO Baseline'}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                        {anom.shapAttributions.map((sig, idx) => (
                          <div
                            key={idx}
                            className="p-2.5 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-border)]"
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="font-medium text-[var(--cl-text)] truncate">
                                {sig.feature}
                              </span>
                              <span className="font-mono font-semibold text-[var(--cl-ai)] shrink-0">
                                {Math.round(sig.weight * 100)}%
                              </span>
                            </div>
                            <p className="text-[11px] text-[var(--cl-text-muted)] mt-1">
                              {sig.impact}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Actions Row */}
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-3 border-t border-[var(--cl-border)]">
                      <button
                        type="button"
                        onClick={() =>
                          openExplainModal({
                            title: `Outlier Breakdown: ${anom.transactionDescription}`,
                            explanation:
                              anom.flaggedReasons[0] ||
                              `This charge deviated significantly from your leave-one-out ${anom.category} baseline.`,
                            signals: anom.flaggedReasons,
                            action:
                              'Confirm expected outlays, dismiss false positives, reclassify miscategorized charges, or report suspicious activity. Your decision is saved in your database.',
                          })
                        }
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--cl-ai)] hover:underline self-start cursor-pointer"
                      >
                        <HelpCircle className="w-3.5 h-3.5" />
                        <span>Explain statistical reasoning</span>
                      </button>

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-1.5">
                          <label htmlFor={`cat-${anom.id}`} className="sr-only">
                            Correct category for {anom.transactionDescription}
                          </label>
                          <select
                            id={`cat-${anom.id}`}
                            aria-label={`Correct category for ${anom.transactionDescription}`}
                            value={draftCat}
                            onChange={(e) =>
                              setCategoryDrafts((prev) => ({
                                ...prev,
                                [anom.id]: e.target.value as TransactionCategory,
                              }))
                            }
                            className="h-8 px-2 text-xs rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] text-[var(--cl-text)] border border-[var(--cl-border-strong)]"
                          >
                            {ALL_CATEGORIES.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={isBusy || draftCat === anom.category}
                            isLoading={isBusy}
                            onClick={() =>
                              handleAnomalyAction(anom, 'CORRECTED_CATEGORY', draftCat)
                            }
                          >
                            Correct Category
                          </Button>
                        </div>

                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => handleAnomalyAction(anom, 'CONFIRMED_NORMAL')}
                        >
                          Confirm Expected
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => handleAnomalyAction(anom, 'DISMISSED')}
                        >
                          Dismiss
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => handleAnomalyAction(anom, 'CONFIRMED_SUSPICIOUS')}
                        >
                          Report Suspicious
                        </Button>
                      </div>
                    </div>
                  </FinancialCard>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: SPENDING FORECAST */}
      {activeTab === 'forecast' && (
        <div className="space-y-6">
          <FinancialCard padding="sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-[var(--cl-ai)]" />
                <span className="text-xs font-semibold text-[var(--cl-text)]">
                  Forecast Horizon
                </span>
              </div>
              <div className="flex items-center gap-1 p-1 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                {(['7D', '30D', '90D'] as const).map((h) => (
                  <button
                    key={h}
                    type="button"
                    data-testid={`forecast-horizon-${h}`}
                    onClick={() => handleHorizonChange(h)}
                    className={`px-3 py-1 rounded-[var(--cl-radius-sm)] text-xs font-mono font-semibold transition-colors cursor-pointer ${
                      forecastHorizon === h
                        ? 'bg-[var(--cl-surface)] text-[var(--cl-primary)] border border-[var(--cl-border-strong)]'
                        : 'text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]'
                    }`}
                  >
                    {h === '7D' ? '7 Days' : h === '30D' ? '30 Days' : '90 Days'}
                  </button>
                ))}
              </div>
            </div>
          </FinancialCard>

          {forecast?.insufficientData ? (
            <FinancialCard data-testid="forecast-insufficient-data">
              <EmptyState
                icon={<TrendingUp className="w-6 h-6 text-[var(--cl-ai)]" />}
                title="Insufficient transaction history for validated forecasting"
                description={
                  forecast.insufficientDataReason ||
                  'Record expenses on at least 6 distinct days across a 14-day span to run chronological 70/30 holdout validation and generate spending projections.'
                }
              />
            </FinancialCard>
          ) : forecast ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <MetricStatCard
                  label={`Projected ${forecastHorizon} Outflow`}
                  amount={forecast.expectedSpending}
                  currency={displayCurrency}
                  accent="ai"
                  helperText={`Empirical P10–P90 30D range: ${formatCurrency(forecast.forecast30DaysRange.min, displayCurrency)} – ${formatCurrency(forecast.forecast30DaysRange.max, displayCurrency)}`}
                />
                <MetricStatCard
                  label="Observed 30D Spend Rate"
                  amount={forecast.historicalMonthlyAverage}
                  currency={displayCurrency}
                  accent="neutral"
                  helperText={
                    forecast.backtest
                      ? `${forecast.backtest.activeSpendDays} active days · ${forecast.backtest.missingZeroDays} zero-spend days`
                      : undefined
                  }
                />
                <MetricStatCard
                  label="Budget Pace Check"
                  formattedValue={
                    forecast.budgetRisk.riskLevel === 'UNAVAILABLE'
                      ? 'No budget set'
                      : forecast.budgetRisk.riskLevel
                  }
                  accent={
                    forecast.budgetRisk.riskLevel === 'HIGH'
                      ? 'expense'
                      : forecast.budgetRisk.riskLevel === 'MEDIUM'
                        ? 'warning'
                        : 'primary'
                  }
                  helperText={forecast.budgetRisk.message}
                />
              </div>

              <ChartContainer
                title={`Projected Daily Spending (${forecastHorizon})`}
                subtitle="Expected daily outflow bounded by empirical out-of-sample P10 and P90 forecast residuals"
                isLoading={isForecastLoading}
                isEmpty={!forecast.dailyPoints || forecast.dailyPoints.length === 0}
                controls={
                  <StatusBadge tone="ai">
                    {forecast.backtest?.selectedModel === 'EWMA_DOW_SEASONAL'
                      ? 'EWMA + Day-of-Week Seasonal'
                      : 'Trailing-14D Moving Mean'}
                  </StatusBadge>
                }
              >
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={forecast.dailyPoints}
                      margin={{ top: 10, right: 12, left: 4, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient id="clForecastFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="var(--cl-ai)" stopOpacity={0.28} />
                          <stop offset="95%" stopColor="var(--cl-ai)" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--cl-border)"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="date"
                        stroke="var(--cl-text-muted)"
                        fontSize={11}
                        tickLine={false}
                        tickFormatter={(d: string) => d.slice(5)}
                      />
                      <YAxis
                        stroke="var(--cl-text-muted)"
                        fontSize={11}
                        tickLine={false}
                        width={64}
                        tickFormatter={(v: number) => formatCompactAxis(v, displayCurrency)}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: 'var(--cl-surface)',
                          borderColor: 'var(--cl-border-strong)',
                          borderRadius: '10px',
                          fontSize: '12px',
                          color: 'var(--cl-text)',
                        }}
                        formatter={(val: unknown) => [
                          formatCurrency(Number(val), displayCurrency),
                          '',
                        ]}
                      />
                      <Area
                        type="monotone"
                        dataKey="upperBound"
                        stroke="var(--cl-ai)"
                        strokeOpacity={0.5}
                        strokeDasharray="4 4"
                        fill="transparent"
                        isAnimationActive={false}
                        name="P90 Upper Bound"
                      />
                      <Area
                        type="monotone"
                        dataKey="expectedSpending"
                        stroke="var(--cl-ai)"
                        strokeWidth={2}
                        fill="url(#clForecastFill)"
                        isAnimationActive={false}
                        name="Expected Daily Outflow"
                      />
                      <Area
                        type="monotone"
                        dataKey="lowerBound"
                        stroke="var(--cl-text-muted)"
                        strokeDasharray="3 3"
                        fill="transparent"
                        isAnimationActive={false}
                        name="P10 Lower Bound"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </ChartContainer>

              {/* Chronological Backtest Verification Panel */}
              {forecast.backtest && (
                <FinancialCard
                  title="Chronological 70/30 Holdout Backtest"
                  subtitle="Out-of-sample accuracy measured strictly on future test dates unseen during model training"
                  action={
                    <StatusBadge
                      tone={forecast.backtest.status === 'MEASURED' ? 'positive' : 'neutral'}
                    >
                      {forecast.backtest.status === 'MEASURED'
                        ? 'CHRONOLOGICAL HOLDOUT VERIFIED'
                        : 'INSUFFICIENT HOLDOUT'}
                    </StatusBadge>
                  }
                  data-testid="forecast-backtest-panel"
                >
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                      <span className="text-[11px] text-[var(--cl-text-muted)] block">
                        Selected Model
                      </span>
                      <p className="text-xs font-mono font-semibold text-[var(--cl-text)] mt-1">
                        {forecast.backtest.algorithmLabel}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                      <span className="text-[11px] text-[var(--cl-text-muted)] block">
                        Holdout MAE / RMSE
                      </span>
                      <p className="text-xs font-mono font-semibold text-[var(--cl-primary)] mt-1">
                        {forecast.backtest.mae !== null
                          ? `${formatCurrency(forecast.backtest.mae, displayCurrency)} / ${formatCurrency(forecast.backtest.rmse ?? 0, displayCurrency)}`
                          : 'Not available'}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                      <span className="text-[11px] text-[var(--cl-text-muted)] block">
                        Naive Baseline MAE
                      </span>
                      <p className="text-xs font-mono font-semibold text-[var(--cl-text)] mt-1">
                        {forecast.backtest.naiveBaselineMae !== null
                          ? formatCurrency(forecast.backtest.naiveBaselineMae, displayCurrency)
                          : 'Not available'}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                      <span className="text-[11px] text-[var(--cl-text-muted)] block">
                        Skill vs. Naive / sMAPE
                      </span>
                      <p className="text-xs font-mono font-semibold text-[var(--cl-ai)] mt-1">
                        {forecast.backtest.skillScoreVsNaive !== null
                          ? `${forecast.backtest.skillScoreVsNaive >= 0 ? '+' : ''}${forecast.backtest.skillScoreVsNaive}%`
                          : '—'}{' '}
                        ·{' '}
                        {forecast.backtest.smape !== null ? `${forecast.backtest.smape}%` : '—'}
                      </p>
                    </div>
                  </div>
                  <p className="text-xs text-[var(--cl-text-muted)] mt-3 font-mono">
                    Train: {forecast.backtest.trainStartDate || '—'} →{' '}
                    {forecast.backtest.trainEndDate || '—'} ({forecast.backtest.trainDays}d) ·
                    Test: {forecast.backtest.testStartDate || '—'} →{' '}
                    {forecast.backtest.testEndDate || '—'} ({forecast.backtest.testDays}d)
                  </p>
                </FinancialCard>
              )}
            </>
          ) : null}
        </div>
      )}

      {/* TAB 3: CASH FLOW & SHORTAGES */}
      {activeTab === 'cashflow' && cashFlow && (
        <div className="space-y-6">
          {/* Shortage Alert Banner */}
          {cashFlow.shortage.detected && (
            <div
              role="alert"
              data-testid="cashflow-shortage-banner"
              className="p-5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] space-y-3"
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <ShieldAlert className="w-5 h-5 text-[var(--cl-expense)] shrink-0 mt-0.5" />
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-bold text-[var(--cl-text)]">
                        Projected Cash Shortage Detected
                      </h2>
                      <StatusBadge tone="negative">
                        First Dip: {cashFlow.shortage.firstShortageDate}
                      </StatusBadge>
                    </div>
                    <p className="text-xs text-[var(--cl-text-secondary)] mt-1 leading-relaxed">
                      {cashFlow.shortage.explanation}
                    </p>
                  </div>
                </div>
                <div className="text-left sm:text-right shrink-0">
                  <span className="text-[11px] text-[var(--cl-text-muted)] block">
                    Peak Shortfall
                  </span>
                  <span className="text-lg font-mono font-bold text-[var(--cl-expense)]">
                    -{formatCurrency(cashFlow.shortage.shortfallAmount, displayCurrency)}
                  </span>
                </div>
              </div>

              {cashFlow.shortage.drivers.length > 0 && (
                <div className="pt-2 border-t border-[var(--cl-expense-border)]">
                  <p className="text-[11px] font-semibold text-[var(--cl-text-secondary)] mb-2">
                    Primary Outflow Drivers Before Lowest Balance:
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {cashFlow.shortage.drivers.map((d, i) => (
                      <div
                        key={i}
                        className="px-3 py-2 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-border)] flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-[var(--cl-text)] truncate">{d.title}</p>
                          <p className="text-[11px] text-[var(--cl-text-muted)] font-mono">
                            {d.date} · {d.category}
                          </p>
                        </div>
                        <span className="font-mono font-semibold text-[var(--cl-expense)] shrink-0">
                          -{formatCurrency(d.amount, displayCurrency)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <MetricStatCard
              label="Current Liquid Balance"
              amount={cashFlow.currentLiquidBalance}
              currency={displayCurrency}
              accent="primary"
              helperText="Sum of active non-liability accounts"
            />
            <MetricStatCard
              label="Scheduled Obligations (30D)"
              amount={cashFlow.upcomingObligationsTotal}
              currency={displayCurrency}
              accent="expense"
              helperText={`Variable est.: ${formatCurrency(cashFlow.projectedDiscretionaryOutflow, displayCurrency)}`}
            />
            <MetricStatCard
              label="Projected 30D Ending Balance"
              amount={cashFlow.projectedEndOfHorizonBalance}
              currency={displayCurrency}
              accent={cashFlow.projectedEndOfHorizonBalance < 0 ? 'expense' : 'ai'}
              helperText={`Lowest point: ${formatCurrency(cashFlow.shortage.lowestProjectedBalance, displayCurrency)}`}
            />
          </div>

          <ChartContainer
            title="30-Day Running Liquidity Trajectory"
            subtitle="Authoritative balance path combining real accounts, scheduled bills, active subscriptions, loan EMIs, and observed variable spend"
            isEmpty={cashFlow.timeline.length === 0}
          >
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={cashFlow.timeline}
                  margin={{ top: 10, right: 12, left: 4, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="clCashFlowFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--cl-primary)" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="var(--cl-primary)" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--cl-border)" vertical={false} />
                  <XAxis
                    dataKey="date"
                    stroke="var(--cl-text-muted)"
                    fontSize={11}
                    tickLine={false}
                    tickFormatter={(d: string) => d.slice(5)}
                  />
                  <YAxis
                    stroke="var(--cl-text-muted)"
                    fontSize={11}
                    tickLine={false}
                    width={64}
                    tickFormatter={(v: number) => formatCompactAxis(v, displayCurrency)}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--cl-surface)',
                      borderColor: 'var(--cl-border-strong)',
                      borderRadius: '10px',
                      fontSize: '12px',
                      color: 'var(--cl-text)',
                    }}
                    formatter={(val: unknown) => [
                      formatCurrency(Number(val), displayCurrency),
                      'Projected Balance',
                    ]}
                  />
                  <ReferenceLine y={0} stroke="var(--cl-expense)" strokeDasharray="4 4" />
                  <Area
                    type="monotone"
                    dataKey="projectedBalance"
                    stroke={cashFlow.shortage.detected ? 'var(--cl-expense)' : 'var(--cl-primary)'}
                    strokeWidth={2}
                    fill="url(#clCashFlowFill)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </ChartContainer>

          <FinancialCard
            title="Scheduled & Estimated Cash Flow Events"
            subtitle="Chronological 30-day schedule derived directly from your ledger"
            padding="none"
          >
            <div className="divide-y divide-[var(--cl-border)]">
              {cashFlow.timeline.map((evt, idx) => (
                <div
                  key={`${evt.date}-${idx}`}
                  className="px-5 py-3 flex items-center justify-between gap-4 hover:bg-[var(--cl-surface-2)]/50 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-xs font-mono text-[var(--cl-text-muted)] w-24 shrink-0">
                      {evt.date}
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-[var(--cl-text)] truncate">
                        {evt.description}
                      </p>
                      <StatusBadge
                        tone={
                          evt.status === 'ACTUAL'
                            ? 'positive'
                            : evt.status === 'SCHEDULED'
                              ? 'warning'
                              : 'ai'
                        }
                        className="mt-1"
                      >
                        {evt.status}
                      </StatusBadge>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p
                      className={`text-xs font-mono font-semibold ${
                        evt.amount > 0
                          ? 'text-[var(--cl-primary)]'
                          : evt.amount < 0
                            ? 'text-[var(--cl-expense)]'
                            : 'text-[var(--cl-text-secondary)]'
                      }`}
                    >
                      {evt.amount > 0 ? '+' : ''}
                      {formatCurrency(evt.amount, displayCurrency)}
                    </p>
                    <p
                      className={`text-[11px] font-mono ${
                        evt.projectedBalance < 0
                          ? 'text-[var(--cl-expense)] font-semibold'
                          : 'text-[var(--cl-text-muted)]'
                      }`}
                    >
                      Bal: {formatCurrency(evt.projectedBalance, displayCurrency)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </FinancialCard>
        </div>
      )}

      {/* TAB 4: WHAT-IF SIMULATOR */}
      {activeTab === 'whatif' && (
        <div className="space-y-6">
          <FinancialCard
            title="Financial What-If & Stress Test Simulator"
            subtitle="Evaluate how a planned purchase or recurring obligation affects your real liquid reserves, active budgets, and savings goals."
          >
            <form onSubmit={handleRunSimulation} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <FormField label="Scenario Name" id="sim-name">
                  <TextInput
                    id="sim-name"
                    value={simName}
                    onChange={(e) => setSimName(e.target.value)}
                    placeholder="e.g. Laptop Upgrade, Annual Insurance"
                  />
                </FormField>

                <FormField label={`Amount (${displayCurrency})`} id="sim-amount">
                  <TextInput
                    id="sim-amount"
                    type="number"
                    min="1"
                    step="0.01"
                    value={simAmount}
                    onChange={(e) => setSimAmount(e.target.value)}
                    className="font-mono"
                  />
                </FormField>

                <FormField label="Category" id="sim-category">
                  <SelectInput
                    id="sim-category"
                    value={simCategory}
                    onChange={(e) => setSimCategory(e.target.value as TransactionCategory)}
                  >
                    {ALL_CATEGORIES.filter((c) => c !== 'Salary' && c !== 'Freelance').map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </SelectInput>
                </FormField>

                <FormField label="Frequency" id="sim-freq">
                  <SelectInput
                    id="sim-freq"
                    value={simRecurring ? 'recurring' : 'oneoff'}
                    onChange={(e) => setSimRecurring(e.target.value === 'recurring')}
                  >
                    <option value="oneoff">One-Time Outlay</option>
                    <option value="recurring">Monthly Recurring</option>
                  </SelectInput>
                </FormField>
              </div>

              {simError && <p className="text-xs text-[var(--cl-expense)]">{simError}</p>}

              <div className="flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  isLoading={isSimulating}
                  leftIcon={<Play className="w-3.5 h-3.5" />}
                >
                  Run Stress Test
                </Button>
              </div>
            </form>
          </FinancialCard>

          {simulationResult && (
            <FinancialCard className="space-y-4" data-testid="whatif-result-card">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <StatusBadge
                    tone={
                      simulationResult.feasibility === 'HIGH_SAFETY'
                        ? 'positive'
                        : simulationResult.feasibility === 'MODERATE_TIGHT'
                          ? 'warning'
                          : 'negative'
                    }
                  >
                    {simulationResult.feasibility.replace('_', ' ')}
                  </StatusBadge>
                  <h3 className="text-base font-bold text-[var(--cl-text)]">
                    {simulationResult.scenarioName}
                  </h3>
                  <p className="text-xs text-[var(--cl-text-secondary)]">
                    {simulationResult.verdict}
                  </p>
                </div>

                <div className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-center shrink-0">
                  <span className="text-[10px] font-semibold uppercase text-[var(--cl-text-muted)] block">
                    Stability Index
                  </span>
                  <div className="flex items-center gap-2 justify-center mt-1 font-mono">
                    <span className="text-xs text-[var(--cl-text-muted)] line-through">
                      {simulationResult.healthScoreBefore}
                    </span>
                    <span className="text-xs text-[var(--cl-text-muted)]">→</span>
                    <span className="text-base font-bold text-[var(--cl-primary)]">
                      {simulationResult.healthScoreAfter}/100
                    </span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                  <span className="text-[11px] text-[var(--cl-text-muted)] block">
                    Post-Outlay Liquid Balance
                  </span>
                  <p className="text-sm font-mono font-bold text-[var(--cl-text)] mt-1">
                    {formatCurrency(simulationResult.newBalance, displayCurrency)}
                  </p>
                </div>
                <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                  <span className="text-[11px] text-[var(--cl-text-muted)] block">
                    Monthly Savings Headroom
                  </span>
                  <p className="text-sm font-mono font-bold text-[var(--cl-primary)] mt-1">
                    {formatCurrency(simulationResult.monthlySavingsAfter, displayCurrency)}/mo
                  </p>
                </div>
                <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                  <span className="text-[11px] text-[var(--cl-text-muted)] block">
                    Goal Impact
                  </span>
                  <p className="text-xs font-medium text-[var(--cl-text)] mt-1">
                    {simulationResult.goalImpact[0]?.impactSummary ||
                      'No active savings goals delayed.'}
                  </p>
                </div>
              </div>
            </FinancialCard>
          )}
        </div>
      )}

      {/* TAB 5: HONEST EVALUATION & RECOMMENDATIONS */}
      {activeTab === 'evaluation' && (
        <div className="space-y-6">
          {modelMetrics && (
            <FinancialCard
              title="Honest Model Evaluation Telemetry"
              subtitle="Metrics are reported strictly when empirically measured from chronological holdouts or your saved review labels — never fabricated."
              data-testid="honest-evaluation-panel"
            >
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--cl-text)]">
                      Anomaly Detection
                    </span>
                    <StatusBadge
                      tone={
                        modelMetrics.anomalyDetection.status === 'MEASURED_FROM_USER_FEEDBACK'
                          ? 'positive'
                          : 'neutral'
                      }
                    >
                      {modelMetrics.anomalyDetection.status === 'MEASURED_FROM_USER_FEEDBACK'
                        ? 'MEASURED'
                        : 'UNMEASURED'}
                    </StatusBadge>
                  </div>
                  <div className="space-y-1 text-xs font-mono">
                    <div className="flex justify-between">
                      <span className="text-[var(--cl-text-muted)]">Precision:</span>
                      <span className="text-[var(--cl-text)] font-semibold">
                        {modelMetrics.anomalyDetection.measuredPrecision !== null
                          ? `${modelMetrics.anomalyDetection.measuredPrecision}%`
                          : 'Not yet measured'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--cl-text-muted)]">False Positive Rate:</span>
                      <span className="text-[var(--cl-text)] font-semibold">
                        {modelMetrics.anomalyDetection.measuredFalsePositiveRate !== null
                          ? `${modelMetrics.anomalyDetection.measuredFalsePositiveRate}%`
                          : 'Not yet measured'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--cl-text-muted)]">User Reviews Logged:</span>
                      <span className="text-[var(--cl-text)]">
                        {modelMetrics.anomalyDetection.reviewedCount}
                      </span>
                    </div>
                  </div>
                  <p className="text-[11px] text-[var(--cl-text-muted)] leading-relaxed pt-1 border-t border-[var(--cl-border)]">
                    {modelMetrics.anomalyDetection.recallNote}
                  </p>
                </div>

                <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--cl-text)]">
                      Spending Forecast
                    </span>
                    <StatusBadge
                      tone={modelMetrics.forecasting.status === 'MEASURED' ? 'ai' : 'neutral'}
                    >
                      {modelMetrics.forecasting.status === 'MEASURED'
                        ? 'BACKTESTED'
                        : 'INSUFFICIENT DATA'}
                    </StatusBadge>
                  </div>
                  <div className="space-y-1 text-xs font-mono">
                    <div className="flex justify-between">
                      <span className="text-[var(--cl-text-muted)]">Holdout MAE:</span>
                      <span className="text-[var(--cl-text)] font-semibold">
                        {modelMetrics.forecasting.mae !== null
                          ? formatCurrency(modelMetrics.forecasting.mae, displayCurrency)
                          : 'Not measured'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--cl-text-muted)]">Holdout sMAPE:</span>
                      <span className="text-[var(--cl-text)] font-semibold">
                        {modelMetrics.forecasting.smape !== null
                          ? `${modelMetrics.forecasting.smape}%`
                          : 'Not measured'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--cl-text-muted)]">Active Spend Days:</span>
                      <span className="text-[var(--cl-text)]">
                        {modelMetrics.forecasting.activeSpendDays}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--cl-text)]">
                      Categorization Feedback
                    </span>
                    <StatusBadge tone="neutral">PER-USER RULES</StatusBadge>
                  </div>
                  <div className="space-y-1 text-xs font-mono">
                    <div className="flex justify-between">
                      <span className="text-[var(--cl-text-muted)]">Transactions Evaluated:</span>
                      <span className="text-[var(--cl-text)]">
                        {modelMetrics.categorization.totalTransactions}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--cl-text-muted)]">User Corrections:</span>
                      <span className="text-[var(--cl-text)]">
                        {modelMetrics.categorization.userCorrectionsLogged}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--cl-text-muted)]">Uncorrected Rate:</span>
                      <span className="text-[var(--cl-text)] font-semibold">
                        {modelMetrics.categorization.uncorrectedRatePct !== null
                          ? `${modelMetrics.categorization.uncorrectedRatePct}%`
                          : 'Not measured'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </FinancialCard>
          )}

          {/* Budget Recommendations */}
          <FinancialCard
            title="Grounded Budget Recommendations"
            subtitle="Advisory adjustments derived from your actual category spending and budget caps (never modifies budgets automatically)"
          >
            {budgetRecs.length === 0 ? (
              <EmptyState
                icon={<Sliders className="w-5 h-5 text-[var(--cl-text-muted)]" />}
                title="No budget allocations configured yet"
                description="Create a monthly budget with category limits to receive variance analysis and allocation suggestions."
              />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {budgetRecs.map((rec, idx) => (
                  <div
                    key={idx}
                    className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[var(--cl-text)]">
                          {rec.category}
                        </span>
                        <StatusBadge
                          tone={
                            rec.riskStatus === 'OVER_LIMIT'
                              ? 'negative'
                              : rec.riskStatus === 'UNDER_UTILIZED'
                                ? 'info'
                                : 'positive'
                          }
                        >
                          {rec.riskStatus.replace('_', ' ')}
                        </StatusBadge>
                      </div>
                      <span className="text-xs font-mono font-semibold text-[var(--cl-text)]">
                        {formatCurrency(rec.currentBudget, displayCurrency)} →{' '}
                        {formatCurrency(rec.recommendedBudget, displayCurrency)}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">
                      {rec.reason}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </FinancialCard>

          {/* Goal Recommendations */}
          <FinancialCard
            title="Savings Goal Pace Analysis"
            subtitle="Required monthly savings velocity based on remaining target amounts and observed monthly surplus"
          >
            {goalRecs.length === 0 ? (
              <EmptyState
                icon={<Target className="w-5 h-5 text-[var(--cl-text-muted)]" />}
                title="No active savings goals to analyze"
                description="Create a savings goal with a target date to track pacing and shortfall warnings."
              />
            ) : (
              <div className="space-y-3">
                {goalRecs.map((g) => (
                  <div
                    key={g.goalId}
                    className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <Target className="w-4 h-4 text-[var(--cl-primary)]" />
                        <span className="text-xs font-semibold text-[var(--cl-text)]">
                          {g.title}
                        </span>
                        <StatusBadge tone={g.isAtRisk ? 'negative' : 'positive'}>
                          {g.isAtRisk ? 'BEHIND PACE' : 'ON TRACK'}
                        </StatusBadge>
                      </div>
                      <p className="text-xs text-[var(--cl-text-secondary)]">
                        {g.actionableAdvice}
                      </p>
                    </div>
                    <div className="text-left sm:text-right shrink-0 font-mono">
                      <p className="text-xs font-semibold text-[var(--cl-text)]">
                        Remaining: {formatCurrency(g.remaining, displayCurrency)}
                      </p>
                      <p className="text-[11px] text-[var(--cl-primary)]">
                        Required: {formatCurrency(g.requiredMonthlyContribution, displayCurrency)}/mo
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </FinancialCard>
        </div>
      )}
    </div>
  );
};
