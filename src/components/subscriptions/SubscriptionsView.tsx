import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Flame,
  AlertTriangle,
  Play,
  Pause,
  XCircle,
  Plus,
  RefreshCw,
  Trash2,
  Edit2,
  TrendingUp,
  CheckCircle2,
  Info,
  X,
  CalendarClock,
} from 'lucide-react';
import { api } from '../../lib/api';
import {
  Subscription,
  SubscriptionStatus,
  SubscriptionFrequency,
  FinancialAccount,
} from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { formatCurrency, formatDate } from '../../lib/utils';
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

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function subStatusBadge(status: SubscriptionStatus): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'ACTIVE':
      return { label: 'Active', tone: 'positive' };
    case 'PAUSED':
      return { label: 'Paused', tone: 'warning' };
    default:
      return { label: 'Cancelled', tone: 'neutral' };
  }
}

export const SubscriptionsView: React.FC = () => {
  const { currency } = useAuth();
  const { pushToast } = useTheme();
  const browserTz = useMemo(() => getBrowserTimeZone(), []);

  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [summary, setSummary] = useState({
    totalSubscriptions: 0,
    activeCount: 0,
    pausedCount: 0,
    cancelledCount: 0,
    totalMonthlyBurn: 0,
    totalAnnualBurn: 0,
    upcomingRenewalsCount: 0,
    duplicateFlags: [] as string[],
    priceChangeAlertsCount: 0,
  });

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<string>('ALL');

  // Create / Edit modal
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [editingSub, setEditingSub] = useState<Subscription | null>(null);
  const [subIdemKey, setSubIdemKey] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [formState, setFormState] = useState({
    name: '',
    merchant: '',
    amount: '',
    frequency: 'MONTHLY' as SubscriptionFrequency,
    nextBillingDate: new Date().toISOString().split('T')[0],
    timezone: browserTz,
    reminderDaysBefore: '3',
    accountId: '',
    notes: '',
  });

  // Record Renewal modal
  const [renewingSub, setRenewingSub] = useState<Subscription | null>(null);
  const [renewAccountId, setRenewAccountId] = useState<string>('');
  const [renewIdemKey, setRenewIdemKey] = useState<string>('');
  const [renewError, setRenewError] = useState<string | null>(null);
  const [isRenewing, setIsRenewing] = useState<boolean>(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<Subscription | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  const activeAccounts = useMemo(() => accounts.filter((a) => a.status !== 'CLOSED'), [accounts]);

  const fetchSubscriptions = useCallback(async () => {
    try {
      setIsLoading(true);
      setLoadError(null);
      const [res, accRes] = await Promise.all([
        api.getSubscriptions(browserTz),
        api.getAccounts().catch(() => ({ accounts: [] as FinancialAccount[] })),
      ]);
      setSubscriptions(res.subscriptions || []);
      setSummary({
        totalSubscriptions: res.summary?.totalSubscriptions || 0,
        activeCount: res.summary?.activeCount || 0,
        pausedCount: res.summary?.pausedCount || 0,
        cancelledCount: res.summary?.cancelledCount || 0,
        totalMonthlyBurn: res.summary?.totalMonthlyBurn || 0,
        totalAnnualBurn: res.summary?.totalAnnualBurn || 0,
        upcomingRenewalsCount: res.summary?.upcomingRenewalsCount || 0,
        duplicateFlags: res.summary?.duplicateFlags || [],
        priceChangeAlertsCount: res.summary?.priceChangeAlertsCount || 0,
      });
      setAccounts(accRes.accounts || []);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load subscriptions.');
    } finally {
      setIsLoading(false);
    }
  }, [browserTz]);

  useEffect(() => {
    fetchSubscriptions();
  }, [fetchSubscriptions, currency]);

  useEffect(() => {
    if (!isModalOpen && !renewingSub && !deleteTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsModalOpen(false);
        setRenewingSub(null);
        setDeleteTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isModalOpen, renewingSub, deleteTarget]);

  const handleOpenCreateModal = () => {
    setEditingSub(null);
    setFormError(null);
    setSubIdemKey(makeIdempotencyKey('sub-create'));
    setFormState({
      name: '',
      merchant: '',
      amount: '',
      frequency: 'MONTHLY',
      nextBillingDate: new Date().toISOString().split('T')[0],
      timezone: browserTz,
      reminderDaysBefore: '3',
      accountId: activeAccounts[0]?.id || '',
      notes: '',
    });
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (sub: Subscription) => {
    setEditingSub(sub);
    setFormError(null);
    setSubIdemKey('');
    setFormState({
      name: sub.name,
      merchant: sub.merchant,
      amount: String(sub.amount),
      frequency: sub.frequency,
      nextBillingDate: sub.nextBillingDate,
      timezone: sub.timezone || browserTz,
      reminderDaysBefore: String(sub.reminderDaysBefore ?? 3),
      accountId: sub.accountId || '',
      notes: sub.notes || '',
    });
    setIsModalOpen(true);
  };

  const handleSaveSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const amt = Number(formState.amount);
    if (!formState.name.trim()) {
      setFormError('Subscription name is required.');
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      setFormError('Subscription amount must be greater than zero.');
      return;
    }

    try {
      setIsSaving(true);
      const payload = {
        name: formState.name.trim(),
        merchant: formState.merchant.trim() || formState.name.trim(),
        amount: amt,
        frequency: formState.frequency,
        nextBillingDate: formState.nextBillingDate,
        timezone: formState.timezone,
        reminderDaysBefore: Number(formState.reminderDaysBefore) || 3,
        accountId: formState.accountId || undefined,
        notes: formState.notes.trim() || undefined,
      };

      if (editingSub) {
        await api.updateSubscription(editingSub.id, payload);
        pushToast({ title: `Updated subscription "${payload.name}".`, variant: 'success' });
      } else {
        await api.createSubscription(payload, subIdemKey);
        pushToast({ title: `Added subscription "${payload.name}".`, variant: 'success' });
      }

      setIsModalOpen(false);
      await fetchSubscriptions();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Unable to save subscription.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleStatusChange = async (sub: Subscription, status: SubscriptionStatus) => {
    try {
      await api.updateSubscriptionStatus(sub.id, status);
      pushToast({
        title: `"${sub.name}" marked ${status.toLowerCase()}.`,
        variant: 'success',
      });
      await fetchSubscriptions();
    } catch (err: unknown) {
      pushToast({
        title: err instanceof Error ? err.message : 'Unable to update status.',
        variant: 'error',
      });
    }
  };

  const handleOpenRenewModal = (sub: Subscription) => {
    setRenewingSub(sub);
    setRenewAccountId(sub.accountId || activeAccounts[0]?.id || '');
    setRenewError(null);
    setRenewIdemKey(makeIdempotencyKey(`sub-renew-${sub.id}`));
  };

  const handleConfirmRenew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewingSub) return;
    setRenewError(null);
    try {
      setIsRenewing(true);
      const res = await api.renewSubscription(
        renewingSub.id,
        {
          accountId: renewAccountId || undefined,
          recordTransaction: true,
        },
        renewIdemKey
      );
      setRenewingSub(null);
      pushToast({
        title: `Charged "${renewingSub.name}". Next renewal: ${res.nextRenewalDate}.`,
        variant: 'success',
      });
      await fetchSubscriptions();
    } catch (err: unknown) {
      setRenewError(err instanceof Error ? err.message : 'Unable to record renewal.');
    } finally {
      setIsRenewing(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      await api.deleteSubscription(deleteTarget.id);
      setDeleteTarget(null);
      pushToast({ title: `Deleted subscription "${deleteTarget.name}".`, variant: 'success' });
      await fetchSubscriptions();
    } catch (err: unknown) {
      pushToast({
        title: err instanceof Error ? err.message : 'Failed to delete subscription.',
        variant: 'error',
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const filteredSubs = useMemo(
    () => subscriptions.filter((s) => filterStatus === 'ALL' || s.status === filterStatus),
    [subscriptions, filterStatus]
  );

  const inputClass =
    'w-full rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-3 py-2 text-xs text-[var(--cl-text)] placeholder:text-[var(--cl-text-muted)] focus:border-[var(--cl-primary)] focus:outline-none';

  if (isLoading) {
    return (
      <div className="space-y-5 pb-12" data-testid="subscriptions-view">
        <MetricCardsGridSkeleton count={4} />
        <MetricCardsGridSkeleton count={3} />
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-12" data-testid="subscriptions-view">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-[var(--cl-text)]">
              Subscriptions &amp; Recurring Plans
            </h1>
            <StatusBadge tone="info">Normalized Burn</StatusBadge>
          </div>
          <p className="mt-0.5 text-xs text-[var(--cl-text-secondary)]">
            Track memberships, normalized monthly &amp; annual run-rates, price hikes, and renewal
            settlement.
          </p>
        </div>

        <Button
          variant="primary"
          size="sm"
          leftIcon={<Plus className="h-3.5 w-3.5" />}
          onClick={handleOpenCreateModal}
          data-testid="add-subscription-btn"
        >
          Add Subscription
        </Button>
      </div>

      {/* Projected vs Completed Accounting Disclosure */}
      <div className="flex items-start gap-2.5 rounded-[var(--cl-radius-md)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-4 py-3 text-xs text-[var(--cl-text-secondary)]">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cl-primary)]" />
        <span>
          Monthly and annual burn metrics represent projected active commitments. Account balances
          and Dashboard expenses update only when you record an actual renewal transaction.
        </span>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricStatCard
          data-testid="subs-kpi-monthly"
          label="Monthly Recurring Burn"
          amount={summary.totalMonthlyBurn}
          currency={currency}
          helperText="Normalized active monthly cost"
          icon={<Flame className="h-4 w-4" />}
          accent="expense"
        />
        <MetricStatCard
          data-testid="subs-kpi-annual"
          label="Annual Run-Rate"
          amount={summary.totalAnnualBurn}
          currency={currency}
          helperText="Projected 12-month commitment"
          icon={<TrendingUp className="h-4 w-4" />}
          accent="neutral"
        />
        <MetricStatCard
          data-testid="subs-kpi-active"
          label="Active Subscriptions"
          formattedValue={String(summary.activeCount)}
          helperText={`${summary.pausedCount} paused · ${summary.cancelledCount} cancelled`}
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent="primary"
        />
        <MetricStatCard
          data-testid="subs-kpi-alerts"
          label="Upcoming / Price Alerts"
          formattedValue={`${summary.upcomingRenewalsCount} / ${summary.priceChangeAlertsCount}`}
          deltaText={
            summary.priceChangeAlertsCount > 0 ? 'Price increase detected' : 'Prices stable'
          }
          deltaTone={summary.priceChangeAlertsCount > 0 ? 'warning' : 'positive'}
          icon={<CalendarClock className="h-4 w-4" />}
          accent="warning"
        />
      </div>

      {/* Duplicate Merchant Notice */}
      {summary.duplicateFlags.length > 0 && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-[var(--cl-radius-md)] border border-[var(--cl-warning-border)] bg-[var(--cl-warning-subtle)] px-4 py-3 text-xs text-[var(--cl-text)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cl-warning)]" />
          <div className="space-y-1">
            <strong>Potential duplicate plans detected:</strong>
            {summary.duplicateFlags.map((f, i) => (
              <p key={i}>{f}</p>
            ))}
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['ALL', 'ACTIVE', 'PAUSED', 'CANCELLED'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setFilterStatus(st)}
              className={`rounded-[var(--cl-radius-sm)] border px-3 py-1.5 text-xs font-semibold transition-colors ${
                filterStatus === st
                  ? 'border-[var(--cl-primary-border)] bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)]'
                  : 'border-[var(--cl-border)] bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]'
              }`}
            >
              {st === 'ALL' ? 'All Plans' : st.charAt(0) + st.slice(1).toLowerCase()}
            </button>
          ))}
        </div>
        <span className="font-mono text-xs text-[var(--cl-text-muted)]">
          {filteredSubs.length} {filteredSubs.length === 1 ? 'subscription' : 'subscriptions'}
        </span>
      </div>

      {loadError ? (
        <ErrorState
          title="Unable to load subscriptions"
          description={loadError}
          onRetry={fetchSubscriptions}
        />
      ) : filteredSubs.length === 0 ? (
        <FinancialCard padding="lg">
          <EmptyState
            icon={<Flame className="h-7 w-7" />}
            title="No subscriptions found"
            description="Track streaming, cloud, software, and membership plans to monitor normalized monthly burn and upcoming renewals."
            actionLabel="Add First Subscription"
            onAction={handleOpenCreateModal}
          />
        </FinancialCard>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filteredSubs.map((sub) => {
            const badge = subStatusBadge(sub.status);
            return (
              <FinancialCard
                key={sub.id}
                padding="md"
                className="flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                      <StatusBadge tone="neutral">{sub.frequency}</StatusBadge>
                      {sub.priceChangeDetected && (
                        <StatusBadge tone="warning">Price Hike</StatusBadge>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={`Edit ${sub.name}`}
                        onClick={() => handleOpenEditModal(sub)}
                        className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${sub.name}`}
                        onClick={() => setDeleteTarget(sub)}
                        className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-expense-subtle)] hover:text-[var(--cl-expense)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div>
                    <h3 className="text-base font-semibold text-[var(--cl-text)]">{sub.name}</h3>
                    <p className="mt-0.5 text-xs text-[var(--cl-text-muted)]">
                      {sub.merchant}
                      {sub.accountName ? ` · ${sub.accountName}` : ''}
                    </p>
                  </div>

                  <div className="flex items-baseline justify-between font-mono">
                    <span className="text-xl font-bold text-[var(--cl-text)]">
                      <CurrencyValue amount={sub.amount} currency={currency} />
                    </span>
                    <span className="text-xs text-[var(--cl-text-secondary)]">
                      <CurrencyValue amount={sub.monthlyCost} currency={currency} /> / mo
                    </span>
                  </div>

                  <div className="rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-3 py-2 font-mono text-[11px] text-[var(--cl-text-secondary)] flex items-center justify-between">
                    <span>Next Renewal</span>
                    <strong className="text-[var(--cl-text)]">
                      {sub.nextBillingDate ? formatDate(sub.nextBillingDate) : 'Unscheduled'}
                    </strong>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--cl-border)] pt-3">
                  {sub.status === 'ACTIVE' && (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        className="flex-1"
                        leftIcon={<RefreshCw className="h-3 w-3" />}
                        onClick={() => handleOpenRenewModal(sub)}
                        data-testid={`renew-sub-${sub.id}`}
                      >
                        Record Renewal
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        leftIcon={<Pause className="h-3 w-3" />}
                        onClick={() => handleStatusChange(sub, 'PAUSED')}
                      >
                        Pause
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        leftIcon={<XCircle className="h-3 w-3" />}
                        onClick={() => handleStatusChange(sub, 'CANCELLED')}
                      >
                        Cancel
                      </Button>
                    </>
                  )}
                  {sub.status === 'PAUSED' && (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        className="flex-1"
                        leftIcon={<Play className="h-3 w-3" />}
                        onClick={() => handleStatusChange(sub, 'ACTIVE')}
                      >
                        Resume
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        leftIcon={<XCircle className="h-3 w-3" />}
                        onClick={() => handleStatusChange(sub, 'CANCELLED')}
                      >
                        Cancel
                      </Button>
                    </>
                  )}
                  {sub.status === 'CANCELLED' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="flex-1"
                      leftIcon={<Play className="h-3 w-3" />}
                      onClick={() => handleStatusChange(sub, 'ACTIVE')}
                    >
                      Reactivate Plan
                    </Button>
                  )}
                </div>
              </FinancialCard>
            );
          })}
        </div>
      )}

      {/* Create / Edit Subscription Modal */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sub-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsModalOpen(false);
          }}
        >
          <div className="cl-card w-full max-w-lg overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2 id="sub-modal-title" className="text-base font-semibold text-[var(--cl-text)]">
                  {editingSub ? 'Edit Subscription' : 'Add Subscription'}
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  Price increases are flagged automatically when editing an active plan.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close subscription dialog"
                onClick={() => setIsModalOpen(false)}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form
              onSubmit={handleSaveSubscription}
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
                    htmlFor="sub-name-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Plan Name
                  </label>
                  <input
                    id="sub-name-input"
                    type="text"
                    required
                    value={formState.name}
                    onChange={(e) => setFormState({ ...formState, name: e.target.value })}
                    placeholder="e.g. GitHub Pro"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label
                    htmlFor="sub-merchant-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Merchant
                  </label>
                  <input
                    id="sub-merchant-input"
                    type="text"
                    value={formState.merchant}
                    onChange={(e) => setFormState({ ...formState, merchant: e.target.value })}
                    placeholder="e.g. GitHub Inc."
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="sub-amount-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Billing Amount ({currency})
                  </label>
                  <input
                    id="sub-amount-input"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={formState.amount}
                    onChange={(e) => setFormState({ ...formState, amount: e.target.value })}
                    placeholder="0.00"
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div>
                  <label
                    htmlFor="sub-freq-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Billing Cycle
                  </label>
                  <select
                    id="sub-freq-input"
                    value={formState.frequency}
                    onChange={(e) =>
                      setFormState({
                        ...formState,
                        frequency: e.target.value as SubscriptionFrequency,
                      })
                    }
                    className={inputClass}
                  >
                    <option value="MONTHLY">Monthly</option>
                    <option value="WEEKLY">Weekly</option>
                    <option value="QUARTERLY">Quarterly</option>
                    <option value="ANNUAL">Annual</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="sub-date-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Next Renewal Date
                  </label>
                  <input
                    id="sub-date-input"
                    type="date"
                    required
                    value={formState.nextBillingDate}
                    onChange={(e) =>
                      setFormState({ ...formState, nextBillingDate: e.target.value })
                    }
                    className={inputClass}
                  />
                </div>
                <div>
                  <label
                    htmlFor="sub-account-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Payment Account
                  </label>
                  <select
                    id="sub-account-input"
                    value={formState.accountId}
                    onChange={(e) => setFormState({ ...formState, accountId: e.target.value })}
                    className={inputClass}
                  >
                    <option value="">Choose at renewal</option>
                    {activeAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({formatCurrency(acc.currentBalance, acc.currency)})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-[var(--cl-border)] pt-4">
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
                  data-testid="submit-sub-btn"
                >
                  {editingSub ? 'Save Changes' : 'Add Subscription'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Atomic Renewal Modal */}
      {renewingSub && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="renew-sub-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRenewingSub(null);
          }}
        >
          <div className="cl-card w-full max-w-md overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2 id="renew-sub-title" className="text-base font-semibold text-[var(--cl-text)]">
                  Record Renewal Charge
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  {renewingSub.name} · {formatCurrency(renewingSub.amount, currency)} (Cycle{' '}
                  {renewingSub.nextBillingDate})
                </p>
              </div>
              <button
                type="button"
                aria-label="Close renewal dialog"
                onClick={() => setRenewingSub(null)}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmRenew} className="space-y-4 p-5">
              {renewError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[var(--cl-radius-sm)] border border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] px-3 py-2 text-xs text-[var(--cl-expense)]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{renewError}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="renew-sub-account"
                  className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  Account to Debit
                </label>
                <select
                  id="renew-sub-account"
                  value={renewAccountId}
                  onChange={(e) => setRenewAccountId(e.target.value)}
                  className={inputClass}
                >
                  {activeAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({formatCurrency(acc.currentBalance, acc.currency)})
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-[var(--cl-text-muted)]">
                  Posts a verified recurring expense transaction and advances next renewal date
                  preserving month-end &amp; leap-year anchoring.
                </p>
              </div>

              <div className="flex justify-end gap-2 border-t border-[var(--cl-border)] pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setRenewingSub(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isLoading={isRenewing}
                  data-testid="confirm-renew-sub-btn"
                >
                  Charge &amp; Advance Cycle
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Accessible Delete Subscription Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-sub-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeleteTarget(null);
          }}
        >
          <div className="cl-card w-full max-w-md p-5 shadow-2xl">
            <h2 id="delete-sub-title" className="text-base font-semibold text-[var(--cl-text)]">
              Delete Subscription &ldquo;{deleteTarget.name}&rdquo;?
            </h2>
            <p className="mt-1 text-xs text-[var(--cl-text-secondary)]">
              Removes this recurring plan and cancels upcoming reminders. Historical settled charges
              remain intact in your transaction ledger.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                isLoading={isDeleting}
                onClick={handleConfirmDelete}
                data-testid="confirm-delete-sub-btn"
              >
                Delete Plan
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
