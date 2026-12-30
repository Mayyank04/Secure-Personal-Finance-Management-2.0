import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Wallet,
  TrendingUp,
  TrendingDown,
  PiggyBank,
  ShieldCheck,
  ArrowRight,
  Calendar,
  Activity,
  Plus,
  RefreshCw,
  Info,
  Clock,
  Search,
  Landmark,
  Eye,
  EyeOff,
  SlidersHorizontal,
  Upload,
  Table2,
  BarChart3,
  RotateCcw,
  Target,
  AlertTriangle,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  AreaChart,
  Area,
} from 'recharts';
import { DashboardData } from '../../types';
import { api } from '../../lib/api';
import { formatCurrency, formatCompactCurrency, formatDate, truncateHash } from '../../lib/utils';
import { useAuth, type NavigationTab } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { MetricCardsGridSkeleton, ChartCardSkeleton, TableSkeleton } from '../common/Skeleton';
import {
  Button,
  ChartContainer,
  CurrencyValue,
  EmptyState,
  ErrorState,
  FinancialCard,
  MetricStatCard,
  StatusBadge,
} from '../ui';

type PeriodKey = 'LATEST' | '7D' | '30D' | '90D' | 'MTD' | 'YTD' | 'ALL' | 'CUSTOM';

const PERIOD_OPTIONS: Array<{ id: PeriodKey; label: string; short: string }> = [
  { id: 'LATEST', label: 'Active Month', short: 'Month' },
  { id: '7D', label: '7 Days', short: '7D' },
  { id: '30D', label: '30 Days', short: '30D' },
  { id: '90D', label: '90 Days', short: '90D' },
  { id: 'MTD', label: 'MTD', short: 'MTD' },
  { id: 'YTD', label: 'YTD', short: 'YTD' },
  { id: 'ALL', label: 'All Time', short: 'All' },
  { id: 'CUSTOM', label: 'Custom', short: 'Custom' },
];

const CHART_PALETTE = [
  '#38D9A9',
  '#818CF8',
  '#38BDF8',
  '#FBBF24',
  '#FB7185',
  '#2DD4BF',
  '#A78BFA',
  '#94A3B8',
];

function maskInsightCopy(text: string, isMasked: boolean): string {
  if (!isMasked) return text;
  return text.replace(/-?\b\d[\d,]*(?:\.\d{1,2})?\s*(?:INR|USD|EUR|GBP)\b/g, '••••••');
}

export const DashboardView: React.FC = () => {
  const {
    currency: profileCurrency,
    setActiveTab,
    setIsAddTxModalOpen,
    openVerifyModal,
    openExplainModal,
  } = useAuth();
  const { resolvedTheme, isPrivacyMasked, togglePrivacyMasked } = useTheme();

  const [data, setData] = useState<DashboardData | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Authoritative server filter state
  const [period, setPeriod] = useState<PeriodKey>('LATEST');
  const [customStart, setCustomStart] = useState<string>(() => {
    const now = new Date();
    return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;
  });
  const [customEnd, setCustomEnd] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [appliedCustomRange, setAppliedCustomRange] = useState<{
    startDate: string;
    endDate: string;
  } | null>(null);
  const [customDateError, setCustomDateError] = useState<string | null>(null);
  const [accountId, setAccountId] = useState<string>('ALL');

  // Accessible chart table-view toggle
  const [cashFlowDisplayMode, setCashFlowDisplayMode] = useState<'chart' | 'table'>('chart');

  // Recent transaction table filters
  const [txSearch, setTxSearch] = useState<string>('');
  const [txCategoryFilter, setTxCategoryFilter] = useState<string>('ALL');
  const [txTypeFilter, setTxTypeFilter] = useState<string>('ALL');
  const [txSortBy, setTxSortBy] = useState<'date' | 'amount'>('date');

  const fetchDashboardData = useCallback(
    async (isManualRefresh = false) => {
      try {
        if (isManualRefresh) {
          setIsRefreshing(true);
        } else {
          setIsLoading(true);
        }
        setError(null);
        const query: {
          period: string;
          startDate?: string;
          endDate?: string;
          accountId?: string;
        } = {
          period,
          accountId: accountId !== 'ALL' ? accountId : undefined,
        };
        if (period === 'CUSTOM' && appliedCustomRange) {
          query.startDate = appliedCustomRange.startDate;
          query.endDate = appliedCustomRange.endDate;
        }
        const res = await api.getDashboard(query);
        setData(res);
      } catch (err: unknown) {
        const msg =
          (err as { message?: string })?.message ||
          'Unable to load financial dashboard. Please check connectivity and try again.';
        setError(msg);
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [period, accountId, appliedCustomRange]
  );

  useEffect(() => {
    if (period === 'CUSTOM' && !appliedCustomRange) return;
    fetchDashboardData(false);
  }, [fetchDashboardData, profileCurrency, period, appliedCustomRange]);

  const handleApplyCustomRange = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customStart || !customEnd) {
      setCustomDateError('Select both start and end dates.');
      return;
    }
    if (customStart > customEnd) {
      setCustomDateError('Start date must be on or before end date.');
      return;
    }
    setCustomDateError(null);
    setAppliedCustomRange({ startDate: customStart, endDate: customEnd });
  };

  const handleResetFilters = () => {
    setPeriod('LATEST');
    setAccountId('ALL');
    setAppliedCustomRange(null);
    setCustomDateError(null);
    setTxSearch('');
    setTxCategoryFilter('ALL');
    setTxTypeFilter('ALL');
  };

  const displayCurrency = data?.currency || profileCurrency || 'INR';
  const hasActiveFilters =
    period !== 'LATEST' ||
    accountId !== 'ALL' ||
    txCategoryFilter !== 'ALL' ||
    txTypeFilter !== 'ALL' ||
    txSearch.trim() !== '';

  // Chart theming matched to active Dark/Light theme
  const chartColors = useMemo(() => {
    const isDark = resolvedTheme === 'dark';
    return {
      grid: isDark ? 'rgba(148, 163, 184, 0.12)' : '#E2E8F0',
      axis: isDark ? '#7D90A5' : '#5D6F85',
      tooltipBg: isDark ? '#141E26' : '#FFFFFF',
      tooltipBorder: isDark ? 'rgba(148, 163, 184, 0.28)' : '#DCE3EC',
      tooltipText: isDark ? '#F4F7FA' : '#0B121C',
      income: isDark ? '#38D9A9' : '#059669',
      expense: isDark ? '#FB7185' : '#E11D48',
      velocity: isDark ? '#818CF8' : '#4F46E5',
    };
  }, [resolvedTheme]);

  // Filtered recent transactions
  const filteredTransactions = useMemo(() => {
    if (!data?.recentTransactions) return [];
    let list = [...data.recentTransactions];

    if (txSearch.trim()) {
      const q = txSearch.toLowerCase();
      list = list.filter(
        (t) =>
          t.description.toLowerCase().includes(q) ||
          t.merchant.toLowerCase().includes(q) ||
          t.category.toLowerCase().includes(q)
      );
    }

    if (txCategoryFilter !== 'ALL') {
      list = list.filter((t) => t.category.toLowerCase() === txCategoryFilter.toLowerCase());
    }

    if (txTypeFilter !== 'ALL') {
      list = list.filter((t) => t.type === txTypeFilter);
    }

    list.sort((a, b) => {
      if (txSortBy === 'amount') {
        return b.amount - a.amount;
      }
      return String(b.date).localeCompare(String(a.date)) || b.amount - a.amount;
    });

    return list;
  }, [data?.recentTransactions, txSearch, txCategoryFilter, txTypeFilter, txSortBy]);

  const totalNetWorth = data?.totalNetWorth ?? data?.totalBalance ?? 0;
  const availableBalance = data?.availableBalance ?? data?.netLiquidBalance ?? data?.totalBalance ?? 0;
  const netSavings =
    data?.netSavings !== undefined
      ? data.netSavings
      : (data?.monthlyIncome ?? 0) - (data?.monthlyExpenses ?? 0);
  const savingsRate = data?.savingsRate ?? 0;
  const upcomingBillsTotal =
    data?.upcomingBillsTotal ??
    (data?.upcomingBills || []).reduce((sum, b) => sum + Number(b.amount || 0), 0);

  const isBrandNewUser =
    Boolean(data) &&
    (data?.accounts?.length ?? 0) === 0 &&
    !(data?.hasAnyTransactions ?? false) &&
    !data?.hasBudget;

  const cashFlowHasData = Boolean(
    data?.monthlyComparison?.some((m) => m.income > 0 || m.expenses > 0)
  );
  const velocityHasData = Boolean(data?.spendingTrend?.some((d) => d.amount > 0));
  const dailyMeanSpend = useMemo(() => {
    if (!data?.spendingTrend || data.spendingTrend.length === 0) return 0;
    const total = data.spendingTrend.reduce((s, d) => s + d.amount, 0);
    return total / data.spendingTrend.length;
  }, [data?.spendingTrend]);

  // Accessible screen-reader descriptions for visualizations
  const cashFlowSrDescription = useMemo(() => {
    if (!data?.monthlyComparison || !cashFlowHasData) {
      return 'No recorded income or expense cash flow across the last six months.';
    }
    if (isPrivacyMasked) {
      return 'Six-month income versus expense chart. Monetary figures are currently hidden in privacy mode.';
    }
    return data.monthlyComparison
      .map(
        (m) =>
          `${m.month}: income ${formatCurrency(m.income, displayCurrency)}, expenses ${formatCurrency(m.expenses, displayCurrency)}`
      )
      .join('; ');
  }, [data?.monthlyComparison, cashFlowHasData, isPrivacyMasked, displayCurrency]);

  const categorySrDescription = useMemo(() => {
    if (!data?.categoryDistribution || data.categoryDistribution.length === 0) {
      return 'No categorized expenses in the selected period.';
    }
    if (isPrivacyMasked) {
      return `Expenses across ${data.categoryDistribution.length} categories. Monetary figures are hidden in privacy mode.`;
    }
    return data.categoryDistribution
      .slice(0, 5)
      .map((c) => `${c.category}: ${c.percentage}% (${formatCurrency(c.amount, displayCurrency)})`)
      .join('; ');
  }, [data?.categoryDistribution, isPrivacyMasked, displayCurrency]);

  if (isLoading && !data) {
    return (
      <div
        className="space-y-6 pb-8"
        role="status"
        aria-busy="true"
        aria-label="Loading financial dashboard"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="h-6 w-48 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface-2)] animate-pulse" />
            <div className="h-3.5 w-72 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] animate-pulse" />
          </div>
          <div className="h-9 w-40 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface-2)] animate-pulse" />
        </div>
        <MetricCardsGridSkeleton count={6} />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2">
            <ChartCardSkeleton height="h-64" />
          </div>
          <ChartCardSkeleton height="h-64" />
        </div>
        <TableSkeleton rows={5} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-xl mx-auto my-12" data-testid="dashboard-error-state">
        <ErrorState
          title="Unable to load financial dashboard"
          description={error || 'The dashboard service did not return a valid ledger summary.'}
          onRetry={() => fetchDashboardData(true)}
        />
      </div>
    );
  }

  const budgetPct = data.hasBudget ? Math.round((data.budgetAdherenceRatio || 0) * 100) : 0;

  return (
    <div className="space-y-6 pb-8" data-testid="dashboard-view">
      {/* Header Row */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--cl-text)]">
              Financial Overview
            </h1>
            <StatusBadge tone="positive" data-testid="dashboard-period-badge">
              {data.filters?.periodLabel || 'Active Period'}
            </StatusBadge>
            <StatusBadge tone="neutral" data-testid="dashboard-currency-badge">
              {displayCurrency}
            </StatusBadge>
          </div>
          <p className="text-xs text-[var(--cl-text-muted)] mt-1">
            Reconciled from {data.reconciliation?.scopedAccountsCount ?? 0} active account(s) and{' '}
            {data.periodTransactionCount ?? data.recentTransactions.length} transaction(s) in range
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="secondary"
            size="sm"
            onClick={togglePrivacyMasked}
            leftIcon={
              isPrivacyMasked ? (
                <EyeOff className="w-3.5 h-3.5 text-[var(--cl-warning)]" />
              ) : (
                <Eye className="w-3.5 h-3.5" />
              )
            }
            aria-pressed={isPrivacyMasked}
            data-testid="dashboard-privacy-toggle"
          >
            {isPrivacyMasked ? 'Masked' : 'Privacy'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => fetchDashboardData(true)}
            disabled={isRefreshing}
            leftIcon={
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            }
            data-testid="dashboard-refresh-btn"
          >
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setActiveTab('transactions');
              setIsAddTxModalOpen(true);
            }}
            leftIcon={<Plus className="w-3.5 h-3.5" />}
            data-testid="dashboard-add-tx-btn"
          >
            Record Transaction
          </Button>
        </div>
      </div>

      {/* Filter Bar: Period Selector + Account Scope + Custom Dates */}
      <section
        aria-label="Dashboard filters"
        className="cl-card p-3.5 flex flex-col gap-3"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Date Period Pills */}
          <div
            role="group"
            aria-label="Date range filter"
            className="flex items-center gap-1 overflow-x-auto pb-1 lg:pb-0"
          >
            {PERIOD_OPTIONS.map((opt) => {
              const active = period === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setPeriod(opt.id);
                    if (opt.id !== 'CUSTOM') {
                      setCustomDateError(null);
                    }
                  }}
                  aria-pressed={active}
                  data-testid={`period-btn-${opt.id}`}
                  className={`px-2.5 py-1.5 rounded-[var(--cl-radius-sm)] text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--cl-primary)] text-[var(--cl-primary-fg)] font-semibold'
                      : 'text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]'
                  }`}
                >
                  <span className="hidden sm:inline">{opt.label}</span>
                  <span className="sm:hidden">{opt.short}</span>
                </button>
              );
            })}
          </div>

          {/* Account Filter + Reset */}
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-2 min-w-0 flex-1 sm:flex-none">
              <SlidersHorizontal
                className="w-3.5 h-3.5 text-[var(--cl-text-muted)] shrink-0"
                aria-hidden="true"
              />
              <select
                aria-label="Filter by account"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                data-testid="dashboard-account-filter"
                className="w-full sm:w-56 bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
              >
                <option value="ALL">
                  All Accounts ({data.accounts?.length ?? 0})
                </option>
                {(data.accounts || []).map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.currency})
                  </option>
                ))}
              </select>
            </div>

            {hasActiveFilters && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleResetFilters}
                leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                data-testid="dashboard-reset-filters-btn"
              >
                Reset
              </Button>
            )}
          </div>
        </div>

        {/* Custom Date Range Form */}
        {period === 'CUSTOM' && (
          <form
            onSubmit={handleApplyCustomRange}
            className="pt-3 border-t border-[var(--cl-border)] flex flex-wrap items-end gap-3"
          >
            <div>
              <label
                htmlFor="dash-start-date"
                className="block text-[11px] font-medium text-[var(--cl-text-secondary)] mb-1"
              >
                Start Date
              </label>
              <input
                id="dash-start-date"
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-sm)] px-2.5 py-1.5 text-xs font-mono text-[var(--cl-text)]"
              />
            </div>
            <div>
              <label
                htmlFor="dash-end-date"
                className="block text-[11px] font-medium text-[var(--cl-text-secondary)] mb-1"
              >
                End Date
              </label>
              <input
                id="dash-end-date"
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-sm)] px-2.5 py-1.5 text-xs font-mono text-[var(--cl-text)]"
              />
            </div>
            <Button type="submit" variant="primary" size="sm" data-testid="apply-custom-range-btn">
              Apply Range
            </Button>
            {customDateError && (
              <span role="alert" className="text-xs text-[var(--cl-expense)]">
                {customDateError}
              </span>
            )}
          </form>
        )}
      </section>

      {/* Multi-Currency Portfolio Disclosure (Shown only when user holds multiple currencies) */}
      {data.hasMultipleCurrencies && accountId === 'ALL' && data.accountsByCurrency && (
        <div
          role="region"
          aria-label="Multi-currency account breakdown"
          data-testid="multi-currency-strip"
          className="p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-info-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
        >
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <StatusBadge tone="info">Multi-Currency</StatusBadge>
              <span className="font-semibold text-[var(--cl-text)]">
                Balances held across {data.accountsByCurrency.length} currencies
              </span>
            </div>
            <p className="text-[11px] text-[var(--cl-text-muted)]">
              No synthetic FX conversion is assumed. Select an individual account above for single-currency totals.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {data.accountsByCurrency.map((bucket) => (
              <div
                key={bucket.currency}
                className="px-2.5 py-1.5 rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex items-center gap-2"
              >
                <span className="font-mono text-[11px] font-semibold text-[var(--cl-text-muted)]">
                  {bucket.currency} ({bucket.accountCount})
                </span>
                <CurrencyValue
                  amount={bucket.netBalance}
                  currency={bucket.currency}
                  className={`text-xs font-bold ${
                    bucket.netBalance < 0 ? 'text-[var(--cl-expense)]' : 'text-[var(--cl-text)]'
                  }`}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Brand-New Empty User Onboarding Guidance Banner */}
      {isBrandNewUser && (
        <div
          data-testid="dashboard-new-user-banner"
          className="p-5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-primary-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <StatusBadge tone="positive">Fresh Ledger</StatusBadge>
              <h2 className="text-sm font-semibold text-[var(--cl-text)]">
                Your workspace starts at zero with no fabricated data
              </h2>
            </div>
            <p className="text-xs text-[var(--cl-text-secondary)]">
              Add your first financial account, log a transaction, or import a bank CSV statement to populate charts and reconciliation metrics.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <Button
              variant="primary"
              size="sm"
              onClick={() => setActiveTab('accounts')}
              leftIcon={<Landmark className="w-3.5 h-3.5" />}
            >
              Add Account
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setActiveTab('import')}
              leftIcon={<Upload className="w-3.5 h-3.5" />}
            >
              Import CSV
            </Button>
          </div>
        </div>
      )}

      {/* Empty Period Alert (when user has activity overall, or picked an empty range) */}
      {!isBrandNewUser && data.isEmptyPeriod && (
        <div
          data-testid="dashboard-empty-period-banner"
          className="p-4 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-border-strong)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-center gap-2.5 text-[var(--cl-text-secondary)]">
            <Calendar className="w-4 h-4 text-[var(--cl-text-muted)] shrink-0" />
            <span>
              No transactions recorded between{' '}
              <span className="font-mono text-[var(--cl-text)]">{data.filters?.startDate}</span> and{' '}
              <span className="font-mono text-[var(--cl-text)]">{data.filters?.endDate}</span>
              {accountId !== 'ALL' ? ' for the selected account' : ''}.
            </span>
          </div>
          {hasActiveFilters && (
            <Button variant="secondary" size="sm" onClick={handleResetFilters}>
              Reset Filters
            </Button>
          )}
        </div>
      )}

      {/* Primary 6-Metric Reconciled Financial Overview Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        <MetricStatCard
          label="Total Net Worth"
          amount={totalNetWorth}
          currency={displayCurrency}
          accent={totalNetWorth < 0 ? 'expense' : 'primary'}
          icon={<Landmark className="w-4 h-4" />}
          deltaText={
            (data.totalLiabilities ?? 0) > 0
              ? isPrivacyMasked
                ? 'Liabilities masked'
                : `Debt ${formatCurrency(data.totalLiabilities ?? 0, displayCurrency)}`
              : 'Zero liabilities'
          }
          deltaTone={totalNetWorth < 0 ? 'negative' : (data.totalLiabilities ?? 0) > 0 ? 'warning' : 'positive'}
          helperText={
            isPrivacyMasked
              ? 'Assets hidden'
              : `Assets ${formatCurrency(data.totalAssets ?? 0, displayCurrency)}`
          }
          data-testid="kpi-net-worth"
        />

        <MetricStatCard
          label="Available Balance"
          amount={availableBalance}
          currency={displayCurrency}
          accent={availableBalance < 0 ? 'expense' : 'primary'}
          icon={<Wallet className="w-4 h-4" />}
          deltaText={availableBalance < 0 ? 'Overdrawn' : 'Reconciled'}
          deltaTone={availableBalance < 0 ? 'negative' : 'positive'}
          helperText={`${data.reconciliation?.scopedAccountsCount ?? 0} active account(s)`}
          data-testid="kpi-available-balance"
        />

        <MetricStatCard
          label="Period Income"
          amount={data.monthlyIncome}
          currency={displayCurrency}
          accent="primary"
          icon={<TrendingUp className="w-4 h-4" />}
          deltaText={data.filters?.periodLabel || 'Period'}
          deltaTone="neutral"
          helperText="Recorded inflows"
          data-testid="kpi-income"
        />

        <MetricStatCard
          label="Period Expenses"
          amount={data.monthlyExpenses}
          currency={displayCurrency}
          accent="expense"
          icon={<TrendingDown className="w-4 h-4" />}
          deltaText={`${data.periodTransactionCount ?? data.recentTransactions.length} tx`}
          deltaTone="neutral"
          helperText={`${data.categoryDistribution.length} ${data.categoryDistribution.length === 1 ? 'category' : 'categories'}`}
          data-testid="kpi-expenses"
        />

        <MetricStatCard
          label="Net Savings & Rate"
          formattedValue={
            isPrivacyMasked
              ? '••••••'
              : `${netSavings > 0 ? '+' : ''}${formatCurrency(netSavings, displayCurrency)}`
          }
          accent={netSavings < 0 ? 'expense' : 'primary'}
          icon={<PiggyBank className="w-4 h-4" />}
          deltaText={`${savingsRate}% rate`}
          deltaTone={savingsRate >= 20 ? 'positive' : savingsRate < 0 ? 'negative' : 'warning'}
          helperText={netSavings < 0 ? 'Expenses exceed income' : 'Income minus expenses'}
          data-testid="kpi-savings"
        />

        <button
          type="button"
          onClick={() => setActiveTab('bills')}
          className="text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cl-primary)] rounded-[var(--cl-radius-lg)] cursor-pointer"
        >
          <MetricStatCard
            label="Upcoming Bills"
            amount={upcomingBillsTotal}
            currency={displayCurrency}
            accent={(data.upcomingBills?.length ?? 0) > 0 ? 'warning' : 'neutral'}
            icon={<Clock className="w-4 h-4" />}
            deltaText={`${data.upcomingBills?.length ?? 0} unpaid`}
            deltaTone={(data.upcomingBills?.length ?? 0) > 0 ? 'warning' : 'neutral'}
            helperText="Open Bills →"
            className="h-full"
          />
        </button>
      </div>

      {/* Interactive Visualizations Row 1: Cash Flow Comparison & Category Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <ChartContainer
          title="Cash Flow Trajectory"
          subtitle="Six-month income, expenses, and net savings"
          accessibleDescription={cashFlowSrDescription}
          isEmpty={!cashFlowHasData}
          emptyTitle="No cash flow history yet"
          emptyDescription="Record income or expenses to generate six-month cash flow bars."
          className="lg:col-span-8"
          controls={
            <div className="flex items-center gap-2">
              <div
                role="group"
                aria-label="Cash flow display mode"
                className="inline-flex rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setCashFlowDisplayMode('chart')}
                  aria-pressed={cashFlowDisplayMode === 'chart'}
                  className={`px-2 py-1 rounded-[4px] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                    cashFlowDisplayMode === 'chart'
                      ? 'bg-[var(--cl-surface)] text-[var(--cl-text)]'
                      : 'text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]'
                  }`}
                >
                  <BarChart3 className="w-3 h-3" />
                  <span>Chart</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCashFlowDisplayMode('table')}
                  aria-pressed={cashFlowDisplayMode === 'table'}
                  data-testid="cashflow-table-toggle"
                  className={`px-2 py-1 rounded-[4px] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                    cashFlowDisplayMode === 'table'
                      ? 'bg-[var(--cl-surface)] text-[var(--cl-text)]'
                      : 'text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]'
                  }`}
                >
                  <Table2 className="w-3 h-3" />
                  <span>Table</span>
                </button>
              </div>
            </div>
          }
        >
          {cashFlowDisplayMode === 'table' ? (
            <div className="overflow-x-auto" data-testid="cashflow-accessible-table">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[var(--cl-border)] text-[11px] font-mono uppercase text-[var(--cl-text-muted)]">
                    <th className="py-2 pr-3">Month</th>
                    <th className="py-2 px-3 text-right">Income</th>
                    <th className="py-2 px-3 text-right">Expenses</th>
                    <th className="py-2 pl-3 text-right">Net Savings</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--cl-border)]">
                  {data.monthlyComparison.map((row) => (
                    <tr key={row.month}>
                      <td className="py-2.5 pr-3 font-medium text-[var(--cl-text)]">{row.month}</td>
                      <td className="py-2.5 px-3 text-right text-[var(--cl-primary)]">
                        <CurrencyValue amount={row.income} currency={displayCurrency} />
                      </td>
                      <td className="py-2.5 px-3 text-right text-[var(--cl-expense)]">
                        <CurrencyValue amount={row.expenses} currency={displayCurrency} />
                      </td>
                      <td
                        className={`py-2.5 pl-3 text-right font-semibold ${
                          row.savings < 0 ? 'text-[var(--cl-expense)]' : 'text-[var(--cl-text)]'
                        }`}
                      >
                        <CurrencyValue
                          amount={row.savings}
                          currency={displayCurrency}
                          showSign
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-4 text-[11px] text-[var(--cl-text-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-2.5 rounded-[2px]"
                    style={{ backgroundColor: chartColors.income }}
                  />
                  Income
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-2.5 rounded-[2px]"
                    style={{ backgroundColor: chartColors.expense }}
                  />
                  Expenses
                </span>
              </div>
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={data.monthlyComparison}
                    margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke={chartColors.grid}
                      vertical={false}
                    />
                    <XAxis
                      dataKey="month"
                      stroke={chartColors.axis}
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                    />
                    <YAxis
                      stroke={chartColors.axis}
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) =>
                        isPrivacyMasked ? '•••' : formatCompactCurrency(Number(v), displayCurrency)
                      }
                    />
                    <Tooltip
                      cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                      contentStyle={{
                        backgroundColor: chartColors.tooltipBg,
                        borderColor: chartColors.tooltipBorder,
                        borderRadius: '10px',
                        fontSize: '12px',
                        color: chartColors.tooltipText,
                      }}
                      formatter={(value: unknown, name: unknown) => [
                        isPrivacyMasked
                          ? '••••••'
                          : formatCurrency(Number(value), displayCurrency),
                        String(name) === 'income' ? 'Income' : 'Expenses',
                      ]}
                    />
                    <Bar
                      dataKey="income"
                      fill={chartColors.income}
                      radius={[4, 4, 0, 0]}
                      maxBarSize={32}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="expenses"
                      fill={chartColors.expense}
                      radius={[4, 4, 0, 0]}
                      maxBarSize={32}
                      isAnimationActive={false}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </ChartContainer>

        {/* Category Breakdown */}
        <ChartContainer
          title="Category Breakdown"
          subtitle="Click a category to filter recent transactions"
          accessibleDescription={categorySrDescription}
          isEmpty={data.categoryDistribution.length === 0}
          emptyTitle="No expenses in period"
          emptyDescription="Categorized expense slices appear here once spending is recorded in the selected range."
          className="lg:col-span-4"
        >
          <div className="space-y-4">
            <div className="h-44 w-full relative">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={data.categoryDistribution}
                    dataKey="amount"
                    nameKey="category"
                    cx="50%"
                    cy="50%"
                    innerRadius={48}
                    outerRadius={72}
                    paddingAngle={2}
                    stroke="none"
                    isAnimationActive={false}
                  >
                    {data.categoryDistribution.map((entry, idx) => (
                      <Cell
                        key={entry.category}
                        fill={CHART_PALETTE[idx % CHART_PALETTE.length]}
                        opacity={
                          txCategoryFilter === 'ALL' || txCategoryFilter === entry.category
                            ? 1
                            : 0.35
                        }
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: chartColors.tooltipBg,
                      borderColor: chartColors.tooltipBorder,
                      borderRadius: '10px',
                      fontSize: '12px',
                      color: chartColors.tooltipText,
                    }}
                    formatter={(value: unknown) => [
                      isPrivacyMasked
                        ? '••••••'
                        : formatCurrency(Number(value), displayCurrency),
                      'Spent',
                    ]}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="text-[10px] font-mono uppercase text-[var(--cl-text-muted)]">
                  Outflow
                </span>
                <CurrencyValue
                  amount={data.monthlyExpenses}
                  currency={displayCurrency}
                  className="text-xs font-bold text-[var(--cl-text)]"
                />
              </div>
            </div>

            <div className="space-y-1 max-h-44 overflow-y-auto pr-1">
              {data.categoryDistribution.map((cat, idx) => {
                const selected = txCategoryFilter === cat.category;
                return (
                  <button
                    key={cat.category}
                    type="button"
                    onClick={() =>
                      setTxCategoryFilter((prev) =>
                        prev === cat.category ? 'ALL' : cat.category
                      )
                    }
                    aria-pressed={selected}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-[var(--cl-radius-sm)] text-xs transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)]'
                        : 'hover:bg-[var(--cl-surface-2)] border border-transparent'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: CHART_PALETTE[idx % CHART_PALETTE.length] }}
                      />
                      <span className="font-medium text-[var(--cl-text)] truncate">
                        {cat.category}
                      </span>
                    </span>
                    <span className="flex items-center gap-2 font-mono tabular-nums shrink-0">
                      <span className="text-[11px] text-[var(--cl-text-muted)]">
                        {cat.percentage}%
                      </span>
                      <CurrencyValue
                        amount={cat.amount}
                        currency={displayCurrency}
                        className="font-semibold text-[var(--cl-text)]"
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </ChartContainer>
      </div>

      {/* Row 2: Budget Progress, Upcoming Bills & Savings Goals */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Budget Progress */}
        <FinancialCard
          title="Budget Progress"
          subtitle={data.hasBudget ? `Target period: ${data.budgetMonth}` : 'Monthly spending limit'}
          action={
            <button
              type="button"
              onClick={() => setActiveTab('budgets')}
              className="text-xs font-semibold text-[var(--cl-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Manage</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          }
        >
          {!data.hasBudget ? (
            <EmptyState
              title="No budget configured"
              description="Create a monthly spending limit for this period to track adherence automatically."
              actionLabel="Configure Budget"
              onAction={() => setActiveTab('budgets')}
            />
          ) : (
            <div className="space-y-4" data-testid="dashboard-budget-card">
              <div className="flex items-baseline justify-between gap-2">
                <div>
                  <p className="text-[11px] font-mono uppercase text-[var(--cl-text-muted)]">
                    Spent of Limit
                  </p>
                  <div className="flex items-baseline gap-1.5 mt-1">
                    <CurrencyValue
                      amount={data.budgetSpent ?? data.monthlyExpenses}
                      currency={displayCurrency}
                      className="text-lg font-bold text-[var(--cl-text)]"
                    />
                    <span className="text-xs text-[var(--cl-text-muted)]">/</span>
                    <CurrencyValue
                      amount={data.totalBudget}
                      currency={displayCurrency}
                      className="text-xs text-[var(--cl-text-secondary)]"
                    />
                  </div>
                </div>
                <StatusBadge
                  tone={budgetPct >= 100 ? 'negative' : budgetPct >= 80 ? 'warning' : 'positive'}
                >
                  {budgetPct}% used
                </StatusBadge>
              </div>

              <div
                role="progressbar"
                aria-valuenow={Math.min(100, budgetPct)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Monthly budget utilization"
                className="w-full h-2 rounded-full bg-[var(--cl-bg-elevated)] overflow-hidden"
              >
                <div
                  className={`h-full rounded-full transition-all ${
                    budgetPct >= 100
                      ? 'bg-[var(--cl-expense)]'
                      : budgetPct >= 80
                        ? 'bg-[var(--cl-warning)]'
                        : 'bg-[var(--cl-primary)]'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, budgetPct))}%` }}
                />
              </div>

              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--cl-text-muted)]">
                  {(data.budgetOverspend ?? 0) > 0 ? 'Over budget by' : 'Remaining headroom'}
                </span>
                <CurrencyValue
                  amount={
                    (data.budgetOverspend ?? 0) > 0
                      ? -(data.budgetOverspend ?? 0)
                      : data.budgetRemaining
                  }
                  currency={displayCurrency}
                  className={`font-semibold ${
                    (data.budgetOverspend ?? 0) > 0
                      ? 'text-[var(--cl-expense)]'
                      : 'text-[var(--cl-primary)]'
                  }`}
                />
              </div>

              {data.budgetCategories && data.budgetCategories.length > 0 && (
                <div className="pt-3 border-t border-[var(--cl-border)] space-y-2">
                  {data.budgetCategories.slice(0, 3).map((cat) => (
                    <div key={cat.category} className="space-y-1 text-xs">
                      <div className="flex justify-between">
                        <span className="text-[var(--cl-text-secondary)]">{cat.category}</span>
                        <span className="font-mono text-[11px] text-[var(--cl-text-muted)]">
                          {cat.utilizationPct}%
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-[var(--cl-bg-elevated)] overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            cat.utilizationPct >= 100
                              ? 'bg-[var(--cl-expense)]'
                              : 'bg-[var(--cl-primary)]'
                          }`}
                          style={{ width: `${Math.min(100, cat.utilizationPct)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </FinancialCard>

        {/* Upcoming Bills */}
        <FinancialCard
          title="Upcoming Bills"
          subtitle="Scheduled unpaid obligations"
          action={
            <button
              type="button"
              onClick={() => setActiveTab('bills')}
              className="text-xs font-semibold text-[var(--cl-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <span>All Bills</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          }
        >
          {!data.upcomingBills || data.upcomingBills.length === 0 ? (
            <EmptyState
              title="No upcoming unpaid bills"
              description="Track recurring rent, utilities, or card statements to prevent missed payments."
              actionLabel="Add Bill Reminder"
              onAction={() => setActiveTab('bills')}
            />
          ) : (
            <div className="space-y-2.5">
              {data.upcomingBills.slice(0, 4).map((bill) => (
                <div
                  key={bill.id}
                  className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[var(--cl-text)] truncate">
                      {bill.name}
                    </p>
                    <p className="text-[11px] font-mono text-[var(--cl-text-muted)]">
                      Due {formatDate(bill.dueDate)}
                    </p>
                  </div>
                  <div className="text-right shrink-0 space-y-1">
                    <CurrencyValue
                      amount={bill.amount}
                      currency={displayCurrency}
                      className="text-xs font-bold text-[var(--cl-text)] block"
                    />
                    <StatusBadge
                      tone={
                        bill.status === 'OVERDUE'
                          ? 'negative'
                          : bill.status === 'DUE_SOON'
                            ? 'warning'
                            : 'neutral'
                      }
                    >
                      {bill.status.replace('_', ' ')}
                    </StatusBadge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </FinancialCard>

        {/* Savings Goals */}
        <FinancialCard
          title="Savings Goals"
          subtitle="Dedicated reserve progress"
          action={
            <button
              type="button"
              onClick={() => setActiveTab('goals')}
              className="text-xs font-semibold text-[var(--cl-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Goals</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          }
        >
          {!data.savingsGoals || data.savingsGoals.length === 0 ? (
            <EmptyState
              icon={<Target className="w-5 h-5" />}
              title="No savings goals yet"
              description="Create a target reserve for emergencies, travel, or equipment."
              actionLabel="Create Goal"
              onAction={() => setActiveTab('goals')}
            />
          ) : (
            <div className="space-y-3">
              {data.savingsGoals.slice(0, 3).map((goal) => {
                const pct =
                  goal.targetAmount > 0
                    ? Math.min(100, Math.round((goal.currentAmount / goal.targetAmount) * 100))
                    : 0;
                return (
                  <div
                    key={goal.id}
                    className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[var(--cl-text)] truncate">
                        {goal.title}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--cl-primary)] shrink-0">
                        {pct}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-[var(--cl-surface)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--cl-primary)]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-mono text-[var(--cl-text-muted)]">
                      <CurrencyValue amount={goal.currentAmount} currency={displayCurrency} />
                      <span>
                        of <CurrencyValue amount={goal.targetAmount} currency={displayCurrency} />
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </FinancialCard>
      </div>

      {/* Row 3: Daily Spending Velocity + Grounded Insights & Health Indicator */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <ChartContainer
          title="Daily Outflow Velocity"
          subtitle={`Daily spend cadence across ${data.filters?.periodLabel || 'selected range'}`}
          accessibleDescription={
            velocityHasData
              ? `Daily expense chart across ${data.spendingTrend.length} days.`
              : 'No daily expenses recorded in this period.'
          }
          isEmpty={!velocityHasData}
          emptyTitle="No daily outflows in period"
          emptyDescription="Expense transactions inside the selected date window plot here day by day."
          className="lg:col-span-7"
          controls={
            velocityHasData ? (
              <StatusBadge tone="neutral">
                Mean:{' '}
                {isPrivacyMasked
                  ? '••••'
                  : `${formatCurrency(Math.round(dailyMeanSpend), displayCurrency)}/day`}
              </StatusBadge>
            ) : undefined
          }
        >
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={data.spendingTrend}
                margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="clVelocityFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={chartColors.velocity} stopOpacity={0.28} />
                    <stop offset="95%" stopColor={chartColors.velocity} stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} vertical={false} />
                <XAxis
                  dataKey="date"
                  stroke={chartColors.axis}
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  stroke={chartColors.axis}
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) =>
                    isPrivacyMasked ? '•••' : formatCompactCurrency(Number(v), displayCurrency)
                  }
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: chartColors.tooltipBg,
                    borderColor: chartColors.tooltipBorder,
                    borderRadius: '10px',
                    fontSize: '12px',
                    color: chartColors.tooltipText,
                  }}
                  formatter={(value: unknown) => [
                    isPrivacyMasked
                      ? '••••••'
                      : formatCurrency(Number(value), displayCurrency),
                    'Daily Spend',
                  ]}
                />
                <Area
                  type="monotone"
                  dataKey="amount"
                  stroke={chartColors.velocity}
                  strokeWidth={2}
                  fillOpacity={1}
                  fill="url(#clVelocityFill)"
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </ChartContainer>

        {/* Financial Insights & Health */}
        <FinancialCard
          title="Financial Insights"
          subtitle="Computed strictly from your ledger records"
          className="lg:col-span-5"
          action={
            data.financialHealth.hasData !== false && data.financialHealth.status !== 'NO_DATA' ? (
              <button
                type="button"
                onClick={() =>
                  openExplainModal({
                    title: 'Financial Health Indicator Methodology',
                    explanation: data.financialHealth.summary,
                    signals: data.financialHealth.components.map(
                      (c) => `${c.label}: ${c.score}/${c.max} — ${c.note}`
                    ),
                    action:
                      'Health scores are informational indicators based strictly on recorded accounts, budgets, transactions, and loans.',
                  })
                }
                aria-label={`Financial health score ${data.financialHealth.score}/100 — inspect calculation methodology`}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-xs font-mono font-semibold text-[var(--cl-primary)] hover:border-[var(--cl-primary-border)] cursor-pointer"
              >
                <Activity className="w-3.5 h-3.5" />
                <span>{data.financialHealth.score}/100</span>
                <Info className="w-3 h-3 text-[var(--cl-text-muted)]" />
              </button>
            ) : (
              <StatusBadge tone="neutral">No Score Yet</StatusBadge>
            )
          }
        >
          {!data.insights || data.insights.length === 0 ? (
            <EmptyState
              title="No insights yet"
              description="Insights appear automatically once you add accounts, record spending, or configure a budget."
              actionLabel="Open AI Assistant"
              onAction={() => setActiveTab('assistant')}
            />
          ) : (
            <div className="space-y-2.5">
              {data.insights.slice(0, 4).map((insight) => {
                const tone =
                  insight.severity === 'ALERT'
                    ? 'negative'
                    : insight.severity === 'WARNING'
                      ? 'warning'
                      : insight.severity === 'SUCCESS'
                        ? 'positive'
                        : 'info';
                return (
                  <div
                    key={insight.id}
                    className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--cl-text)] flex items-center gap-1.5">
                        {insight.severity === 'ALERT' && (
                          <AlertTriangle className="w-3.5 h-3.5 text-[var(--cl-expense)] shrink-0" />
                        )}
                        {insight.title}
                      </span>
                      <StatusBadge tone={tone}>{insight.severity}</StatusBadge>
                    </div>
                    <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">
                      {maskInsightCopy(insight.message, isPrivacyMasked)}
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveTab(insight.targetTab as NavigationTab)}
                      className="text-[11px] font-semibold text-[var(--cl-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>{insight.actionLabel}</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </FinancialCard>
      </div>

      {/* Row 4: Recent Transactions with Live Filtering & SHA-256 Verification */}
      <FinancialCard
        title="Recent Transactions"
        subtitle={`Showing ${filteredTransactions.length} of ${data.recentTransactions.length} recent records in ${data.filters?.periodLabel || 'period'}`}
        action={
          <button
            type="button"
            onClick={() => setActiveTab('transactions')}
            className="text-xs font-semibold text-[var(--cl-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <span>Open Full Ledger</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        }
      >
        <div className="space-y-4">
          {/* Local Table Filter Row */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
            <div className="relative sm:col-span-5">
              <Search className="w-3.5 h-3.5 text-[var(--cl-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                aria-label="Filter recent transactions"
                value={txSearch}
                onChange={(e) => setTxSearch(e.target.value)}
                placeholder="Search merchant, description, or category..."
                className="w-full bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-sm)] pl-8 pr-3 py-1.5 text-xs text-[var(--cl-text)] placeholder:text-[var(--cl-text-muted)] focus:outline-none focus:border-[var(--cl-primary)]"
              />
            </div>
            <div className="sm:col-span-3">
              <select
                aria-label="Filter transactions by category"
                value={txCategoryFilter}
                onChange={(e) => setTxCategoryFilter(e.target.value)}
                className="w-full bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
              >
                <option value="ALL">All Categories</option>
                {data.categoryDistribution.map((c) => (
                  <option key={c.category} value={c.category}>
                    {c.category}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <select
                aria-label="Filter transactions by type"
                value={txTypeFilter}
                onChange={(e) => setTxTypeFilter(e.target.value)}
                className="w-full bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
              >
                <option value="ALL">All Types</option>
                <option value="EXPENSE">Expenses</option>
                <option value="INCOME">Income</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <select
                aria-label="Sort recent transactions"
                value={txSortBy}
                onChange={(e) => setTxSortBy(e.target.value as 'date' | 'amount')}
                className="w-full bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
              >
                <option value="date">Newest First</option>
                <option value="amount">Largest Amount</option>
              </select>
            </div>
          </div>

          {filteredTransactions.length === 0 ? (
            <EmptyState
              title={
                data.recentTransactions.length === 0
                  ? 'No transactions in this period'
                  : 'No matching transactions'
              }
              description={
                data.recentTransactions.length === 0
                  ? 'Record your first income or expense, or widen your selected date range.'
                  : 'Clear or adjust your search and category filters to view transactions.'
              }
              actionLabel={
                data.recentTransactions.length === 0
                  ? 'Record Transaction'
                  : 'Clear Table Filters'
              }
              onAction={() => {
                if (data.recentTransactions.length === 0) {
                  setActiveTab('transactions');
                  setIsAddTxModalOpen(true);
                } else {
                  setTxSearch('');
                  setTxCategoryFilter('ALL');
                  setTxTypeFilter('ALL');
                }
              }}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[var(--cl-border)] text-[11px] font-mono uppercase tracking-wider text-[var(--cl-text-muted)]">
                    <th className="py-2.5 pr-3">Date</th>
                    <th className="py-2.5 px-3">Description</th>
                    <th className="py-2.5 px-3">Category</th>
                    <th className="py-2.5 px-3 hidden md:table-cell">SHA-256 Digest</th>
                    <th className="py-2.5 px-3 text-right">Amount</th>
                    <th className="py-2.5 pl-3 text-right">Audit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--cl-border)]">
                  {filteredTransactions.slice(0, 10).map((tx) => (
                    <tr
                      key={tx.id}
                      className="hover:bg-[var(--cl-surface-2)] transition-colors"
                    >
                      <td className="py-3 pr-3 font-mono tabular-nums text-[var(--cl-text-muted)] whitespace-nowrap">
                        {formatDate(tx.date)}
                      </td>
                      <td className="py-3 px-3 min-w-[160px]">
                        <p className="font-semibold text-[var(--cl-text)] truncate max-w-[240px]">
                          {tx.description}
                        </p>
                        <p className="text-[11px] text-[var(--cl-text-muted)] truncate max-w-[240px]">
                          {tx.merchant} · {tx.paymentMethod}
                        </p>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <StatusBadge tone="neutral" mono={false}>
                          {tx.category}
                        </StatusBadge>
                      </td>
                      <td className="py-3 px-3 hidden md:table-cell font-mono text-[11px] text-[var(--cl-text-muted)] whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--cl-primary)]" />
                          <span>{truncateHash(tx.blockchainHash, 6, 4)}</span>
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap font-semibold">
                        <CurrencyValue
                          amount={tx.type === 'INCOME' ? tx.amount : -tx.amount}
                          currency={displayCurrency}
                          showSign
                          className={
                            tx.type === 'INCOME'
                              ? 'text-[var(--cl-primary)]'
                              : 'text-[var(--cl-text)]'
                          }
                        />
                      </td>
                      <td className="py-3 pl-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openVerifyModal(tx)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] hover:bg-[var(--cl-primary-subtle)] border border-[var(--cl-border)] hover:border-[var(--cl-primary-border)] text-[11px] font-medium text-[var(--cl-text-secondary)] hover:text-[var(--cl-primary)] transition-colors cursor-pointer"
                        >
                          <ShieldCheck className="w-3 h-3" />
                          <span>Verify</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </FinancialCard>
    </div>
  );
};
