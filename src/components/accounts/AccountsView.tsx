import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Building2,
  CreditCard,
  Wallet,
  Plus,
  RefreshCw,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  ChevronRight,
  Trash2,
  Edit2,
  TrendingUp,
  Landmark,
  Smartphone,
  Banknote,
  Archive,
  RotateCcw,
  Scale,
  X,
  PiggyBank,
  Briefcase,
  FileWarning,
  Info,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { api } from '../../lib/api';
import { FinancialAccount, AccountType, Transaction } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { formatCurrency, formatCompactCurrency, formatDate } from '../../lib/utils';
import { MetricCardsGridSkeleton } from '../common/Skeleton';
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

const ACCOUNT_TYPE_META: Record<
  AccountType,
  { label: string; group: 'DEPOSIT' | 'CREDIT' | 'ASSET' | 'LIABILITY'; icon: React.FC<{ className?: string }> }
> = {
  BANK: { label: 'Bank Account', group: 'DEPOSIT', icon: Landmark },
  SAVINGS: { label: 'Savings Account', group: 'DEPOSIT', icon: PiggyBank },
  CASH: { label: 'Cash Wallet', group: 'DEPOSIT', icon: Banknote },
  UPI: { label: 'UPI / Instant', group: 'DEPOSIT', icon: Smartphone },
  DEBIT_CARD: { label: 'Debit Card', group: 'DEPOSIT', icon: CreditCard },
  CREDIT_CARD: { label: 'Credit Card', group: 'CREDIT', icon: CreditCard },
  INVESTMENT: { label: 'Investment', group: 'ASSET', icon: TrendingUp },
  ASSET: { label: 'Real / Other Asset', group: 'ASSET', icon: Briefcase },
  LIABILITY: { label: 'Liability / Payable', group: 'LIABILITY', icon: FileWarning },
};

const FILTER_TABS: Array<{ id: string; label: string }> = [
  { id: 'ALL', label: 'All Active' },
  { id: 'BANK', label: 'Bank' },
  { id: 'SAVINGS', label: 'Savings' },
  { id: 'CASH', label: 'Cash' },
  { id: 'UPI', label: 'UPI' },
  { id: 'CREDIT_CARD', label: 'Credit Cards' },
  { id: 'ASSET_GROUP', label: 'Investments & Assets' },
  { id: 'LIABILITY', label: 'Liabilities' },
];

type AccountsSummaryState = {
  totalAssets: number;
  totalAccountLiabilities: number;
  totalLoanLiabilities: number;
  totalLiabilities: number;
  netLiquidBalance: number;
  totalNetWorth: number;
  availableBalance: number;
  accountCount: number;
  activeAccountCount: number;
  archivedAccountCount: number;
  accountsByCurrency: Array<{
    currency: string;
    accountCount: number;
    assets: number;
    liabilities: number;
    netBalance: number;
    availableBalance: number;
  }>;
  hasMultipleCurrencies: boolean;
};

type AccountHistoryData = Awaited<ReturnType<typeof api.getAccountHistory>>;

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const AccountsView: React.FC = () => {
  const { currency: defaultCurrency, openVerifyModal, setActiveTab } = useAuth();
  const { resolvedTheme, isPrivacyMasked, pushToast } = useTheme();

  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [summary, setSummary] = useState<AccountsSummaryState>({
    totalAssets: 0,
    totalAccountLiabilities: 0,
    totalLoanLiabilities: 0,
    totalLiabilities: 0,
    netLiquidBalance: 0,
    totalNetWorth: 0,
    availableBalance: 0,
    accountCount: 0,
    activeAccountCount: 0,
    archivedAccountCount: 0,
    accountsByCurrency: [],
    hasMultipleCurrencies: false,
  });

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<string>('ALL');
  const [showArchived, setShowArchived] = useState<boolean>(false);

  // Create / Edit modal state
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [editingAccount, setEditingAccount] = useState<FinancialAccount | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formState, setFormState] = useState({
    name: '',
    institution: '',
    accountType: 'BANK' as AccountType,
    currency: defaultCurrency || 'INR',
    maskedIdentifier: '',
    openingBalance: '0',
    creditLimit: '',
  });

  // Accessible Delete confirmation dialog state (no window.confirm)
  const [deleteTarget, setDeleteTarget] = useState<FinancialAccount | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  // Account History & Reconciliation inspector
  const [inspectedAccountId, setInspectedAccountId] = useState<string | null>(null);
  const [historyData, setHistoryData] = useState<AccountHistoryData | null>(null);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);
  const [reconcileTargetInput, setReconcileTargetInput] = useState<string>('');
  const [reconcileNote, setReconcileNote] = useState<string>('');
  const [isReconciling, setIsReconciling] = useState<boolean>(false);
  const [reconcileError, setReconcileError] = useState<string | null>(null);

  const fetchAccounts = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const res = await api.getAccounts(true);
      setAccounts(res.accounts || []);
      setSummary({
        totalAssets: res.totalAssets ?? 0,
        totalAccountLiabilities: res.totalAccountLiabilities ?? res.totalLiabilities ?? 0,
        totalLoanLiabilities: res.totalLoanLiabilities ?? 0,
        totalLiabilities: res.totalLiabilities ?? 0,
        netLiquidBalance: res.netLiquidBalance ?? 0,
        totalNetWorth: res.totalNetWorth ?? res.netLiquidBalance ?? 0,
        availableBalance: res.availableBalance ?? res.netLiquidBalance ?? 0,
        accountCount: res.accountCount ?? 0,
        activeAccountCount: res.activeAccountCount ?? 0,
        archivedAccountCount: res.archivedAccountCount ?? 0,
        accountsByCurrency: res.accountsByCurrency || [],
        hasMultipleCurrencies: Boolean(res.hasMultipleCurrencies),
      });
    } catch (err: unknown) {
      setError(
        (err as { message?: string })?.message ||
          'Unable to load financial accounts. Please retry.'
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAccounts();
  }, [fetchAccounts]);

  const loadAccountHistory = useCallback(async (accountId: string) => {
    setInspectedAccountId(accountId);
    setLoadingHistory(true);
    setReconcileError(null);
    try {
      const res = await api.getAccountHistory(accountId);
      setHistoryData(res);
      setReconcileTargetInput(String(res.reconciliation.expectedBalance));
      setReconcileNote('');
    } catch (err: unknown) {
      setReconcileError(
        (err as { message?: string })?.message || 'Unable to load account history.'
      );
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  const handleOpenCreateModal = () => {
    setEditingAccount(null);
    setFormError(null);
    setFormState({
      name: '',
      institution: '',
      accountType: 'BANK',
      currency: defaultCurrency || 'INR',
      maskedIdentifier: '',
      openingBalance: '0',
      creditLimit: '',
    });
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (acc: FinancialAccount) => {
    setEditingAccount(acc);
    setFormError(null);
    const isLiability = acc.accountType === 'CREDIT_CARD' || acc.accountType === 'LIABILITY';
    setFormState({
      name: acc.name,
      institution: acc.institution,
      accountType: acc.accountType,
      currency: acc.currency || defaultCurrency || 'INR',
      maskedIdentifier: acc.maskedIdentifier,
      openingBalance: isLiability
        ? String(Math.abs(acc.openingBalance))
        : String(acc.openingBalance),
      creditLimit: acc.creditLimit ? String(acc.creditLimit) : '',
    });
    setIsModalOpen(true);
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    setFormError(null);

    if (!formState.name.trim()) {
      setFormError('Account name is required.');
      return;
    }
    if (!formState.institution.trim()) {
      setFormError('Institution or custodian name is required.');
      return;
    }

    const rawOpening = Number(formState.openingBalance || 0);
    if (!Number.isFinite(rawOpening)) {
      setFormError('Opening balance must be a valid number.');
      return;
    }

    const isLiabilityType =
      formState.accountType === 'CREDIT_CARD' || formState.accountType === 'LIABILITY';
    // Store initial balance owed on credit/liability accounts as negative signed balance
    const signedOpeningBalance =
      isLiabilityType && rawOpening > 0 ? -Math.abs(rawOpening) : rawOpening;

    if (!isLiabilityType && signedOpeningBalance < 0) {
      setFormError('Opening balance cannot be negative for deposit or asset accounts.');
      return;
    }

    const parsedLimit =
      formState.accountType === 'CREDIT_CARD' && formState.creditLimit.trim() !== ''
        ? Number(formState.creditLimit)
        : undefined;
    if (parsedLimit !== undefined && (!Number.isFinite(parsedLimit) || parsedLimit <= 0)) {
      setFormError('Credit limit must be greater than zero.');
      return;
    }

    setIsSaving(true);
    try {
      if (editingAccount) {
        await api.updateAccount(editingAccount.id, {
          name: formState.name.trim(),
          institution: formState.institution.trim(),
          accountType: formState.accountType,
          currency: formState.currency,
          maskedIdentifier: formState.maskedIdentifier.trim() || editingAccount.maskedIdentifier,
          openingBalance: signedOpeningBalance,
          creditLimit: parsedLimit,
        });
        pushToast({
          title: 'Account updated',
          description: `${formState.name.trim()} saved and reconciled.`,
          variant: 'success',
        });
      } else {
        await api.createAccount(
          {
            name: formState.name.trim(),
            institution: formState.institution.trim(),
            accountType: formState.accountType,
            currency: formState.currency,
            maskedIdentifier: formState.maskedIdentifier.trim() || undefined,
            openingBalance: signedOpeningBalance,
            creditLimit: parsedLimit,
          },
          makeIdempotencyKey('acc-create')
        );
        pushToast({
          title: 'Account created',
          description: `${formState.name.trim()} (${formState.currency}) added to your ledger.`,
          variant: 'success',
        });
      }
      setIsModalOpen(false);
      await fetchAccounts();
      if (editingAccount && inspectedAccountId === editingAccount.id) {
        await loadAccountHistory(editingAccount.id);
      }
    } catch (err: unknown) {
      setFormError(
        (err as { message?: string })?.message || 'Unable to save account. Please check fields.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleArchiveToggle = async (acc: FinancialAccount) => {
    try {
      if (acc.status === 'CLOSED') {
        await api.unarchiveAccount(acc.id);
        pushToast({
          title: 'Account reactivated',
          description: `${acc.name} is active and included in net worth again.`,
          variant: 'success',
        });
      } else {
        await api.archiveAccount(acc.id);
        pushToast({
          title: 'Account archived',
          description: `${acc.name} is archived and excluded from active net worth.`,
          variant: 'info',
        });
      }
      await fetchAccounts();
      if (inspectedAccountId === acc.id) {
        await loadAccountHistory(acc.id);
      }
    } catch (err: unknown) {
      pushToast({
        title: 'Status update failed',
        description: (err as { message?: string })?.message || 'Unable to update account status.',
        variant: 'error',
      });
    }
  };

  const handleConfirmDelete = async (force: boolean) => {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteAccount(deleteTarget.id, force);
      pushToast({
        title: 'Account removed',
        description: `${deleteTarget.name} was deleted.`,
        variant: 'info',
      });
      if (inspectedAccountId === deleteTarget.id) {
        setInspectedAccountId(null);
        setHistoryData(null);
      }
      setDeleteTarget(null);
      await fetchAccounts();
    } catch (err: unknown) {
      setDeleteError(
        (err as { message?: string })?.message || 'Failed to delete account.'
      );
    } finally {
      setIsDeleting(false);
    }
  };

  const handleRunReconciliation = async (applyStatementAdjustment: boolean) => {
    if (!inspectedAccountId || isReconciling) return;
    setIsReconciling(true);
    setReconcileError(null);
    try {
      const payload: { targetStatementBalance?: number; note?: string } = {};
      if (applyStatementAdjustment) {
        const parsed = Number(reconcileTargetInput);
        if (!Number.isFinite(parsed)) {
          setReconcileError('Enter a valid statement balance number.');
          setIsReconciling(false);
          return;
        }
        payload.targetStatementBalance = parsed;
        if (reconcileNote.trim()) payload.note = reconcileNote.trim();
      }

      const res = await api.reconcileAccount(
        inspectedAccountId,
        payload,
        makeIdempotencyKey('acc-recon')
      );
      pushToast({
        title: 'Account reconciled',
        description: res.adjustmentTransaction
          ? `Recorded auditable reconciliation adjustment and synced balance.`
          : `Account balance verified against ledger transactions.`,
        variant: 'success',
      });
      await fetchAccounts();
      await loadAccountHistory(inspectedAccountId);
    } catch (err: unknown) {
      setReconcileError(
        (err as { message?: string })?.message || 'Reconciliation failed. Please try again.'
      );
    } finally {
      setIsReconciling(false);
    }
  };

  const filteredAccounts = useMemo(() => {
    return accounts.filter((acc) => {
      if (!showArchived && acc.status === 'CLOSED') return false;
      if (filterType === 'ALL') return true;
      if (filterType === 'ASSET_GROUP') {
        return acc.accountType === 'INVESTMENT' || acc.accountType === 'ASSET';
      }
      return acc.accountType === filterType;
    });
  }, [accounts, filterType, showArchived]);

  const chartColors = useMemo(() => {
    const isDark = resolvedTheme === 'dark';
    return {
      grid: isDark ? 'rgba(148, 163, 184, 0.12)' : '#E2E8F0',
      axis: isDark ? '#7D90A5' : '#5D6F85',
      stroke: isDark ? '#38D9A9' : '#059669',
      tooltipBg: isDark ? '#141E26' : '#FFFFFF',
      tooltipBorder: isDark ? 'rgba(148, 163, 184, 0.28)' : '#DCE3EC',
      tooltipText: isDark ? '#F4F7FA' : '#0B121C',
    };
  }, [resolvedTheme]);

  const inputClassName =
    'w-full bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-md)] px-3 py-2 text-xs text-[var(--cl-text)] placeholder:text-[var(--cl-text-muted)] focus:outline-none focus:border-[var(--cl-primary)]';

  if (error && !isLoading) {
    return (
      <div className="max-w-xl mx-auto my-12">
        <ErrorState
          title="Unable to load accounts"
          description={error}
          onRetry={fetchAccounts}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-8" data-testid="accounts-view">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold text-[var(--cl-text)] tracking-tight">
              Accounts & Net Worth
            </h1>
            <StatusBadge tone="neutral">
              {summary.activeAccountCount} active
            </StatusBadge>
            {summary.archivedAccountCount > 0 && (
              <StatusBadge tone="warning">
                {summary.archivedAccountCount} archived
              </StatusBadge>
            )}
          </div>
          <p className="text-xs text-[var(--cl-text-muted)] mt-1">
            Cash, bank, savings, credit cards, assets, and liabilities derived from authoritative ledger records.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setActiveTab('import')}
          >
            Import CSV Statement
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleOpenCreateModal}
            leftIcon={<Plus className="w-3.5 h-3.5" />}
            data-testid="add-account-btn"
          >
            Add Account
          </Button>
        </div>
      </div>

      {/* Explicit Non-Live-Bank Transparency Notice */}
      <div
        role="note"
        data-testid="no-live-bank-notice"
        className="p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-border)] flex items-start gap-2.5 text-xs text-[var(--cl-text-secondary)]"
      >
        <Info className="w-4 h-4 text-[var(--cl-info)] shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <span className="font-semibold text-[var(--cl-text)]">Authoritative Manual & CSV Ledger:</span>{' '}
          CipherLedger does not claim live bank connectivity. Balances derive strictly from your opening balances, linked transactions, and auditable reconciliation entries.
        </p>
      </div>

      {/* 4 Reconciled Net-Worth KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <MetricStatCard
          label="Total Net Worth"
          amount={summary.totalNetWorth}
          currency={defaultCurrency}
          accent={summary.totalNetWorth < 0 ? 'expense' : 'primary'}
          icon={<Scale className="w-4 h-4" />}
          deltaText={summary.totalLoanLiabilities > 0 ? 'Includes loans' : 'Reconciled'}
          deltaTone={summary.totalNetWorth < 0 ? 'negative' : 'positive'}
          helperText="Assets minus all liabilities"
          data-testid="accounts-kpi-net-worth"
        />
        <MetricStatCard
          label="Total Assets"
          amount={summary.totalAssets}
          currency={defaultCurrency}
          accent="primary"
          icon={<TrendingUp className="w-4 h-4" />}
          deltaText={`${summary.activeAccountCount} active`}
          deltaTone="neutral"
          helperText="Bank, savings, cash & assets"
          data-testid="accounts-kpi-assets"
        />
        <MetricStatCard
          label="Total Liabilities"
          amount={summary.totalLiabilities}
          currency={defaultCurrency}
          accent={summary.totalLiabilities > 0 ? 'expense' : 'neutral'}
          icon={<CreditCard className="w-4 h-4" />}
          deltaText={
            summary.totalLoanLiabilities > 0
              ? isPrivacyMasked
                ? 'Loans masked'
                : `Loans ${formatCurrency(summary.totalLoanLiabilities, defaultCurrency)}`
              : 'Cards & payables'
          }
          deltaTone={summary.totalLiabilities > 0 ? 'negative' : 'neutral'}
          helperText="Credit debt, overdrafts & loans"
          data-testid="accounts-kpi-liabilities"
        />
        <MetricStatCard
          label="Available Balance"
          amount={summary.availableBalance}
          currency={defaultCurrency}
          accent={summary.availableBalance < 0 ? 'expense' : 'primary'}
          icon={<Wallet className="w-4 h-4" />}
          deltaText={summary.availableBalance < 0 ? 'Overdrawn' : 'Spendable'}
          deltaTone={summary.availableBalance < 0 ? 'negative' : 'positive'}
          helperText="Cash + available credit limits"
          data-testid="accounts-kpi-available"
        />
      </div>

      {/* Multi-Currency Breakdown */}
      {summary.hasMultipleCurrencies && (
        <div
          data-testid="accounts-multi-currency-strip"
          className="p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-info-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-center gap-2">
            <StatusBadge tone="info">Multi-Currency</StatusBadge>
            <span className="text-[var(--cl-text-secondary)]">
              Per-currency active account totals (no fabricated exchange rates):
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {summary.accountsByCurrency.map((b) => (
              <div
                key={b.currency}
                className="px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex items-center gap-2"
              >
                <span className="font-mono text-[11px] text-[var(--cl-text-muted)]">
                  {b.currency} ({b.accountCount})
                </span>
                <CurrencyValue
                  amount={b.netBalance}
                  currency={b.currency}
                  className={`font-bold text-xs ${
                    b.netBalance < 0 ? 'text-[var(--cl-expense)]' : 'text-[var(--cl-text)]'
                  }`}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filter Bar + Archived Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
          {FILTER_TABS.map((tab) => {
            const active = filterType === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterType(tab.id)}
                aria-pressed={active}
                className={`px-3 py-1.5 rounded-[var(--cl-radius-sm)] text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--cl-primary)] text-[var(--cl-primary-fg)] font-semibold'
                    : 'bg-[var(--cl-surface)] text-[var(--cl-text-secondary)] border border-[var(--cl-border)] hover:text-[var(--cl-text)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-[var(--cl-text-secondary)] cursor-pointer shrink-0">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
            data-testid="toggle-show-archived"
            className="w-4 h-4 accent-[var(--cl-primary)] cursor-pointer"
          />
          <span>Show Archived ({summary.archivedAccountCount})</span>
        </label>
      </div>

      {/* Accounts Grid */}
      {isLoading ? (
        <MetricCardsGridSkeleton count={6} />
      ) : filteredAccounts.length === 0 ? (
        <EmptyState
          title="No accounts match this view"
          description="Add a bank account, savings reserve, cash wallet, credit card, asset, or liability to track balances and net worth."
          actionLabel="Add Financial Account"
          onAction={handleOpenCreateModal}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredAccounts.map((acc) => {
            const meta = ACCOUNT_TYPE_META[acc.accountType] || ACCOUNT_TYPE_META.BANK;
            const Icon = meta.icon;
            const isCredit = acc.accountType === 'CREDIT_CARD';
            const isLiability = isCredit || acc.accountType === 'LIABILITY';
            const isArchived = acc.status === 'CLOSED';
            const creditUsed = isCredit && acc.currentBalance < 0 ? Math.abs(acc.currentBalance) : 0;
            const utilizationPct =
              isCredit && acc.creditLimit && acc.creditLimit > 0
                ? Math.min(100, Math.round((creditUsed / acc.creditLimit) * 100))
                : 0;

            return (
              <article
                key={acc.id}
                data-testid={`account-card-${acc.id}`}
                className={`cl-card p-5 flex flex-col justify-between gap-4 transition-colors ${
                  isArchived ? 'opacity-70 border-dashed' : 'hover:border-[var(--cl-border-strong)]'
                }`}
              >
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-[var(--cl-primary)] flex items-center justify-center shrink-0">
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-[var(--cl-text)] truncate">
                          {acc.name}
                        </h3>
                        <p className="text-xs text-[var(--cl-text-muted)] truncate">
                          {acc.institution} · <span className="font-mono">{acc.maskedIdentifier}</span>
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <StatusBadge tone="neutral">{acc.currency}</StatusBadge>
                      <button
                        type="button"
                        onClick={() => handleOpenEditModal(acc)}
                        aria-label={`Edit ${acc.name}`}
                        className="p-1.5 rounded-[var(--cl-radius-sm)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] cursor-pointer"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleArchiveToggle(acc)}
                        aria-label={isArchived ? `Reactivate ${acc.name}` : `Archive ${acc.name}`}
                        title={isArchived ? 'Reactivate Account' : 'Archive Account'}
                        data-testid={`archive-btn-${acc.id}`}
                        className="p-1.5 rounded-[var(--cl-radius-sm)] text-[var(--cl-text-muted)] hover:text-[var(--cl-warning)] hover:bg-[var(--cl-surface-2)] cursor-pointer"
                      >
                        {isArchived ? (
                          <RotateCcw className="w-3.5 h-3.5" />
                        ) : (
                          <Archive className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteTarget(acc);
                          setDeleteError(null);
                        }}
                        aria-label={`Delete ${acc.name}`}
                        className="p-1.5 rounded-[var(--cl-radius-sm)] text-[var(--cl-text-muted)] hover:text-[var(--cl-expense)] hover:bg-[var(--cl-surface-2)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Balance Box */}
                  <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2">
                    <div className="flex items-center justify-between text-[11px] text-[var(--cl-text-muted)]">
                      <span>{isLiability ? 'Current Balance (Signed)' : 'Current Balance'}</span>
                      <span className="font-mono">{meta.label}</span>
                    </div>
                    <div className="text-xl font-bold tracking-tight">
                      <CurrencyValue
                        amount={acc.currentBalance}
                        currency={acc.currency}
                        className={
                          acc.currentBalance < 0
                            ? 'text-[var(--cl-expense)]'
                            : 'text-[var(--cl-text)]'
                        }
                      />
                    </div>

                    {isCredit && acc.creditLimit && (
                      <div className="pt-2 border-t border-[var(--cl-border)] space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-mono text-[var(--cl-text-muted)]">
                          <span>
                            Limit: <CurrencyValue amount={acc.creditLimit} currency={acc.currency} />
                          </span>
                          <span className="text-[var(--cl-text)] font-semibold">
                            Avail: <CurrencyValue amount={acc.availableBalance} currency={acc.currency} />
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-[var(--cl-surface)] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              utilizationPct >= 80
                                ? 'bg-[var(--cl-expense)]'
                                : utilizationPct >= 40
                                  ? 'bg-[var(--cl-warning)]'
                                  : 'bg-[var(--cl-primary)]'
                            }`}
                            style={{ width: `${utilizationPct}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Card Footer */}
                <div className="pt-3 border-t border-[var(--cl-border)] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <StatusBadge
                      tone={isArchived ? 'warning' : acc.status === 'INACTIVE' ? 'neutral' : 'positive'}
                    >
                      {isArchived ? 'ARCHIVED' : acc.status}
                    </StatusBadge>
                    {acc.isDemo && <StatusBadge tone="warning">DEMO</StatusBadge>}
                  </div>

                  <button
                    type="button"
                    onClick={() => loadAccountHistory(acc.id)}
                    data-testid={`inspect-account-${acc.id}`}
                    className="text-xs font-semibold text-[var(--cl-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>History & Reconcile</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Account History, Historical Balance Chart & Reconciliation Panel */}
      {inspectedAccountId && (
        <FinancialCard
          title={
            historyData?.account
              ? `Account Ledger & Reconciliation: ${historyData.account.name}`
              : 'Loading Account History...'
          }
          subtitle={
            historyData?.account
              ? `${historyData.account.institution} · ${historyData.account.maskedIdentifier} · ${historyData.account.currency}`
              : undefined
          }
          action={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setInspectedAccountId(null);
                setHistoryData(null);
              }}
              leftIcon={<X className="w-3.5 h-3.5" />}
            >
              Close
            </Button>
          }
          className="scroll-mt-20"
        >
          {loadingHistory ? (
            <div className="py-8 text-center text-xs text-[var(--cl-text-muted)] flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin text-[var(--cl-primary)]" />
              <span>Reconciling account ledger history...</span>
            </div>
          ) : historyData ? (
            <div className="space-y-6" data-testid="account-reconciliation-panel">
              {reconcileError && (
                <div
                  role="alert"
                  className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-xs text-[var(--cl-expense)] flex items-center gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{reconcileError}</span>
                </div>
              )}

              {/* Reconciliation Audit Strip */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-7 p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--cl-text)] flex items-center gap-2">
                      <Scale className="w-4 h-4 text-[var(--cl-primary)]" />
                      Ledger Reconciliation Proof
                    </span>
                    <StatusBadge
                      tone={historyData.reconciliation.isReconciled ? 'positive' : 'warning'}
                      data-testid="reconciliation-status-badge"
                    >
                      {historyData.reconciliation.isReconciled ? 'RECONCILED' : 'DRIFT DETECTED'}
                    </StatusBadge>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <p className="text-[11px] text-[var(--cl-text-muted)]">Opening</p>
                      <CurrencyValue
                        amount={historyData.reconciliation.openingBalance}
                        currency={historyData.reconciliation.currency}
                        className="font-semibold text-[var(--cl-text)]"
                      />
                    </div>
                    <div>
                      <p className="text-[11px] text-[var(--cl-text-muted)]">Inflows</p>
                      <CurrencyValue
                        amount={historyData.reconciliation.totalInflows}
                        currency={historyData.reconciliation.currency}
                        showSign
                        className="font-semibold text-[var(--cl-primary)]"
                      />
                    </div>
                    <div>
                      <p className="text-[11px] text-[var(--cl-text-muted)]">Outflows</p>
                      <CurrencyValue
                        amount={-historyData.reconciliation.totalOutflows}
                        currency={historyData.reconciliation.currency}
                        className="font-semibold text-[var(--cl-expense)]"
                      />
                    </div>
                    <div>
                      <p className="text-[11px] text-[var(--cl-text-muted)]">Ledger Balance</p>
                      <CurrencyValue
                        amount={historyData.reconciliation.expectedBalance}
                        currency={historyData.reconciliation.currency}
                        className="font-bold text-[var(--cl-text)]"
                      />
                    </div>
                  </div>

                  {!historyData.reconciliation.isReconciled && (
                    <div className="pt-2 border-t border-[var(--cl-border)] flex items-center justify-between gap-2">
                      <span className="text-xs text-[var(--cl-warning)]">
                        Discrepancy of{' '}
                        <CurrencyValue
                          amount={historyData.reconciliation.discrepancy}
                          currency={historyData.reconciliation.currency}
                          showSign
                        />{' '}
                        found between stored balance and ledger sum.
                      </span>
                      <Button
                        variant="primary"
                        size="sm"
                        isLoading={isReconciling}
                        onClick={() => handleRunReconciliation(false)}
                      >
                        Sync to Ledger
                      </Button>
                    </div>
                  )}
                </div>

                {/* Statement Balance Adjustment Form */}
                <div className="lg:col-span-5 p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2.5">
                  <p className="text-xs font-semibold text-[var(--cl-text)]">
                    Statement Balance Adjustment
                  </p>
                  <p className="text-[11px] text-[var(--cl-text-muted)]">
                    Posts an auditable SHA-256 ledger adjustment entry if your bank statement differs.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="0.01"
                      aria-label="Target statement balance"
                      value={reconcileTargetInput}
                      onChange={(e) => setReconcileTargetInput(e.target.value)}
                      placeholder="Statement balance"
                      className={`${inputClassName} font-mono`}
                    />
                    <input
                      type="text"
                      aria-label="Reconciliation note"
                      value={reconcileNote}
                      onChange={(e) => setReconcileNote(e.target.value)}
                      placeholder="Optional note"
                      className={inputClassName}
                    />
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    isLoading={isReconciling}
                    disabled={historyData.account?.status === 'CLOSED'}
                    onClick={() => handleRunReconciliation(true)}
                    data-testid="submit-reconcile-adjustment-btn"
                  >
                    Reconcile to Statement
                  </Button>
                </div>
              </div>

              {/* Historical Balance Curve */}
              <ChartContainer
                title="Historical Balance Progression"
                subtitle="Chronological balance trajectory from opening balance across linked transactions"
                accessibleDescription={`Account balance history with ${historyData.history.length} data points.`}
                isEmpty={historyData.history.length === 0}
              >
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={historyData.history}
                      margin={{ top: 8, right: 12, left: -8, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient id="clAccHistoryFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor={chartColors.stroke} stopOpacity={0.28} />
                          <stop offset="95%" stopColor={chartColors.stroke} stopOpacity={0.0} />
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
                          isPrivacyMasked
                            ? '•••'
                            : formatCompactCurrency(Number(v), historyData.reconciliation.currency)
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
                            : formatCurrency(Number(value), historyData.reconciliation.currency),
                          'Running Balance',
                        ]}
                      />
                      <Area
                        type="monotone"
                        dataKey="balance"
                        stroke={chartColors.stroke}
                        strokeWidth={2}
                        fill="url(#clAccHistoryFill)"
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </ChartContainer>

              {/* Linked Transactions Table */}
              <div>
                <h4 className="text-xs font-semibold text-[var(--cl-text)] mb-3">
                  Linked Transactions ({historyData.transactions.length})
                </h4>
                {historyData.transactions.length === 0 ? (
                  <p className="text-xs text-[var(--cl-text-muted)] py-4 text-center">
                    No linked transactions recorded on this account yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-[var(--cl-border)] text-[11px] font-mono uppercase text-[var(--cl-text-muted)]">
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 px-3">Description</th>
                          <th className="py-2 px-3">Category</th>
                          <th className="py-2 px-3 text-right">Amount</th>
                          <th className="py-2 pl-3 text-right">Verify</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--cl-border)]">
                        {historyData.transactions.map((tx: Transaction) => (
                          <tr key={tx.id} className="hover:bg-[var(--cl-surface-2)]">
                            <td className="py-2.5 pr-3 font-mono text-[var(--cl-text-muted)] whitespace-nowrap">
                              {formatDate(tx.date)}
                            </td>
                            <td className="py-2.5 px-3 font-medium text-[var(--cl-text)]">
                              {tx.description}
                            </td>
                            <td className="py-2.5 px-3">
                              <StatusBadge tone="neutral" mono={false}>
                                {tx.category}
                              </StatusBadge>
                            </td>
                            <td className="py-2.5 px-3 text-right font-semibold whitespace-nowrap">
                              <CurrencyValue
                                amount={tx.type === 'INCOME' ? tx.amount : -tx.amount}
                                currency={historyData.reconciliation.currency}
                                showSign
                                className={
                                  tx.type === 'INCOME'
                                    ? 'text-[var(--cl-primary)]'
                                    : 'text-[var(--cl-text)]'
                                }
                              />
                            </td>
                            <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => openVerifyModal(tx)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-[11px] text-[var(--cl-primary)] hover:border-[var(--cl-primary-border)] cursor-pointer"
                              >
                                <ShieldCheck className="w-3 h-3" />
                                <span>Audit</span>
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </FinancialCard>
      )}

      {/* Create / Edit Account Modal */}
      {isModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="account-modal-title"
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isSaving) setIsModalOpen(false);
          }}
        >
          <div className="w-full max-w-lg bg-[var(--cl-surface)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-xl)] shadow-[var(--cl-shadow-lg)] overflow-hidden">
            <div className="px-6 py-4 bg-[var(--cl-surface-2)] border-b border-[var(--cl-border)] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Building2 className="w-4 h-4 text-[var(--cl-primary)]" />
                <h2 id="account-modal-title" className="text-sm font-semibold text-[var(--cl-text)]">
                  {editingAccount ? `Edit ${editingAccount.name}` : 'Add Financial Account'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                aria-label="Close account modal"
                className="p-1 text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAccount} className="p-6 space-y-4">
              {formError && (
                <div
                  role="alert"
                  className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-xs text-[var(--cl-expense)] flex items-center gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label
                    htmlFor="acc-name"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1"
                  >
                    Account Name
                  </label>
                  <input
                    id="acc-name"
                    type="text"
                    required
                    value={formState.name}
                    onChange={(e) => setFormState((s) => ({ ...s, name: e.target.value }))}
                    placeholder="e.g. High-Yield Savings"
                    className={inputClassName}
                  />
                </div>

                <div>
                  <label
                    htmlFor="acc-inst"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1"
                  >
                    Institution / Custodian
                  </label>
                  <input
                    id="acc-inst"
                    type="text"
                    required
                    value={formState.institution}
                    onChange={(e) => setFormState((s) => ({ ...s, institution: e.target.value }))}
                    placeholder="e.g. HDFC Bank / Fidelity"
                    className={inputClassName}
                  />
                </div>

                <div>
                  <label
                    htmlFor="acc-type"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1"
                  >
                    Account Type
                  </label>
                  <select
                    id="acc-type"
                    value={formState.accountType}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, accountType: e.target.value as AccountType }))
                    }
                    className={inputClassName}
                  >
                    {(Object.keys(ACCOUNT_TYPE_META) as AccountType[]).map((typeKey) => (
                      <option key={typeKey} value={typeKey}>
                        {ACCOUNT_TYPE_META[typeKey].label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="acc-currency"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1"
                  >
                    Account Currency
                  </label>
                  <select
                    id="acc-currency"
                    value={formState.currency}
                    onChange={(e) => setFormState((s) => ({ ...s, currency: e.target.value }))}
                    className={inputClassName}
                  >
                    <option value="INR">INR (₹)</option>
                    <option value="USD">USD ($)</option>
                    <option value="EUR">EUR (€)</option>
                    <option value="GBP">GBP (£)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="acc-opening"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1"
                  >
                    {formState.accountType === 'CREDIT_CARD' || formState.accountType === 'LIABILITY'
                      ? 'Opening Balance Owed'
                      : 'Opening Balance'}
                  </label>
                  <input
                    id="acc-opening"
                    type="number"
                    step="0.01"
                    value={formState.openingBalance}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, openingBalance: e.target.value }))
                    }
                    placeholder="0.00"
                    className={`${inputClassName} font-mono`}
                  />
                </div>

                <div>
                  <label
                    htmlFor="acc-mask"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1"
                  >
                    Last 4 / Identifier (Optional)
                  </label>
                  <input
                    id="acc-mask"
                    type="text"
                    value={formState.maskedIdentifier}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, maskedIdentifier: e.target.value }))
                    }
                    placeholder="e.g. •••• 4821"
                    className={`${inputClassName} font-mono`}
                  />
                </div>
              </div>

              {formState.accountType === 'CREDIT_CARD' && (
                <div>
                  <label
                    htmlFor="acc-limit"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1"
                  >
                    Credit Limit ({formState.currency})
                  </label>
                  <input
                    id="acc-limit"
                    type="number"
                    min="1"
                    step="0.01"
                    value={formState.creditLimit}
                    onChange={(e) => setFormState((s) => ({ ...s, creditLimit: e.target.value }))}
                    placeholder="e.g. 5000"
                    className={`${inputClassName} font-mono`}
                  />
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <Button variant="ghost" size="md" onClick={() => setIsModalOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  isLoading={isSaving}
                  leftIcon={<CheckCircle2 className="w-4 h-4" />}
                  data-testid="save-account-submit-btn"
                >
                  {editingAccount ? 'Save Changes' : 'Create Account'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Accessible Delete Confirmation Dialog */}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-account-title"
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isDeleting) setDeleteTarget(null);
          }}
        >
          <div className="w-full max-w-md bg-[var(--cl-surface)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-xl)] shadow-[var(--cl-shadow-lg)] p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-[var(--cl-expense)] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h2 id="delete-account-title" className="text-sm font-semibold text-[var(--cl-text)]">
                  Delete &ldquo;{deleteTarget.name}&rdquo;?
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">
                  If this account has linked transactions, consider archiving it instead to preserve historical ledger reconciliation.
                </p>
              </div>
            </div>

            {deleteError && (
              <div
                role="alert"
                className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-xs text-[var(--cl-expense)] space-y-2"
              >
                <p>{deleteError}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={async () => {
                      const target = deleteTarget;
                      setDeleteTarget(null);
                      await handleArchiveToggle(target);
                    }}
                  >
                    Archive Instead
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    isLoading={isDeleting}
                    onClick={() => handleConfirmDelete(true)}
                  >
                    Force Delete Account & Linked Tx
                  </Button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                isLoading={isDeleting}
                onClick={() => handleConfirmDelete(false)}
                data-testid="confirm-delete-account-btn"
              >
                Delete Account
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
