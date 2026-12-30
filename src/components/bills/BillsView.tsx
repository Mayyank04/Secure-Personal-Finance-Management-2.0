import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Calendar,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Plus,
  RefreshCw,
  Trash2,
  Edit2,
  Info,
  X,
  SkipForward,
  Check,
} from 'lucide-react';
import { api } from '../../lib/api';
import {
  Bill,
  BillStatus,
  BillFrequency,
  TransactionCategory,
  FinancialAccount,
  RecurringOccurrence,
} from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { formatCurrency, formatDate } from '../../lib/utils';
import { TableSkeleton } from '../common/Skeleton';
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

const BILL_CATEGORIES: TransactionCategory[] = [
  'Utilities',
  'Rent',
  'Bills',
  'Insurance',
  'Subscriptions',
  'Healthcare',
  'Education',
  'Transport',
  'Other',
];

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

function billStatusBadge(status: BillStatus): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'OVERDUE':
      return { label: 'Overdue', tone: 'negative' };
    case 'DUE_SOON':
      return { label: 'Due Soon', tone: 'warning' };
    case 'PAID':
      return { label: 'Paid', tone: 'positive' };
    case 'CANCELLED':
      return { label: 'Cancelled', tone: 'neutral' };
    default:
      return { label: 'Upcoming', tone: 'info' };
  }
}

function occStatusBadge(status: RecurringOccurrence['status']): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case 'PAID':
      return { label: 'Settled Tx', tone: 'positive' };
    case 'OVERDUE':
      return { label: 'Overdue', tone: 'negative' };
    case 'MISSED':
      return { label: 'Missed Cycle', tone: 'negative' };
    case 'REMINDER_SENT':
      return { label: 'Reminder Due', tone: 'warning' };
    case 'SKIPPED':
      return { label: 'Skipped', tone: 'neutral' };
    case 'CANCELLED':
      return { label: 'Cancelled', tone: 'neutral' };
    default:
      return { label: 'Planned', tone: 'info' };
  }
}

export const BillsView: React.FC = () => {
  const { currency } = useAuth();
  const { pushToast } = useTheme();
  const browserTz = useMemo(() => getBrowserTimeZone(), []);

  const [bills, setBills] = useState<Bill[]>([]);
  const [occurrences, setOccurrences] = useState<RecurringOccurrence[]>([]);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [accountingNote, setAccountingNote] = useState<string>(
    'Planned reminders and upcoming bills are forecast obligations only; account balances and Dashboard spending update strictly when settled as a real transaction.'
  );
  const [summary, setSummary] = useState({
    totalBills: 0,
    upcomingAmount: 0,
    paidAmount: 0,
    overdueCount: 0,
    dueSoonCount: 0,
    paidCount: 0,
  });

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSyncingSchedule, setIsSyncingSchedule] = useState<boolean>(false);
  const [filterStatus, setFilterStatus] = useState<string>('ALL');

  // Create / Edit modal
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [editingBill, setEditingBill] = useState<Bill | null>(null);
  const [billIdemKey, setBillIdemKey] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [formState, setFormState] = useState({
    name: '',
    merchant: '',
    amount: '',
    category: 'Utilities' as TransactionCategory,
    dueDate: new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0],
    frequency: 'MONTHLY' as BillFrequency,
    timezone: browserTz,
    reminderDaysBefore: '3',
    accountId: '',
    autoPaid: false,
    notes: '',
  });

  // Pay bill modal
  const [payingBill, setPayingBill] = useState<Bill | null>(null);
  const [payAccountId, setPayAccountId] = useState<string>('');
  const [recordTx, setRecordTx] = useState<boolean>(true);
  const [payIdemKey, setPayIdemKey] = useState<string>('');
  const [payError, setPayError] = useState<string | null>(null);
  const [isSubmittingPay, setIsSubmittingPay] = useState<boolean>(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<Bill | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  const activeAccounts = useMemo(() => accounts.filter((a) => a.status !== 'CLOSED'), [accounts]);

  const fetchBills = useCallback(async () => {
    try {
      setIsLoading(true);
      setLoadError(null);
      const [res, accRes] = await Promise.all([
        api.getBills(browserTz),
        api.getAccounts().catch(() => ({ accounts: [] as FinancialAccount[] })),
      ]);
      setBills(res.bills || []);
      setOccurrences(res.occurrences || []);
      if (res.occurrenceSummary?.accountingSeparationNote) {
        setAccountingNote(res.occurrenceSummary.accountingSeparationNote);
      }
      setSummary({
        totalBills: res.summary?.totalBills || 0,
        upcomingAmount: res.summary?.upcomingAmount || 0,
        paidAmount: res.summary?.paidAmount || 0,
        overdueCount: res.summary?.overdueCount || 0,
        dueSoonCount: res.summary?.dueSoonCount || 0,
        paidCount: res.summary?.paidCount || 0,
      });
      setAccounts(accRes.accounts || []);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load bills.');
    } finally {
      setIsLoading(false);
    }
  }, [browserTz]);

  useEffect(() => {
    fetchBills();
  }, [fetchBills, currency]);

  useEffect(() => {
    if (!isModalOpen && !payingBill && !deleteTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsModalOpen(false);
        setPayingBill(null);
        setDeleteTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isModalOpen, payingBill, deleteTarget]);

  const handleRunScheduler = async () => {
    try {
      setIsSyncingSchedule(true);
      const res = await api.runRecurringScheduler({ timeZone: browserTz, horizonDays: 45 });
      pushToast({ title: res.message, variant: 'success' });
      await fetchBills();
    } catch (err: unknown) {
      pushToast({
        title: err instanceof Error ? err.message : 'Schedule sync failed.',
        variant: 'error',
      });
    } finally {
      setIsSyncingSchedule(false);
    }
  };

  const handleSkipOccurrence = async (occId: string) => {
    try {
      await api.skipRecurringOccurrence(occId);
      pushToast({ title: 'Scheduled occurrence marked skipped.', variant: 'success' });
      await fetchBills();
    } catch (err: unknown) {
      pushToast({
        title: err instanceof Error ? err.message : 'Unable to skip occurrence.',
        variant: 'error',
      });
    }
  };

  const handleOpenCreateModal = () => {
    setEditingBill(null);
    setFormError(null);
    setBillIdemKey(makeIdempotencyKey('bill-create'));
    setFormState({
      name: '',
      merchant: '',
      amount: '',
      category: 'Utilities',
      dueDate: new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0],
      frequency: 'MONTHLY',
      timezone: browserTz,
      reminderDaysBefore: '3',
      accountId: activeAccounts[0]?.id || '',
      autoPaid: false,
      notes: '',
    });
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (b: Bill) => {
    setEditingBill(b);
    setFormError(null);
    setBillIdemKey('');
    setFormState({
      name: b.name,
      merchant: b.merchant,
      amount: String(b.amount),
      category: b.category,
      dueDate: b.dueDate,
      frequency: b.frequency,
      timezone: b.timezone || browserTz,
      reminderDaysBefore: String(b.reminderDaysBefore ?? 3),
      accountId: b.accountId || '',
      autoPaid: Boolean(b.autoPaid),
      notes: b.notes || '',
    });
    setIsModalOpen(true);
  };

  const handleSaveBill = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const amt = Number(formState.amount);
    if (!formState.name.trim()) {
      setFormError('Bill name is required.');
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      setFormError('Bill amount must be greater than zero.');
      return;
    }

    try {
      setIsSaving(true);
      const payload = {
        name: formState.name.trim(),
        merchant: formState.merchant.trim() || formState.name.trim(),
        amount: amt,
        category: formState.category,
        dueDate: formState.dueDate,
        frequency: formState.frequency,
        timezone: formState.timezone,
        reminderDaysBefore: Number(formState.reminderDaysBefore) || 3,
        accountId: formState.accountId || undefined,
        autoPaid: formState.autoPaid,
        notes: formState.notes.trim() || undefined,
      };
      if (editingBill) {
        await api.updateBill(editingBill.id, payload);
        pushToast({ title: `Updated bill "${payload.name}".`, variant: 'success' });
      } else {
        await api.createBill(payload, billIdemKey);
        pushToast({ title: `Scheduled bill "${payload.name}".`, variant: 'success' });
      }
      setIsModalOpen(false);
      await fetchBills();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Unable to save bill.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleOpenPayModal = (bill: Bill) => {
    setPayingBill(bill);
    setPayAccountId(bill.accountId || activeAccounts[0]?.id || '');
    setRecordTx(true);
    setPayError(null);
    setPayIdemKey(makeIdempotencyKey(`bill-pay-${bill.id}`));
  };

  const handleConfirmPayBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingBill) return;
    setPayError(null);
    try {
      setIsSubmittingPay(true);
      const res = await api.payBill(
        payingBill.id,
        {
          recordTransaction: recordTx,
          accountId: payAccountId || undefined,
        },
        payIdemKey
      );
      setPayingBill(null);
      pushToast({
        title: res.nextScheduledDate
          ? `Settled "${payingBill.name}". Next cycle scheduled for ${res.nextScheduledDate}.`
          : `Settled "${payingBill.name}".`,
        variant: 'success',
      });
      await fetchBills();
    } catch (err: unknown) {
      setPayError(err instanceof Error ? err.message : 'Unable to settle bill.');
    } finally {
      setIsSubmittingPay(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      await api.deleteBill(deleteTarget.id);
      setDeleteTarget(null);
      pushToast({ title: `Removed bill "${deleteTarget.name}".`, variant: 'success' });
      await fetchBills();
    } catch (err: unknown) {
      pushToast({
        title: err instanceof Error ? err.message : 'Failed to delete bill.',
        variant: 'error',
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const filteredBills = useMemo(
    () => bills.filter((b) => filterStatus === 'ALL' || b.status === filterStatus),
    [bills, filterStatus]
  );

  const inputClass =
    'w-full rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-3 py-2 text-xs text-[var(--cl-text)] placeholder:text-[var(--cl-text-muted)] focus:border-[var(--cl-primary)] focus:outline-none';

  return (
    <div className="space-y-5 pb-12" data-testid="bills-view">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-[var(--cl-text)]">
              Bills &amp; Scheduled Payables
            </h1>
            <StatusBadge tone="info">Durable Schedule</StatusBadge>
          </div>
          <p className="mt-0.5 text-xs text-[var(--cl-text-secondary)]">
            Timezone-aware due dates, idempotent recurring schedules, and atomic ledger settlement.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            isLoading={isSyncingSchedule}
            onClick={handleRunScheduler}
            data-testid="sync-schedule-btn"
          >
            Sync Schedule
          </Button>
          <Button
            variant="primary"
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={handleOpenCreateModal}
            data-testid="add-bill-btn"
          >
            Add Bill
          </Button>
        </div>
      </div>

      {/* Planned vs Completed Separation Notice */}
      <div
        data-testid="bills-separation-notice"
        className="flex items-start gap-2.5 rounded-[var(--cl-radius-md)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-4 py-3 text-xs text-[var(--cl-text-secondary)]"
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cl-info)]" />
        <span>{accountingNote}</span>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricStatCard
          data-testid="bills-kpi-upcoming"
          label="Planned Obligations"
          amount={summary.upcomingAmount}
          currency={currency}
          helperText="Unpaid forecast (not yet charged)"
          icon={<Calendar className="h-4 w-4" />}
          accent="neutral"
        />
        <MetricStatCard
          data-testid="bills-kpi-overdue"
          label="Overdue Bills"
          formattedValue={String(summary.overdueCount)}
          deltaText={summary.overdueCount > 0 ? 'Action needed' : 'All current'}
          deltaTone={summary.overdueCount > 0 ? 'negative' : 'positive'}
          icon={<AlertTriangle className="h-4 w-4" />}
          accent={summary.overdueCount > 0 ? 'expense' : 'primary'}
        />
        <MetricStatCard
          data-testid="bills-kpi-due-soon"
          label="Due Soon Reminders"
          formattedValue={String(summary.dueSoonCount)}
          helperText={`Evaluated in ${browserTz}`}
          icon={<Clock className="h-4 w-4" />}
          accent="warning"
        />
        <MetricStatCard
          data-testid="bills-kpi-paid"
          label="Settled (Completed)"
          amount={summary.paidAmount}
          currency={currency}
          deltaText={`${summary.paidCount} paid`}
          deltaTone="positive"
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent="primary"
        />
      </div>

      {/* Bills List */}
      <FinancialCard
        title="Bill Schedules"
        subtitle="Filter by settlement state or settle an obligation directly into the transaction ledger."
        padding="none"
        action={
          <div className="flex flex-wrap items-center gap-1">
            {(['ALL', 'OVERDUE', 'DUE_SOON', 'UPCOMING', 'PAID'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setFilterStatus(st)}
                className={`rounded-[var(--cl-radius-sm)] border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  filterStatus === st
                    ? 'border-[var(--cl-primary-border)] bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)]'
                    : 'border-[var(--cl-border)] bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]'
                }`}
              >
                {st === 'ALL'
                  ? 'All'
                  : st === 'DUE_SOON'
                    ? 'Due Soon'
                    : st.charAt(0) + st.slice(1).toLowerCase()}
              </button>
            ))}
          </div>
        }
      >
        {loadError ? (
          <div className="p-6">
            <ErrorState title="Unable to load bills" description={loadError} onRetry={fetchBills} />
          </div>
        ) : isLoading ? (
          <div className="p-5">
            <TableSkeleton rows={5} />
          </div>
        ) : filteredBills.length === 0 ? (
          <div className="p-8">
            <EmptyState
              icon={<Calendar className="h-7 w-7" />}
              title={filterStatus === 'ALL' ? 'No bills scheduled yet' : 'No bills in this status'}
              description="Add recurring utilities, rent, or insurance payables to track due dates and settle them atomically."
              actionLabel="Add First Bill"
              onAction={handleOpenCreateModal}
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--cl-border)] bg-[var(--cl-surface-2)]/70 text-[11px] font-semibold uppercase tracking-wider text-[var(--cl-text-muted)]">
                  <th className="py-3 pl-5 pr-3">Bill &amp; Merchant</th>
                  <th className="px-3 py-3">Due Date</th>
                  <th className="px-3 py-3">Cycle</th>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-3 py-3 text-right">Amount</th>
                  <th className="py-3 pl-3 pr-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--cl-border)]">
                {filteredBills.map((bill) => {
                  const badge = billStatusBadge(bill.status);
                  return (
                    <tr key={bill.id} className="hover:bg-[var(--cl-surface-hover)]/40">
                      <td className="py-3 pl-5 pr-3">
                        <p className="font-semibold text-[var(--cl-text)]">{bill.name}</p>
                        <p className="text-[11px] text-[var(--cl-text-muted)]">
                          {bill.merchant} · {bill.category}
                          {bill.accountName ? ` · ${bill.accountName}` : ''}
                        </p>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 font-mono text-[var(--cl-text-secondary)]">
                        {formatDate(bill.dueDate)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 font-mono text-[11px] text-[var(--cl-text-secondary)]">
                        {bill.frequency}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3">
                        <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-right font-mono font-semibold text-[var(--cl-text)]">
                        <CurrencyValue amount={bill.amount} currency={currency} />
                      </td>
                      <td className="whitespace-nowrap py-3 pl-3 pr-5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {bill.status !== 'PAID' && bill.status !== 'CANCELLED' && (
                            <Button
                              variant="primary"
                              size="sm"
                              leftIcon={<Check className="h-3 w-3" />}
                              onClick={() => handleOpenPayModal(bill)}
                              data-testid={`pay-bill-${bill.id}`}
                            >
                              Pay
                            </Button>
                          )}
                          <button
                            type="button"
                            aria-label={`Edit ${bill.name}`}
                            onClick={() => handleOpenEditModal(bill)}
                            className="rounded-md p-1.5 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
                          >
                            <Edit2 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${bill.name}`}
                            onClick={() => setDeleteTarget(bill)}
                            className="rounded-md p-1.5 text-[var(--cl-text-muted)] hover:bg-[var(--cl-expense-subtle)] hover:text-[var(--cl-expense)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </FinancialCard>

      {/* Durable Scheduled Occurrences Timeline */}
      {occurrences.length > 0 && (
        <FinancialCard
          title="Scheduled Occurrences & Settlement Audit"
          subtitle="Distinguishes planned forecast reminders from settled ledger transactions."
          padding="none"
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--cl-border)] bg-[var(--cl-surface-2)]/70 text-[11px] font-semibold uppercase tracking-wider text-[var(--cl-text-muted)]">
                  <th className="py-2.5 pl-5 pr-3">Scheduled Date</th>
                  <th className="px-3 py-2.5">Obligation</th>
                  <th className="px-3 py-2.5">Lifecycle State</th>
                  <th className="px-3 py-2.5 text-right">Amount</th>
                  <th className="py-2.5 pl-3 pr-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--cl-border)]">
                {occurrences.slice(0, 12).map((occ) => {
                  const badge = occStatusBadge(occ.status);
                  const isUnpaid =
                    occ.status === 'PLANNED' ||
                    occ.status === 'REMINDER_SENT' ||
                    occ.status === 'OVERDUE' ||
                    occ.status === 'MISSED';
                  return (
                    <tr key={occ.id} className="hover:bg-[var(--cl-surface-hover)]/30">
                      <td className="whitespace-nowrap py-2.5 pl-5 pr-3 font-mono text-[var(--cl-text-secondary)]">
                        {formatDate(occ.scheduledDate)}
                      </td>
                      <td className="px-3 py-2.5 font-medium text-[var(--cl-text)]">
                        {occ.sourceName || occ.sourceId}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold text-[var(--cl-text)]">
                        <CurrencyValue amount={occ.amount} currency={currency} />
                      </td>
                      <td className="whitespace-nowrap py-2.5 pl-3 pr-5 text-right">
                        {isUnpaid ? (
                          <button
                            type="button"
                            onClick={() => handleSkipOccurrence(occ.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-2 py-1 text-[11px] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]"
                          >
                            <SkipForward className="h-3 w-3" />
                            Skip
                          </button>
                        ) : (
                          <span className="font-mono text-[11px] text-[var(--cl-text-muted)]">
                            {occ.linkedTransactionId ? 'Ledger Linked' : occ.status}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </FinancialCard>
      )}

      {/* Create / Edit Bill Modal */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bill-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsModalOpen(false);
          }}
        >
          <div className="cl-card w-full max-w-lg overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2 id="bill-modal-title" className="text-base font-semibold text-[var(--cl-text)]">
                  {editingBill ? 'Edit Bill Schedule' : 'Add Bill Schedule'}
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  Month-end dates &amp; leap years preserve your billing anchor day automatically.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close bill dialog"
                onClick={() => setIsModalOpen(false)}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveBill} className="max-h-[78vh] space-y-4 overflow-y-auto p-5">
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
                    htmlFor="bill-name-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Bill Name
                  </label>
                  <input
                    id="bill-name-input"
                    type="text"
                    required
                    value={formState.name}
                    onChange={(e) => setFormState({ ...formState, name: e.target.value })}
                    placeholder="e.g. Fiber Broadband"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label
                    htmlFor="bill-merchant-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Biller / Merchant
                  </label>
                  <input
                    id="bill-merchant-input"
                    type="text"
                    value={formState.merchant}
                    onChange={(e) => setFormState({ ...formState, merchant: e.target.value })}
                    placeholder="e.g. Sonic Fiber"
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="bill-amount-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Amount ({currency})
                  </label>
                  <input
                    id="bill-amount-input"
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
                    htmlFor="bill-due-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Due Date
                  </label>
                  <input
                    id="bill-due-input"
                    type="date"
                    required
                    value={formState.dueDate}
                    onChange={(e) => setFormState({ ...formState, dueDate: e.target.value })}
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="bill-freq-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Frequency
                  </label>
                  <select
                    id="bill-freq-input"
                    value={formState.frequency}
                    onChange={(e) =>
                      setFormState({ ...formState, frequency: e.target.value as BillFrequency })
                    }
                    className={inputClass}
                  >
                    <option value="MONTHLY">Monthly</option>
                    <option value="WEEKLY">Weekly</option>
                    <option value="QUARTERLY">Quarterly</option>
                    <option value="ANNUAL">Annual</option>
                    <option value="ONE_TIME">One-Time</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="bill-cat-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Category
                  </label>
                  <select
                    id="bill-cat-input"
                    value={formState.category}
                    onChange={(e) =>
                      setFormState({
                        ...formState,
                        category: e.target.value as TransactionCategory,
                      })
                    }
                    className={inputClass}
                  >
                    {BILL_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="bill-account-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Default Payment Account
                  </label>
                  <select
                    id="bill-account-input"
                    value={formState.accountId}
                    onChange={(e) => setFormState({ ...formState, accountId: e.target.value })}
                    className={inputClass}
                  >
                    <option value="">Choose at payment time</option>
                    {activeAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({formatCurrency(acc.currentBalance, acc.currency)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="bill-reminder-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Reminder Lead (Days)
                  </label>
                  <input
                    id="bill-reminder-input"
                    type="number"
                    min="0"
                    max="30"
                    value={formState.reminderDaysBefore}
                    onChange={(e) =>
                      setFormState({ ...formState, reminderDaysBefore: e.target.value })
                    }
                    className={`${inputClass} font-mono`}
                  />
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
                  data-testid="submit-bill-btn"
                >
                  {editingBill ? 'Save Changes' : 'Save Bill'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Atomic Bill Payment Modal */}
      {payingBill && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pay-bill-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPayingBill(null);
          }}
        >
          <div className="cl-card w-full max-w-md overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2 id="pay-bill-title" className="text-base font-semibold text-[var(--cl-text)]">
                  Settle Bill Payment
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  {payingBill.name} · {formatCurrency(payingBill.amount, currency)}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close settle bill dialog"
                onClick={() => setPayingBill(null)}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmPayBill} className="space-y-4 p-5">
              {payError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[var(--cl-radius-sm)] border border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] px-3 py-2 text-xs text-[var(--cl-expense)]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{payError}</span>
                </div>
              )}

              <label className="flex items-start gap-2.5 rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] p-3 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={recordTx}
                  onChange={(e) => setRecordTx(e.target.checked)}
                  className="mt-0.5 accent-[var(--cl-primary)]"
                />
                <span>
                  <strong className="text-[var(--cl-text)]">
                    Post completed ledger transaction &amp; debit account
                  </strong>
                  <span className="block text-[var(--cl-text-secondary)]">
                    Atomically marks this bill paid and records an audited expense transaction.
                  </span>
                </span>
              </label>

              {recordTx && (
                <div>
                  <label
                    htmlFor="pay-bill-account"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Source Account
                  </label>
                  <select
                    id="pay-bill-account"
                    value={payAccountId}
                    onChange={(e) => setPayAccountId(e.target.value)}
                    className={inputClass}
                  >
                    {activeAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({formatCurrency(acc.currentBalance, acc.currency)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-[var(--cl-border)] pt-4">
                <Button type="button" variant="ghost" size="sm" onClick={() => setPayingBill(null)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isLoading={isSubmittingPay}
                  data-testid="confirm-pay-bill-btn"
                >
                  Confirm Settlement
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Accessible Delete Bill Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-bill-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeleteTarget(null);
          }}
        >
          <div className="cl-card w-full max-w-md p-5 shadow-2xl">
            <h2 id="delete-bill-title" className="text-base font-semibold text-[var(--cl-text)]">
              Delete Bill &ldquo;{deleteTarget.name}&rdquo;?
            </h2>
            <p className="mt-1 text-xs text-[var(--cl-text-secondary)]">
              Cancels any future planned reminders for this bill while preserving already settled
              transactions in your ledger.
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
                data-testid="confirm-delete-bill-btn"
              >
                Delete Bill
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
