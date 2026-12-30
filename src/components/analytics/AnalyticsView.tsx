import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  BarChart2,
  Calendar,
  Layers,
  PieChart as PieIcon,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import type { AuthoritativeAnalyticsSummary } from '../../types';
import { api } from '../../lib/api';
import { formatCurrency } from '../../lib/utils';
import { useAuth } from '../../context/AuthContext';
import { MetricCardsGridSkeleton, ChartCardSkeleton } from '../common/Skeleton';
import {
  Button,
  ChartContainer,
  EmptyState,
  ErrorState,
  FinancialCard,
  MetricStatCard,
  StatusBadge,
} from '../ui';

function formatCompactAxis(value: number, currency: string): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  return formatCurrency(value, currency);
}

export const AnalyticsView: React.FC = () => {
  const { currency } = useAuth();
  const [summary, setSummary] = useState<AuthoritativeAnalyticsSummary | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const res = await api.getAnalyticsSummary();
      setSummary(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load financial analytics.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAnalytics();
  }, [currency, loadAnalytics]);

  if (isLoading) {
    return (
      <div className="space-y-6 pb-12">
        <div className="h-7 w-64 rounded bg-[var(--cl-surface-2)] animate-pulse" />
        <MetricCardsGridSkeleton count={4} />
        <ChartCardSkeleton height="h-72" />
      </div>
    );
  }

  if (error || !summary) {
    return (
      <ErrorState
        title="Unable to load analytics"
        description={error || 'Could not compute analytics summary.'}
        onRetry={loadAnalytics}
      />
    );
  }

  const displayCurrency = summary.currency || currency;

  return (
    <div className="space-y-6 pb-12" data-testid="analytics-view">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold text-[var(--cl-text)] tracking-tight">
              Financial Analytics
            </h1>
            <StatusBadge tone="positive">LEDGER-DERIVED</StatusBadge>
          </div>
          <p className="text-xs text-[var(--cl-text-secondary)] mt-1">
            Multi-period cash allocation, measured savings velocity, emergency runway, and spending cadence computed directly from your ledger.
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          onClick={loadAnalytics}
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          className="self-start sm:self-auto"
        >
          Refresh
        </Button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <MetricStatCard
          label="Liquid Reserves"
          amount={summary.liquidReserves}
          currency={displayCurrency}
          accent="primary"
          icon={<ShieldCheck className="w-4 h-4" />}
          helperText="Active non-liability account balances"
        />
        <MetricStatCard
          label="Avg Monthly Income"
          amount={summary.avgMonthlyIncome}
          currency={displayCurrency}
          accent="ai"
          icon={<TrendingUp className="w-4 h-4" />}
          helperText={
            summary.months.length > 0
              ? `Across ${summary.months.length} active month${summary.months.length === 1 ? '' : 's'}`
              : 'No recorded income yet'
          }
        />
        <MetricStatCard
          label="Measured Savings Rate"
          formattedValue={
            summary.measuredSavingsRatePct !== null
              ? `${summary.measuredSavingsRatePct}%`
              : 'Insufficient data'
          }
          accent={
            summary.measuredSavingsRatePct === null
              ? 'neutral'
              : summary.measuredSavingsRatePct >= 20
                ? 'primary'
                : summary.measuredSavingsRatePct >= 0
                  ? 'warning'
                  : 'expense'
          }
          icon={<Activity className="w-4 h-4" />}
          helperText={
            summary.measuredSavingsRatePct !== null
              ? `Avg spend: ${formatCurrency(summary.avgMonthlyExpense, displayCurrency)}/mo`
              : 'Record income to calculate savings rate'
          }
        />
        <MetricStatCard
          label="Emergency Runway"
          formattedValue={
            summary.emergencyRunwayMonths !== null
              ? `${summary.emergencyRunwayMonths} mo`
              : 'Insufficient data'
          }
          accent={
            summary.emergencyRunwayMonths === null
              ? 'neutral'
              : summary.emergencyRunwayMonths >= 3
                ? 'primary'
                : 'warning'
          }
          icon={<Calendar className="w-4 h-4" />}
          helperText={
            summary.emergencyRunwayMonths !== null
              ? 'Liquid reserves / avg monthly outflow'
              : 'Record expenses to calculate runway'
          }
        />
      </div>

      {summary.insufficientData ? (
        <FinancialCard>
          <EmptyState
            icon={<BarChart2 className="w-6 h-6 text-[var(--cl-ai)]" />}
            title="No multi-month transaction history yet"
            description="Record income and expenses across your accounts to unlock monthly fixed vs. discretionary breakdowns, savings velocity, and category distributions."
          />
        </FinancialCard>
      ) : (
        <>
          {/* Multi-Month Fixed vs Discretionary vs Savings Chart */}
          <ChartContainer
            title="Monthly Capital Allocation"
            subtitle="Fixed commitments vs. discretionary spend vs. net savings across recorded ledger months"
            controls={
              <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--cl-text-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-[var(--cl-ai)]" />
                  Fixed
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-[var(--cl-warning)]" />
                  Discretionary
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-[var(--cl-primary)]" />
                  Net Savings
                </span>
              </div>
            }
          >
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={summary.months}
                  margin={{ top: 10, right: 12, left: 4, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--cl-border)" vertical={false} />
                  <XAxis
                    dataKey="label"
                    stroke="var(--cl-text-muted)"
                    fontSize={11}
                    tickLine={false}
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
                    formatter={(v: unknown) => [formatCurrency(Number(v), displayCurrency), '']}
                  />
                  <Bar
                    dataKey="fixedExpenses"
                    name="Fixed Expenses"
                    fill="var(--cl-ai)"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={36}
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="discretionaryExpenses"
                    name="Discretionary"
                    fill="var(--cl-warning)"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={36}
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="netSavings"
                    name="Net Savings"
                    fill="var(--cl-primary)"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={36}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </ChartContainer>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Category Spending Distribution */}
            <FinancialCard
              title="Category Spending Distribution"
              subtitle="Net outflows by category (reversed entries excluded, refunds netted)"
              action={<PieIcon className="w-4 h-4 text-[var(--cl-text-muted)]" />}
            >
              {summary.categoryDistribution.length === 0 ? (
                <p className="text-xs text-[var(--cl-text-muted)]">
                  No expenses recorded yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {summary.categoryDistribution.slice(0, 8).map((cat) => (
                    <div key={cat.category} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs gap-2">
                        <span className="font-medium text-[var(--cl-text)]">{cat.category}</span>
                        <span className="font-mono text-[var(--cl-text-secondary)]">
                          {formatCurrency(cat.amount, displayCurrency)}{' '}
                          <span className="text-[var(--cl-text-muted)]">({cat.percentage}%)</span>
                        </span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[var(--cl-primary)]"
                          style={{ width: `${Math.min(100, cat.percentage)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </FinancialCard>

            {/* Behavioral Cadence & Fixed/Discretionary Split */}
            <FinancialCard
              title="Observed Spending Cadence & Structure"
              subtitle="Calculated strictly from recorded transaction timestamps and categories"
              action={<Layers className="w-4 h-4 text-[var(--cl-text-muted)]" />}
              className="space-y-5"
            >
              <div className="space-y-3">
                <p className="text-xs font-semibold text-[var(--cl-text-secondary)]">
                  Weekday vs. Weekend Outflow
                </p>
                <div className="space-y-2">
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span className="text-[var(--cl-text-secondary)]">Weekday (Mon–Fri)</span>
                      <span className="font-mono text-[var(--cl-text)]">
                        {summary.cadence.weekdayPct}% (
                        {formatCurrency(summary.cadence.weekdayAmount, displayCurrency)})
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-[var(--cl-bg-elevated)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--cl-ai)] rounded-full"
                        style={{ width: `${summary.cadence.weekdayPct}%` }}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span className="text-[var(--cl-text-secondary)]">Weekend (Sat–Sun)</span>
                      <span className="font-mono text-[var(--cl-text)]">
                        {summary.cadence.weekendPct}% (
                        {formatCurrency(summary.cadence.weekendAmount, displayCurrency)})
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-[var(--cl-bg-elevated)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--cl-primary)] rounded-full"
                        style={{ width: `${summary.cadence.weekendPct}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="pt-4 border-t border-[var(--cl-border)] space-y-3">
                <p className="text-xs font-semibold text-[var(--cl-text-secondary)]">
                  Fixed Commitments vs. Discretionary Outflow
                </p>
                <div className="space-y-2">
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span className="text-[var(--cl-text-secondary)]">
                        Fixed (Rent, Bills, Utilities, Insurance, Subscriptions)
                      </span>
                      <span className="font-mono text-[var(--cl-text)]">
                        {summary.essentialSplit.fixedPct}% (
                        {formatCurrency(summary.essentialSplit.fixedAmount, displayCurrency)})
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-[var(--cl-bg-elevated)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--cl-primary)] rounded-full"
                        style={{ width: `${summary.essentialSplit.fixedPct}%` }}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span className="text-[var(--cl-text-secondary)]">
                        Discretionary / Variable
                      </span>
                      <span className="font-mono text-[var(--cl-text)]">
                        {summary.essentialSplit.discretionaryPct}% (
                        {formatCurrency(summary.essentialSplit.discretionaryAmount, displayCurrency)})
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-[var(--cl-bg-elevated)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--cl-warning)] rounded-full"
                        style={{ width: `${summary.essentialSplit.discretionaryPct}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </FinancialCard>
          </div>
        </>
      )}
    </div>
  );
};
