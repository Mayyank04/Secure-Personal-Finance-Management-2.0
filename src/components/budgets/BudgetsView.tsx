import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Sliders,
  Plus,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  TrendingUp,
  RefreshCw,
  X,
  Info,
  PiggyBank,
  Calendar,
} from 'lucide-react';
import { Budget, TransactionCategory } from '../../types';
import { api } from '../../lib/api';
import { formatCurrency } from '../../lib/utils';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { MetricCardsGridSkeleton } from '../common/Skeleton';
import {
  Button,
  CurrencyValue,
  EmptyState,
  ErrorState,
  FinancialCard,
  MetricStatCard,
  StatusBadge,
  type BadgeTone,
} from '../ui';

const BUDGETABLE_CATEGORIES: TransactionCategory[] = [
  'Rent',
  'Groceries',
  'Food',
  'Utilities',
  'Transport',
  'Shopping',
  'Subscriptions',
  'Healthcare',
  'Entertainment',
  'Travel',
  'Education',
  'Insurance',
  'Bills',
  'Other',
];

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return monthKey;
  const d = new Date(Date.UTC(y, m - 1, 1));
  return d.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function statusMeta(status: Budget['status']): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'EXCEEDED':
      return { label: 'Exceeded', tone: 'negative' };
    case 'CRITICAL':
      return { label: 'Near Limit', tone: 'warning' };
    case 'CAUTION':
      return { label: 'Watch', tone: 'warning' };
    case 'ZERO_BUDGET':
      return { label: 'Zero Cap', tone: 'neutral' };
    default:
      return { label: 'On Track', tone: 'positive' };
  }
}

export const BudgetsView: React.FC = () => {
  const { currency } = useAuth();
  const { pushToast } = useTheme();

  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [selectedBudgetId, setSelectedBudgetId] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Create / Edit modal state
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [editingBudget, setEditingBudget] = useState<Budget | null>(null);
  const [monthInput, setMonthInput] = useState<string>(new Date().toISOString().slice(0, 7));
  const [totalBudgetInput, setTotalBudgetInput] = useState<string>('');
  const [rolloverEnabled, setRolloverEnabled] = useState<boolean>(true);
  const [normalThreshold, setNormalThreshold] = useState<string>('80');
  const [highThreshold, setHighThreshold] = useState<string>('90');
  const [categoryRows, setCategoryRows] = useState<
    Array<{ category: TransactionCategory; allocatedAmount: string }>
  >([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>('');

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<Budget | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  const loadBudgets = useCallback(async () => {
    try {
      setIsLoading(true);
      setLoadError(null);
      const res = await api.getBudgets();
      const list = res.budgets || [];
      setBudgets(list);
      setSelectedBudgetId((prev) => {
        if (prev && list.some((b) => b.id === prev)) return prev;
        return list[0]?.id || '';
      });
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load monthly budgets.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBudgets();
  }, [loadBudgets, currency]);

  useEffect(() => {
    if (!isModalOpen && !deleteTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsModalOpen(false);
        setDeleteTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isModalOpen, deleteTarget]);

  const activeBudget = useMemo(
    () => budgets.find((b) => b.id === selectedBudgetId) || budgets[0] || null,
    [budgets, selectedBudgetId]
  );

  const openCreateModal = () => {
    setEditingBudget(null);
    setFormError(null);
    setIdempotencyKey(makeIdempotencyKey('budget-create'));
    setMonthInput(new Date().toISOString().slice(0, 7));
    setTotalBudgetInput('');
    setRolloverEnabled(true);
    setNormalThreshold('80');
    setHighThreshold('90');
    setCategoryRows([
      { category: 'Groceries', allocatedAmount: '' },
      { category: 'Food', allocatedAmount: '' },
      { category: 'Utilities', allocatedAmount: '' },
      { category: 'Transport', allocatedAmount: '' },
    ]);
    setIsModalOpen(true);
  };

  const openEditModal = (budget: Budget) => {
    setEditingBudget(budget);
    setFormError(null);
    setIdempotencyKey('');
    setMonthInput(budget.month);
    setTotalBudgetInput(String(budget.totalBudget));
    setRolloverEnabled(Boolean(budget.rolloverEnabled));
    setNormalThreshold(String(budget.alertThresholds?.normal ?? 80));
    setHighThreshold(String(budget.alertThresholds?.high ?? 90));
    const existingRows = (budget.categoryBudgets || []).map((cb) => ({
      category: cb.category,
      allocatedAmount: String(cb.allocatedAmount ?? cb.allocated ?? 0),
    }));
    setCategoryRows(
      existingRows.length > 0 ? existingRows : [{ category: 'Groceries', allocatedAmount: '0' }]
    );
    setIsModalOpen(true);
  };

  const handleAddCategoryRow = () => {
    const used = new Set(categoryRows.map((r) => r.category));
    const nextCat = BUDGETABLE_CATEGORIES.find((c) => !used.has(c)) || 'Other';
    setCategoryRows((prev) => [...prev, { category: nextCat, allocatedAmount: '' }]);
  };

  const handleSaveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const parsedTotal = Number(totalBudgetInput);
    if (!Number.isFinite(parsedTotal) || parsedTotal < 0) {
      setFormError('Total monthly budget must be zero or a positive number.');
      return;
    }

    const normal = Number(normalThreshold);
    const high = Number(highThreshold);
    if (
      !Number.isFinite(normal) ||
      !Number.isFinite(high) ||
      normal <= 0 ||
      high <= normal ||
      high > 100
    ) {
      setFormError('Alert thresholds must satisfy 0 < Caution < Critical <= 100.');
      return;
    }

    const normalizedCategories = categoryRows
      .filter((r) => r.category && r.allocatedAmount.trim() !== '')
      .map((r) => ({
        category: r.category,
        allocatedAmount: Math.max(0, Number(r.allocatedAmount) || 0),
      }));

    try {
      setIsSaving(true);
      if (editingBudget) {
        const res = await api.updateBudget(editingBudget.id, {
          month: monthInput,
          totalBudget: parsedTotal,
          rolloverEnabled,
          alertThresholds: { normal, high, exceeded: 100 },
          categoryBudgets: normalizedCategories as Budget['categoryBudgets'],
        });
        setSelectedBudgetId(res.budget.id);
        pushToast({ title: `Updated ${formatMonthLabel(monthInput)} budget.`, variant: 'success' });
      } else {
        const res = await api.createBudget(
          {
            month: monthInput,
            totalBudget: parsedTotal,
            rolloverEnabled,
            alertThresholds: { normal, high, exceeded: 100 },
            categoryBudgets: normalizedCategories as Budget['categoryBudgets'],
          },
          idempotencyKey
        );
        setSelectedBudgetId(res.budget.id);
        pushToast({ title: `Created ${formatMonthLabel(monthInput)} budget.`, variant: 'success' });
      }
      setIsModalOpen(false);
      await loadBudgets();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Unable to save budget.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      await api.deleteBudget(deleteTarget.id);
      setDeleteTarget(null);
      pushToast({
        title: `Removed ${formatMonthLabel(deleteTarget.month)} budget.`,
        variant: 'success',
      });
      await loadBudgets();
    } catch (err: unknown) {
      pushToast({
        title: err instanceof Error ? err.message : 'Failed to delete budget.',
        variant: 'error',
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const inputClass =
    'w-full rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-3 py-2 text-xs text-[var(--cl-text)] placeholder:text-[var(--cl-text-muted)] focus:border-[var(--cl-primary)] focus:outline-none';

  const displayCurrency = activeBudget?.currency || currency;

  if (isLoading) {
    return (
      <div className="space-y-5 pb-12" data-testid="budgets-view">
        <MetricCardsGridSkeleton count={3} />
        <MetricCardsGridSkeleton count={4} />
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-12" data-testid="budgets-view">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-[var(--cl-text)]">
              Monthly Budgets &amp; Spending Limits
            </h1>
            <StatusBadge tone="info">Transaction-Derived</StatusBadge>
          </div>
          <p className="mt-0.5 text-xs text-[var(--cl-text-secondary)]">
            Computed directly from eligible expenses minus refunds; internal transfers and
            adjustments are excluded.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {budgets.length > 0 && (
            <select
              aria-label="Select budget month"
              value={activeBudget?.id || ''}
              onChange={(e) => setSelectedBudgetId(e.target.value)}
              className="rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-3 py-2 text-xs font-medium text-[var(--cl-text)] focus:border-[var(--cl-primary)] focus:outline-none"
              data-testid="budget-month-select"
            >
              {budgets.map((b) => (
                <option key={b.id} value={b.id}>
                  {formatMonthLabel(b.month)} ({b.month})
                </option>
              ))}
            </select>
          )}
          {activeBudget && (
            <>
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<Sliders className="h-3.5 w-3.5" />}
                onClick={() => openEditModal(activeBudget)}
                data-testid="edit-budget-btn"
              >
                Edit Period
              </Button>
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                onClick={() => setDeleteTarget(activeBudget)}
                data-testid="delete-budget-btn"
              >
                Delete
              </Button>
            </>
          )}
          <Button
            variant="primary"
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={openCreateModal}
            data-testid="create-budget-btn"
          >
            New Monthly Budget
          </Button>
        </div>
      </div>

      {loadError ? (
        <ErrorState title="Unable to load budgets" description={loadError} onRetry={loadBudgets} />
      ) : !activeBudget ? (
        <FinancialCard padding="lg">
          <EmptyState
            icon={<PiggyBank className="h-7 w-7" />}
            title="No monthly budgets configured yet"
            description="Create a budget for the current month with category limits, threshold alerts, and optional prior-month rollover."
            actionLabel="Create Monthly Budget"
            onAction={openCreateModal}
          />
        </FinancialCard>
      ) : (
        <>
          {/* Actionable Overspending & Threshold Alerts */}
          {(activeBudget.alerts || []).length > 0 && (
            <div
              role="status"
              data-testid="budget-alerts-banner"
              className="space-y-2 rounded-[var(--cl-radius-lg)] border border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] p-4 text-xs"
            >
              <div className="flex items-center gap-2 font-semibold text-[var(--cl-expense)]">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  {activeBudget.alerts!.length} Budget Threshold{' '}
                  {activeBudget.alerts!.length === 1 ? 'Alert' : 'Alerts'} for{' '}
                  {formatMonthLabel(activeBudget.month)}
                </span>
              </div>
              <ul className="space-y-1 pl-6 text-[var(--cl-text)] list-disc">
                {activeBudget.alerts!.map((a, idx) => (
                  <li key={`${a.scope}-${a.category || 'all'}-${idx}`}>{a.message}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Multi-Currency Exclusion Disclosure */}
          {activeBudget.excludedForeignCurrency &&
            activeBudget.excludedForeignCurrency.count > 0 && (
              <div
                data-testid="budget-fx-disclosure"
                className="flex items-start gap-2.5 rounded-[var(--cl-radius-md)] border border-[var(--cl-info-border)] bg-[var(--cl-info-subtle)] px-4 py-3 text-xs text-[var(--cl-text)]"
              >
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cl-info)]" />
                <div>
                  <strong>Multi-currency separation:</strong>{' '}
                  {activeBudget.excludedForeignCurrency.count} foreign-currency{' '}
                  {activeBudget.excludedForeignCurrency.count === 1
                    ? 'transaction'
                    : 'transactions'}{' '}
                  ({activeBudget.excludedForeignCurrency.currencies.join(', ')})
                  {activeBudget.excludedForeignCurrency.count === 1 ? ' is' : ' are'} excluded from
                  this {displayCurrency} budget cap rather than summed at fabricated 1:1 exchange
                  rates.
                </div>
              </div>
            )}

          {/* Category Over-Allocation Warning */}
          {activeBudget.isAllocationOverCap && (
            <div className="flex items-start gap-2.5 rounded-[var(--cl-radius-md)] border border-[var(--cl-warning-border)] bg-[var(--cl-warning-subtle)] px-4 py-3 text-xs text-[var(--cl-text)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cl-warning)]" />
              <div>
                <strong>Category allocations exceed monthly cap:</strong> Sum of category targets (
                <CurrencyValue
                  amount={activeBudget.allocationTotal || 0}
                  currency={displayCurrency}
                />
                ) exceeds effective monthly limit (
                <CurrencyValue
                  amount={activeBudget.effectiveBudget || 0}
                  currency={displayCurrency}
                />
                ).
              </div>
            </div>
          )}

          {/* Top KPI Strip */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricStatCard
              data-testid="budget-kpi-spent"
              label="Net Period Spending"
              amount={activeBudget.spentAmount || 0}
              currency={displayCurrency}
              deltaText={`${activeBudget.progressPercent || 0}% of cap`}
              deltaTone={statusMeta(activeBudget.status).tone}
              helperText="Expenses minus refunds"
              accent={activeBudget.status === 'EXCEEDED' ? 'expense' : 'primary'}
            />
            <MetricStatCard
              data-testid="budget-kpi-effective"
              label="Effective Monthly Cap"
              amount={activeBudget.effectiveBudget ?? activeBudget.totalBudget}
              currency={displayCurrency}
              deltaText={
                activeBudget.rolloverEnabled && (activeBudget.rolloverCarryIn || 0) > 0
                  ? `+${formatCurrency(activeBudget.rolloverCarryIn || 0, displayCurrency)} rollover`
                  : activeBudget.rolloverEnabled
                    ? 'Rollover enabled (0 prior)'
                    : 'Fixed monthly cap'
              }
              deltaTone={(activeBudget.rolloverCarryIn || 0) > 0 ? 'info' : 'neutral'}
              helperText={`Base: ${formatCurrency(activeBudget.totalBudget, displayCurrency)}`}
              accent="neutral"
            />
            <MetricStatCard
              data-testid="budget-kpi-remaining"
              label={
                (activeBudget.overspendAmount || 0) > 0 ? 'Overspend Amount' : 'Remaining Cushion'
              }
              amount={
                (activeBudget.overspendAmount || 0) > 0
                  ? activeBudget.overspendAmount || 0
                  : activeBudget.remainingAmount || 0
              }
              currency={displayCurrency}
              deltaText={statusMeta(activeBudget.status).label}
              deltaTone={statusMeta(activeBudget.status).tone}
              helperText={formatMonthLabel(activeBudget.month)}
              accent={(activeBudget.overspendAmount || 0) > 0 ? 'expense' : 'primary'}
            />
            <MetricStatCard
              data-testid="budget-kpi-pace"
              label="Daily Burn Pace"
              amount={activeBudget.projection?.dailyBurnRate || 0}
              currency={displayCurrency}
              deltaText={
                activeBudget.projection?.isCurrentMonth
                  ? `Day ${activeBudget.projection.daysElapsed} of ${activeBudget.projection.daysInMonth}`
                  : activeBudget.month
              }
              deltaTone="neutral"
              helperText={
                activeBudget.projection
                  ? `Proj. end: ${formatCurrency(activeBudget.projection.projectedMonthEndTotal, displayCurrency)}`
                  : undefined
              }
              icon={<TrendingUp className="h-4 w-4" />}
              accent="ai"
            />
          </div>

          {/* Master Progress Bar Card */}
          <FinancialCard
            title={`${formatMonthLabel(activeBudget.month)} Utilization`}
            subtitle={`Thresholds: Caution ${activeBudget.alertThresholds.normal}% · Critical ${activeBudget.alertThresholds.high}% · Cap 100%`}
            action={
              <div className="flex items-center gap-2">
                <StatusBadge tone={statusMeta(activeBudget.status).tone}>
                  {statusMeta(activeBudget.status).label}
                </StatusBadge>
                <button
                  type="button"
                  onClick={loadBudgets}
                  aria-label="Refresh budgets"
                  className="rounded-md p-1.5 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>
            }
          >
            <div className="space-y-3">
              <div className="relative h-3 w-full overflow-hidden rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-2)]">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.min(100, activeBudget.progressPercent || 0)}%`,
                    backgroundColor:
                      activeBudget.status === 'EXCEEDED'
                        ? 'var(--cl-expense)'
                        : activeBudget.status === 'CRITICAL' || activeBudget.status === 'CAUTION'
                          ? 'var(--cl-warning)'
                          : 'var(--cl-primary)',
                  }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[var(--cl-text-muted)]">
                <span>0%</span>
                <span>Caution {activeBudget.alertThresholds.normal}%</span>
                <span>Critical {activeBudget.alertThresholds.high}%</span>
                <span>100% Limit</span>
              </div>
            </div>
          </FinancialCard>

          {/* Category Allocations Grid */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[var(--cl-text)]">
                Category Spending Controls
              </h2>
              <span className="font-mono text-xs text-[var(--cl-text-muted)]">
                {(activeBudget.categoryBudgets || []).length}{' '}
                {(activeBudget.categoryBudgets || []).length === 1 ? 'category' : 'categories'}
              </span>
            </div>

            {(activeBudget.categoryBudgets || []).length === 0 ? (
              <FinancialCard padding="md">
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  No category sub-limits configured for {formatMonthLabel(activeBudget.month)}. Use{' '}
                  <strong>Edit Period</strong> to assign category caps.
                </p>
              </FinancialCard>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {(activeBudget.categoryBudgets || []).map((cb) => {
                  const meta = statusMeta(cb.status);
                  const limitVal = cb.allocatedAmount ?? cb.allocated ?? 0;
                  return (
                    <FinancialCard
                      key={cb.category}
                      padding="md"
                      className="flex flex-col justify-between gap-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-[var(--cl-text)]">
                          {cb.category}
                        </span>
                        <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                      </div>

                      <div>
                        <div className="flex items-baseline justify-between font-mono text-xs">
                          <span className="text-base font-bold text-[var(--cl-text)]">
                            <CurrencyValue amount={cb.spent} currency={displayCurrency} />
                          </span>
                          <span className="text-[var(--cl-text-muted)]">
                            of <CurrencyValue amount={limitVal} currency={displayCurrency} />
                          </span>
                        </div>
                        <div className="mt-2 h-2 w-full overflow-hidden rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-2)]">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.min(100, cb.utilizationPct)}%`,
                              backgroundColor:
                                cb.status === 'EXCEEDED'
                                  ? 'var(--cl-expense)'
                                  : cb.status === 'CRITICAL' || cb.status === 'CAUTION'
                                    ? 'var(--cl-warning)'
                                    : 'var(--cl-primary)',
                            }}
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between border-t border-[var(--cl-border)] pt-2.5 font-mono text-[11px] text-[var(--cl-text-secondary)]">
                        <span>{cb.utilizationPct}% used</span>
                        {cb.overage > 0 ? (
                          <span className="font-semibold text-[var(--cl-expense)]">
                            +<CurrencyValue amount={cb.overage} currency={displayCurrency} /> over
                          </span>
                        ) : (
                          <span>
                            <CurrencyValue amount={cb.remaining} currency={displayCurrency} /> left
                          </span>
                        )}
                      </div>
                    </FinancialCard>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {/* Create / Edit Budget Modal */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="budget-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsModalOpen(false);
          }}
        >
          <div className="cl-card w-full max-w-lg overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2
                  id="budget-modal-title"
                  className="text-base font-semibold text-[var(--cl-text)]"
                >
                  {editingBudget ? 'Edit Monthly Budget' : 'Create Monthly Budget'}
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  Set period limits, rollover rules, and threshold alerts.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close budget dialog"
                onClick={() => setIsModalOpen(false)}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form
              onSubmit={handleSaveBudget}
              className="max-h-[78vh] space-y-4 overflow-y-auto p-5"
            >
              {formError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[var(--cl-radius-sm)] border border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] px-3 py-2 text-xs text-[var(--cl-expense)]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="budget-month-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Budget Month (YYYY-MM)
                  </label>
                  <input
                    id="budget-month-input"
                    type="month"
                    required
                    value={monthInput}
                    onChange={(e) => setMonthInput(e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label
                    htmlFor="budget-total-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Total Monthly Cap ({currency})
                  </label>
                  <input
                    id="budget-total-input"
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={totalBudgetInput}
                    onChange={(e) => setTotalBudgetInput(e.target.value)}
                    placeholder="2500.00"
                    className={`${inputClass} font-mono`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="budget-normal-threshold"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Caution Threshold (%)
                  </label>
                  <input
                    id="budget-normal-threshold"
                    type="number"
                    min="1"
                    max="99"
                    value={normalThreshold}
                    onChange={(e) => setNormalThreshold(e.target.value)}
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div>
                  <label
                    htmlFor="budget-high-threshold"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Critical Threshold (%)
                  </label>
                  <input
                    id="budget-high-threshold"
                    type="number"
                    min="2"
                    max="100"
                    value={highThreshold}
                    onChange={(e) => setHighThreshold(e.target.value)}
                    className={`${inputClass} font-mono`}
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] p-3 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={rolloverEnabled}
                  onChange={(e) => setRolloverEnabled(e.target.checked)}
                  className="mt-0.5 rounded border-[var(--cl-border)] accent-[var(--cl-primary)]"
                />
                <span>
                  <strong className="text-[var(--cl-text)]">Enable prior-month rollover</strong>
                  <span className="block text-[var(--cl-text-secondary)]">
                    Carries unspent balance from the immediately preceding month into this period’s
                    effective cap.
                  </span>
                </span>
              </label>

              {/* Category Allocations */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--cl-text)]">
                    Category Allocations
                  </span>
                  <button
                    type="button"
                    onClick={handleAddCategoryRow}
                    className="text-xs font-semibold text-[var(--cl-primary)] hover:underline"
                  >
                    + Add Category
                  </button>
                </div>

                <div className="space-y-2">
                  {categoryRows.map((row, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <select
                        aria-label={`Category ${idx + 1}`}
                        value={row.category}
                        onChange={(e) =>
                          setCategoryRows((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, category: e.target.value as TransactionCategory }
                                : item
                            )
                          )
                        }
                        className={inputClass}
                      >
                        {BUDGETABLE_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        aria-label={`${row.category} allocation`}
                        placeholder="0.00"
                        value={row.allocatedAmount}
                        onChange={(e) =>
                          setCategoryRows((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, allocatedAmount: e.target.value } : item
                            )
                          )
                        }
                        className={`${inputClass} w-36 font-mono`}
                      />
                      <button
                        type="button"
                        aria-label={`Remove ${row.category}`}
                        onClick={() => setCategoryRows((prev) => prev.filter((_, i) => i !== idx))}
                        className="rounded-md p-1.5 text-[var(--cl-text-muted)] hover:bg-[var(--cl-expense-subtle)] hover:text-[var(--cl-expense)]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--cl-border)] pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isLoading={isSaving}
                  data-testid="submit-budget-btn"
                >
                  {editingBudget ? 'Save Changes' : 'Create Budget'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Accessible Delete Budget Confirmation */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-budget-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeleteTarget(null);
          }}
        >
          <div className="cl-card w-full max-w-md p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="rounded-lg bg-[var(--cl-expense-subtle)] p-2 text-[var(--cl-expense)]">
                <Calendar className="h-5 w-5" />
              </div>
              <div>
                <h2
                  id="delete-budget-title"
                  className="text-base font-semibold text-[var(--cl-text)]"
                >
                  Delete {formatMonthLabel(deleteTarget.month)} Budget?
                </h2>
                <p className="mt-1 text-xs text-[var(--cl-text-secondary)]">
                  Removing this budget deletes its category limits and rollover configuration. Your
                  underlying transactions remain untouched.
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                isLoading={isDeleting}
                onClick={handleConfirmDelete}
                data-testid="confirm-delete-budget-btn"
              >
                Delete Budget
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
