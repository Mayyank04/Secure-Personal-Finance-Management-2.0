import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Target,
  Plus,
  Minus,
  Edit2,
  Trash2,
  History,
  CheckCircle2,
  AlertTriangle,
  X,
  Info,
  Landmark,
  TrendingUp,
} from 'lucide-react';
import { FinancialAccount, GoalContributionRecord, SavingsGoal } from '../../types';
import { api } from '../../lib/api';
import { formatCurrency, formatDate } from '../../lib/utils';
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

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function goalStatusMeta(status?: SavingsGoal['status']): { label: string; tone: BadgeTone } {
  switch (status) {
    case 'COMPLETED':
      return { label: 'Completed', tone: 'positive' };
    case 'ON_TRACK':
      return { label: 'On Track', tone: 'info' };
    case 'BEHIND':
      return { label: 'Behind Pace', tone: 'warning' };
    default:
      return { label: 'Active', tone: 'neutral' };
  }
}

export const GoalsView: React.FC = () => {
  const { currency } = useAuth();
  const { pushToast } = useTheme();

  const [goals, setGoals] = useState<SavingsGoal[]>([]);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [summary, setSummary] = useState<{
    totalSaved: number;
    totalTarget: number;
    totalRemaining: number;
    overallProgressPercent: number;
    completedCount: number;
    activeCount: number;
    totalMonthlyCommitment: number;
    netWorthAccountingNote: string;
    overallocatedAccounts: Array<{
      accountId: string;
      accountName: string;
      accountBalance: number;
      earmarkedTotal: number;
    }>;
  } | null>(null);

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Create / Edit Goal modal
  const [isGoalModalOpen, setIsGoalModalOpen] = useState<boolean>(false);
  const [editingGoal, setEditingGoal] = useState<SavingsGoal | null>(null);
  const [goalForm, setGoalForm] = useState({
    title: '',
    targetAmount: '',
    currentAmount: '0',
    targetDate: `${new Date().getFullYear() + 1}-12-31`,
    monthlyContribution: '',
    priority: 'HIGH' as 'LOW' | 'MEDIUM' | 'HIGH',
    category: 'Emergency Fund',
    linkedAccountId: '',
  });
  const [goalIdemKey, setGoalIdemKey] = useState<string>('');
  const [goalFormError, setGoalFormError] = useState<string | null>(null);
  const [isSavingGoal, setIsSavingGoal] = useState<boolean>(false);

  // Contribute / Withdraw modal
  const [transferMode, setTransferMode] = useState<'CONTRIBUTE' | 'WITHDRAW' | null>(null);
  const [activeGoal, setActiveGoal] = useState<SavingsGoal | null>(null);
  const [transferAmount, setTransferAmount] = useState<string>('');
  const [transferAccountId, setTransferAccountId] = useState<string>('');
  const [transferNotes, setTransferNotes] = useState<string>('');
  const [transferIdemKey, setTransferIdemKey] = useState<string>('');
  const [transferError, setTransferError] = useState<string | null>(null);
  const [isSubmittingTransfer, setIsSubmittingTransfer] = useState<boolean>(false);

  // Activity History modal
  const [historyGoal, setHistoryGoal] = useState<SavingsGoal | null>(null);
  const [contributions, setContributions] = useState<GoalContributionRecord[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState<boolean>(false);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<SavingsGoal | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  const activeAccounts = useMemo(() => accounts.filter((a) => a.status !== 'CLOSED'), [accounts]);

  const loadData = useCallback(async () => {
    try {
      setIsLoading(true);
      setLoadError(null);
      const [goalsRes, accRes] = await Promise.all([
        api.getGoals(),
        api.getAccounts().catch(() => ({ accounts: [] as FinancialAccount[] })),
      ]);
      setGoals(goalsRes.goals || []);
      setSummary(goalsRes.summary || null);
      setAccounts(accRes.accounts || []);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load savings goals.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData, currency]);

  useEffect(() => {
    if (!isGoalModalOpen && !transferMode && !historyGoal && !deleteTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsGoalModalOpen(false);
        setTransferMode(null);
        setHistoryGoal(null);
        setDeleteTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isGoalModalOpen, transferMode, historyGoal, deleteTarget]);

  const openCreateModal = () => {
    setEditingGoal(null);
    setGoalFormError(null);
    setGoalIdemKey(makeIdempotencyKey('goal-create'));
    setGoalForm({
      title: '',
      targetAmount: '',
      currentAmount: '0',
      targetDate: `${new Date().getFullYear() + 1}-12-31`,
      monthlyContribution: '',
      priority: 'HIGH',
      category: 'Emergency Fund',
      linkedAccountId: '',
    });
    setIsGoalModalOpen(true);
  };

  const openEditModal = (goal: SavingsGoal) => {
    setEditingGoal(goal);
    setGoalFormError(null);
    setGoalIdemKey('');
    setGoalForm({
      title: goal.title,
      targetAmount: String(goal.targetAmount),
      currentAmount: String(goal.currentAmount),
      targetDate: goal.targetDate || '',
      monthlyContribution: String(goal.monthlyContribution || 0),
      priority: goal.priority,
      category: goal.category || 'General Savings',
      linkedAccountId: goal.linkedAccountId || '',
    });
    setIsGoalModalOpen(true);
  };

  const openTransferModal = (goal: SavingsGoal, mode: 'CONTRIBUTE' | 'WITHDRAW') => {
    setActiveGoal(goal);
    setTransferMode(mode);
    setTransferAmount('');
    setTransferAccountId('');
    setTransferNotes('');
    setTransferError(null);
    setTransferIdemKey(makeIdempotencyKey(`goal-${mode.toLowerCase()}-${goal.id}`));
  };

  const openHistoryModal = async (goal: SavingsGoal) => {
    setHistoryGoal(goal);
    setContributions([]);
    setIsLoadingHistory(true);
    try {
      const res = await api.getGoal(goal.id);
      setContributions(res.contributions || []);
    } catch {
      setContributions([]);
    } finally {
      setIsLoadingHistory(false);
    }
  };

  const handleSaveGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    setGoalFormError(null);

    if (!goalForm.title.trim()) {
      setGoalFormError('Goal title is required.');
      return;
    }
    const targetAmt = Number(goalForm.targetAmount);
    if (!Number.isFinite(targetAmt) || targetAmt <= 0) {
      setGoalFormError('Target amount must be greater than zero.');
      return;
    }
    const curAmt = Number(goalForm.currentAmount || 0);
    if (!Number.isFinite(curAmt) || curAmt < 0) {
      setGoalFormError('Current amount must be zero or positive.');
      return;
    }

    try {
      setIsSavingGoal(true);
      const payload: Partial<SavingsGoal> = {
        title: goalForm.title.trim(),
        targetAmount: targetAmt,
        currentAmount: curAmt,
        targetDate: goalForm.targetDate || undefined,
        monthlyContribution: Math.max(0, Number(goalForm.monthlyContribution) || 0),
        priority: goalForm.priority,
        category: goalForm.category.trim() || 'General Savings',
        linkedAccountId: goalForm.linkedAccountId || undefined,
      };

      if (editingGoal) {
        await api.updateGoal(editingGoal.id, payload);
        pushToast({ title: `Updated goal "${payload.title}".`, variant: 'success' });
      } else {
        await api.createGoal(payload, goalIdemKey);
        pushToast({ title: `Created goal "${payload.title}".`, variant: 'success' });
      }

      setIsGoalModalOpen(false);
      await loadData();
    } catch (err: unknown) {
      setGoalFormError(err instanceof Error ? err.message : 'Unable to save goal.');
    } finally {
      setIsSavingGoal(false);
    }
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeGoal || !transferMode) return;
    setTransferError(null);

    const amt = Number(transferAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setTransferError('Amount must be greater than zero.');
      return;
    }
    if (transferMode === 'WITHDRAW' && amt > activeGoal.currentAmount) {
      setTransferError(
        `Cannot withdraw more than the available saved balance (${formatCurrency(activeGoal.currentAmount, currency)}).`
      );
      return;
    }

    try {
      setIsSubmittingTransfer(true);
      if (transferMode === 'CONTRIBUTE') {
        await api.contributeToGoal(activeGoal.id, amt, {
          accountId: transferAccountId || undefined,
          notes: transferNotes.trim() || undefined,
          idempotencyKey: transferIdemKey,
        });
        pushToast({
          title: `Contributed ${formatCurrency(amt, currency)} to ${activeGoal.title}.`,
          variant: 'success',
        });
      } else {
        await api.withdrawFromGoal(activeGoal.id, amt, {
          accountId: transferAccountId || undefined,
          notes: transferNotes.trim() || undefined,
          idempotencyKey: transferIdemKey,
        });
        pushToast({
          title: `Withdrew ${formatCurrency(amt, currency)} from ${activeGoal.title}.`,
          variant: 'success',
        });
      }
      setTransferMode(null);
      setActiveGoal(null);
      await loadData();
    } catch (err: unknown) {
      setTransferError(err instanceof Error ? err.message : 'Operation failed.');
    } finally {
      setIsSubmittingTransfer(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      await api.deleteGoal(deleteTarget.id);
      setDeleteTarget(null);
      pushToast({ title: `Deleted goal "${deleteTarget.title}".`, variant: 'success' });
      await loadData();
    } catch (err: unknown) {
      pushToast({
        title: err instanceof Error ? err.message : 'Failed to delete goal.',
        variant: 'error',
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const inputClass =
    'w-full rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-3 py-2 text-xs text-[var(--cl-text)] placeholder:text-[var(--cl-text-muted)] focus:border-[var(--cl-primary)] focus:outline-none';

  const totalSaved = summary?.totalSaved ?? goals.reduce((s, g) => s + g.currentAmount, 0);
  const totalTarget = summary?.totalTarget ?? goals.reduce((s, g) => s + g.targetAmount, 0);
  const overallPct =
    summary?.overallProgressPercent ??
    (totalTarget > 0 ? Math.min(100, Math.round((totalSaved / totalTarget) * 100)) : 0);

  if (isLoading) {
    return (
      <div className="space-y-5 pb-12" data-testid="goals-view">
        <MetricCardsGridSkeleton count={3} />
        <MetricCardsGridSkeleton count={3} />
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-12" data-testid="goals-view">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-[var(--cl-text)]">
              Savings Goals &amp; Reserves
            </h1>
            <StatusBadge tone="positive">No Double-Counting</StatusBadge>
          </div>
          <p className="mt-0.5 text-xs text-[var(--cl-text-secondary)]">
            Track milestones, atomic contributions, and withdrawals with accurate pace projections.
          </p>
        </div>

        <Button
          variant="primary"
          size="sm"
          leftIcon={<Plus className="h-3.5 w-3.5" />}
          onClick={openCreateModal}
          data-testid="create-goal-btn"
        >
          Create Savings Goal
        </Button>
      </div>

      {/* Double-Counting Accounting Protection Disclosure */}
      <div
        data-testid="goals-accounting-notice"
        className="flex items-start gap-2.5 rounded-[var(--cl-radius-md)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-4 py-3 text-xs text-[var(--cl-text-secondary)]"
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cl-primary)]" />
        <span>
          {summary?.netWorthAccountingNote ||
            'Savings goals track earmarked targets separately from liquid account balances so Dashboard net worth never double-counts your funds.'}
        </span>
      </div>

      {/* Linked Account Over-Allocation Advisory */}
      {summary && summary.overallocatedAccounts.length > 0 && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-[var(--cl-radius-md)] border border-[var(--cl-warning-border)] bg-[var(--cl-warning-subtle)] px-4 py-3 text-xs text-[var(--cl-text)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--cl-warning)]" />
          <div>
            <strong>Earmark exceeds account balance:</strong>{' '}
            {summary.overallocatedAccounts
              .map(
                (oa) =>
                  `${oa.accountName} has ${formatCurrency(oa.earmarkedTotal, currency)} earmarked across goals vs ${formatCurrency(oa.accountBalance, currency)} current balance`
              )
              .join('; ')}
            .
          </div>
        </div>
      )}

      {loadError ? (
        <ErrorState
          title="Unable to load savings goals"
          description={loadError}
          onRetry={loadData}
        />
      ) : (
        <>
          {/* Portfolio KPI Strip */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricStatCard
              data-testid="goals-kpi-saved"
              label="Total Earmarked"
              amount={totalSaved}
              currency={currency}
              deltaText={`${overallPct}% of target`}
              deltaTone={overallPct >= 100 ? 'positive' : 'info'}
              accent="primary"
            />
            <MetricStatCard
              data-testid="goals-kpi-target"
              label="Total Goal Target"
              amount={totalTarget}
              currency={currency}
              helperText={`${goals.length} ${goals.length === 1 ? 'goal' : 'goals'} tracked`}
              accent="neutral"
            />
            <MetricStatCard
              data-testid="goals-kpi-completed"
              label="Goals Completed"
              formattedValue={`${summary?.completedCount ?? goals.filter((g) => g.isCompleted).length} / ${goals.length}`}
              deltaTone="positive"
              helperText={`${summary?.activeCount ?? goals.filter((g) => !g.isCompleted).length} active`}
              icon={<CheckCircle2 className="h-4 w-4" />}
              accent="primary"
            />
            <MetricStatCard
              data-testid="goals-kpi-velocity"
              label="Planned Monthly Pace"
              amount={
                summary?.totalMonthlyCommitment ??
                goals.reduce((s, g) => s + g.monthlyContribution, 0)
              }
              currency={currency}
              helperText="Combined monthly target"
              icon={<TrendingUp className="h-4 w-4" />}
              accent="ai"
            />
          </div>

          {goals.length === 0 ? (
            <FinancialCard padding="lg">
              <EmptyState
                icon={<Target className="h-7 w-7" />}
                title="No savings goals created yet"
                description="Set an emergency fund, down payment, or travel reserve and track every contribution and withdrawal atomically."
                actionLabel="Create First Goal"
                onAction={openCreateModal}
              />
            </FinancialCard>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {goals.map((goal) => {
                const pct =
                  goal.progressPercent ??
                  (goal.targetAmount > 0
                    ? Math.min(100, Math.round((goal.currentAmount / goal.targetAmount) * 100))
                    : 0);
                const remaining =
                  goal.remainingAmount ?? Math.max(0, goal.targetAmount - goal.currentAmount);
                const meta = goalStatusMeta(goal.status);

                return (
                  <FinancialCard
                    key={goal.id}
                    padding="md"
                    className="flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                          <StatusBadge
                            tone={
                              goal.priority === 'HIGH'
                                ? 'negative'
                                : goal.priority === 'MEDIUM'
                                  ? 'info'
                                  : 'neutral'
                            }
                          >
                            {goal.priority}
                          </StatusBadge>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-label={`History for ${goal.title}`}
                            title="Activity history"
                            onClick={() => openHistoryModal(goal)}
                            className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
                          >
                            <History className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Edit ${goal.title}`}
                            title="Edit goal"
                            onClick={() => openEditModal(goal)}
                            className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
                          >
                            <Edit2 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${goal.title}`}
                            title="Delete goal"
                            onClick={() => setDeleteTarget(goal)}
                            className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-expense-subtle)] hover:text-[var(--cl-expense)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div>
                        <h3 className="text-base font-semibold text-[var(--cl-text)]">
                          {goal.title}
                        </h3>
                        <p className="mt-0.5 text-xs text-[var(--cl-text-muted)]">
                          {goal.category || 'General Savings'}
                          {goal.targetDate ? ` · Target ${formatDate(goal.targetDate)}` : ''}
                        </p>
                        {goal.linkedAccountName && (
                          <div className="mt-1.5 inline-flex items-center gap-1 rounded border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-2 py-0.5 font-mono text-[11px] text-[var(--cl-text-secondary)]">
                            <Landmark className="h-3 w-3 text-[var(--cl-primary)]" />
                            <span>Earmarked in {goal.linkedAccountName}</span>
                          </div>
                        )}
                      </div>

                      <div>
                        <div className="flex items-baseline justify-between font-mono text-xs">
                          <span className="text-lg font-bold text-[var(--cl-text)]">
                            <CurrencyValue amount={goal.currentAmount} currency={currency} />
                          </span>
                          <span className="text-[var(--cl-text-muted)]">
                            of <CurrencyValue amount={goal.targetAmount} currency={currency} />
                          </span>
                        </div>
                        <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full border border-[var(--cl-border)] bg-[var(--cl-surface-2)]">
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${pct}%`,
                              backgroundColor: goal.isCompleted
                                ? 'var(--cl-primary)'
                                : goal.status === 'BEHIND'
                                  ? 'var(--cl-warning)'
                                  : 'var(--cl-primary)',
                            }}
                          />
                        </div>
                        <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] text-[var(--cl-text-secondary)]">
                          <span>{pct}% funded</span>
                          <span>
                            {goal.isCompleted ? (
                              'Target achieved'
                            ) : (
                              <>
                                <CurrencyValue amount={remaining} currency={currency} /> to go
                              </>
                            )}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3 border-t border-[var(--cl-border)] pt-3">
                      <div className="flex items-center justify-between font-mono text-[11px] text-[var(--cl-text-muted)]">
                        <span>
                          Plan:{' '}
                          <strong className="text-[var(--cl-text-secondary)]">
                            <CurrencyValue amount={goal.monthlyContribution} currency={currency} />
                            /mo
                          </strong>
                        </span>
                        {!goal.isCompleted && (goal.requiredMonthlyPace || 0) > 0 && (
                          <span>
                            Needed:{' '}
                            <strong className="text-[var(--cl-text-secondary)]">
                              <CurrencyValue
                                amount={goal.requiredMonthlyPace || 0}
                                currency={currency}
                              />
                              /mo
                            </strong>
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <Button
                          variant="primary"
                          size="sm"
                          className="flex-1"
                          leftIcon={<Plus className="h-3.5 w-3.5" />}
                          onClick={() => openTransferModal(goal, 'CONTRIBUTE')}
                          data-testid={`contribute-goal-${goal.id}`}
                        >
                          Contribute
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          className="flex-1"
                          leftIcon={<Minus className="h-3.5 w-3.5" />}
                          disabled={goal.currentAmount <= 0}
                          onClick={() => openTransferModal(goal, 'WITHDRAW')}
                          data-testid={`withdraw-goal-${goal.id}`}
                        >
                          Withdraw
                        </Button>
                      </div>
                    </div>
                  </FinancialCard>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Create / Edit Goal Modal */}
      {isGoalModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="goal-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsGoalModalOpen(false);
          }}
        >
          <div className="cl-card w-full max-w-lg overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2 id="goal-modal-title" className="text-base font-semibold text-[var(--cl-text)]">
                  {editingGoal ? 'Edit Savings Goal' : 'Create Savings Goal'}
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  Define target amount, deadline, monthly plan, and optional earmarked account.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close goal dialog"
                onClick={() => setIsGoalModalOpen(false)}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveGoal} className="max-h-[78vh] space-y-4 overflow-y-auto p-5">
              {goalFormError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[var(--cl-radius-sm)] border border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] px-3 py-2 text-xs text-[var(--cl-expense)]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{goalFormError}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="goal-title-input"
                  className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  Goal Title
                </label>
                <input
                  id="goal-title-input"
                  type="text"
                  required
                  value={goalForm.title}
                  onChange={(e) => setGoalForm({ ...goalForm, title: e.target.value })}
                  placeholder="e.g. 6-Month Emergency Reserve"
                  className={inputClass}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="goal-target-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Target Amount ({currency})
                  </label>
                  <input
                    id="goal-target-input"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={goalForm.targetAmount}
                    onChange={(e) => setGoalForm({ ...goalForm, targetAmount: e.target.value })}
                    placeholder="10000.00"
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div>
                  <label
                    htmlFor="goal-current-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Starting Saved Amount ({currency})
                  </label>
                  <input
                    id="goal-current-input"
                    type="number"
                    step="0.01"
                    min="0"
                    value={goalForm.currentAmount}
                    onChange={(e) => setGoalForm({ ...goalForm, currentAmount: e.target.value })}
                    className={`${inputClass} font-mono`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="goal-date-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Target Date
                  </label>
                  <input
                    id="goal-date-input"
                    type="date"
                    value={goalForm.targetDate}
                    onChange={(e) => setGoalForm({ ...goalForm, targetDate: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label
                    htmlFor="goal-monthly-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Monthly Contribution Plan
                  </label>
                  <input
                    id="goal-monthly-input"
                    type="number"
                    step="0.01"
                    min="0"
                    value={goalForm.monthlyContribution}
                    onChange={(e) =>
                      setGoalForm({ ...goalForm, monthlyContribution: e.target.value })
                    }
                    placeholder="500.00"
                    className={`${inputClass} font-mono`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="goal-priority-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Priority
                  </label>
                  <select
                    id="goal-priority-input"
                    value={goalForm.priority}
                    onChange={(e) =>
                      setGoalForm({
                        ...goalForm,
                        priority: e.target.value as 'LOW' | 'MEDIUM' | 'HIGH',
                      })
                    }
                    className={inputClass}
                  >
                    <option value="HIGH">High</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="LOW">Low</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="goal-category-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Category
                  </label>
                  <input
                    id="goal-category-input"
                    type="text"
                    value={goalForm.category}
                    onChange={(e) => setGoalForm({ ...goalForm, category: e.target.value })}
                    placeholder="Emergency Fund, Travel, Home"
                    className={inputClass}
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="goal-linked-account"
                  className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  Earmarked Account (Optional)
                </label>
                <select
                  id="goal-linked-account"
                  value={goalForm.linkedAccountId}
                  onChange={(e) => setGoalForm({ ...goalForm, linkedAccountId: e.target.value })}
                  className={inputClass}
                >
                  <option value="">No specific account linked</option>
                  {activeAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({formatCurrency(acc.currentBalance, acc.currency)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--cl-border)] pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsGoalModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isLoading={isSavingGoal}
                  data-testid="submit-goal-btn"
                >
                  {editingGoal ? 'Save Changes' : 'Create Goal'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Contribute / Withdraw Modal */}
      {transferMode && activeGoal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="goal-transfer-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setTransferMode(null);
              setActiveGoal(null);
            }
          }}
        >
          <div className="cl-card w-full max-w-md overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2
                  id="goal-transfer-title"
                  className="text-base font-semibold text-[var(--cl-text)]"
                >
                  {transferMode === 'CONTRIBUTE' ? 'Contribute to Goal' : 'Withdraw from Goal'}
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  {activeGoal.title} · Saved: {formatCurrency(activeGoal.currentAmount, currency)}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close transfer dialog"
                onClick={() => {
                  setTransferMode(null);
                  setActiveGoal(null);
                }}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitTransfer} className="space-y-4 p-5">
              {transferError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[var(--cl-radius-sm)] border border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] px-3 py-2 text-xs text-[var(--cl-expense)]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{transferError}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="goal-transfer-amount"
                  className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  Amount ({currency})
                </label>
                <input
                  id="goal-transfer-amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={transferAmount}
                  onChange={(e) => setTransferAmount(e.target.value)}
                  placeholder="0.00"
                  className={`${inputClass} font-mono`}
                />
              </div>

              <div>
                <label
                  htmlFor="goal-transfer-account"
                  className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  {transferMode === 'CONTRIBUTE'
                    ? 'Funding Mode / Source Account'
                    : 'Return Destination Account'}
                </label>
                <select
                  id="goal-transfer-account"
                  value={transferAccountId}
                  onChange={(e) => setTransferAccountId(e.target.value)}
                  className={inputClass}
                >
                  <option value="">
                    {transferMode === 'CONTRIBUTE'
                      ? 'Earmark only (do not alter liquid account balance)'
                      : 'Release earmark only (no account balance credit)'}
                  </option>
                  {activeAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {transferMode === 'CONTRIBUTE' ? 'Debit' : 'Credit'} {acc.name} (
                      {formatCurrency(acc.currentBalance, acc.currency)})
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-[var(--cl-text-muted)]">
                  Linked account updates post as ledger adjustments so your Monthly Expenses and
                  Budgets are never distorted.
                </p>
              </div>

              <div>
                <label
                  htmlFor="goal-transfer-notes"
                  className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  Notes (Optional)
                </label>
                <input
                  id="goal-transfer-notes"
                  type="text"
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  placeholder="e.g. Monthly bonus allocation"
                  className={inputClass}
                />
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--cl-border)] pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setTransferMode(null);
                    setActiveGoal(null);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant={transferMode === 'WITHDRAW' ? 'secondary' : 'primary'}
                  size="sm"
                  isLoading={isSubmittingTransfer}
                  data-testid="submit-goal-transfer-btn"
                >
                  {transferMode === 'CONTRIBUTE' ? 'Confirm Contribution' : 'Confirm Withdrawal'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Goal Contribution & Withdrawal Activity History Modal */}
      {historyGoal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="goal-history-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setHistoryGoal(null);
          }}
        >
          <div className="cl-card w-full max-w-lg overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2
                  id="goal-history-title"
                  className="text-base font-semibold text-[var(--cl-text)]"
                >
                  Goal Activity Ledger
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)]">{historyGoal.title}</p>
              </div>
              <button
                type="button"
                aria-label="Close goal history"
                onClick={() => setHistoryGoal(null)}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="max-h-[65vh] overflow-y-auto p-5 text-xs">
              {isLoadingHistory ? (
                <p className="py-6 text-center text-[var(--cl-text-muted)]">Loading activity...</p>
              ) : contributions.length === 0 ? (
                <p className="py-6 text-center text-[var(--cl-text-muted)]">
                  No contributions or withdrawals recorded yet.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--cl-border)]">
                  {contributions.map((entry) => (
                    <li key={entry.id} className="flex items-center justify-between py-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <StatusBadge
                            tone={entry.entryType === 'WITHDRAWAL' ? 'warning' : 'positive'}
                          >
                            {entry.entryType === 'WITHDRAWAL' ? 'Withdrawal' : 'Contribution'}
                          </StatusBadge>
                          <span className="font-mono text-[var(--cl-text-muted)]">
                            {formatDate(entry.date)}
                          </span>
                        </div>
                        {entry.notes && (
                          <p className="mt-1 text-[11px] text-[var(--cl-text-secondary)]">
                            {entry.notes}
                          </p>
                        )}
                      </div>
                      <span
                        className={`font-mono text-sm font-semibold tabular-nums ${
                          entry.entryType === 'WITHDRAWAL'
                            ? 'text-[var(--cl-warning)]'
                            : 'text-[var(--cl-primary)]'
                        }`}
                      >
                        {entry.entryType === 'WITHDRAWAL' ? '-' : '+'}
                        <CurrencyValue amount={entry.amount} currency={currency} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex justify-end border-t border-[var(--cl-border)] px-5 py-3.5">
              <Button variant="secondary" size="sm" onClick={() => setHistoryGoal(null)}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Accessible Delete Goal Confirmation */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-goal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeleteTarget(null);
          }}
        >
          <div className="cl-card w-full max-w-md p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="rounded-lg bg-[var(--cl-expense-subtle)] p-2 text-[var(--cl-expense)]">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h2
                  id="delete-goal-title"
                  className="text-base font-semibold text-[var(--cl-text)]"
                >
                  Delete Savings Goal?
                </h2>
                <p className="mt-1 text-xs text-[var(--cl-text-secondary)]">
                  Removing <strong className="text-[var(--cl-text)]">{deleteTarget.title}</strong>{' '}
                  deletes its milestone target and activity log. Existing bank account balances are
                  not altered.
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
                data-testid="confirm-delete-goal-btn"
              >
                Delete Goal
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
