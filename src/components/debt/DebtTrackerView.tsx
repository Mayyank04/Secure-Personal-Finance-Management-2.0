import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Percent,
  Calendar,
  CreditCard,
  TrendingDown,
  Plus,
  RefreshCw,
  Trash2,
  Edit2,
  CheckCircle2,
  Home,
  GraduationCap,
  Car,
  User,
  Check,
  Info,
  Calculator,
  X,
  AlertTriangle,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { api } from '../../lib/api';
import {
  Loan,
  LoanType,
  LoanRateType,
  FinancialAccount,
  LoanAmortizationSchedule,
  LoanPrepaymentScenario,
} from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { formatCurrency } from '../../lib/utils';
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

const LOAN_TYPE_LABELS: Record<LoanType, string> = {
  HOME_LOAN: 'Home Loan',
  EDUCATION_LOAN: 'Education Loan',
  PERSONAL_LOAN: 'Personal Loan',
  VEHICLE_LOAN: 'Vehicle Loan',
  CREDIT_CARD: 'Credit Card',
  CREDIT_CARD_DEBT: 'Credit Card',
  OTHER: 'Other Liability',
  OTHER_DEBT: 'Other Liability',
};

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getLoanIcon(type: LoanType) {
  switch (type) {
    case 'HOME_LOAN':
      return Home;
    case 'EDUCATION_LOAN':
      return GraduationCap;
    case 'VEHICLE_LOAN':
      return Car;
    case 'CREDIT_CARD':
    case 'CREDIT_CARD_DEBT':
      return CreditCard;
    default:
      return User;
  }
}

function getStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'CLOSED':
    case 'PAID_OFF':
      return 'positive';
    case 'DEFAULTED':
      return 'negative';
    default:
      return 'info';
  }
}

interface LoanSummaryState {
  totalPrincipal: number;
  totalOutstanding: number;
  totalMonthlyEmi: number;
  weightedInterestRate: number;
  activeLoansCount: number;
  closedLoansCount: number;
  debtToIncomeRatio: number | null;
  estimatedMonthlyIncome: number | null;
  lenderDisclaimer: string;
  roundingPolicy: string;
}

const DEFAULT_SUMMARY: LoanSummaryState = {
  totalPrincipal: 0,
  totalOutstanding: 0,
  totalMonthlyEmi: 0,
  weightedInterestRate: 0,
  activeLoansCount: 0,
  closedLoansCount: 0,
  debtToIncomeRatio: null,
  estimatedMonthlyIncome: null,
  lenderDisclaimer:
    'Estimated repayment projection for personal planning only; actual lender interest accrual, day-count conventions, fees, and payoff quotes may differ.',
  roundingPolicy:
    'Exact minor-unit (1/100) monthly compounding with half-up cent rounding per period; the final installment reconciles exact residual principal to 0.00.',
};

export const DebtTrackerView: React.FC = () => {
  const { currency } = useAuth();
  const { pushToast } = useTheme();

  const [loans, setLoans] = useState<Loan[]>([]);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [summary, setSummary] = useState<LoanSummaryState>(DEFAULT_SUMMARY);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'CLOSED'>('ALL');

  // Create / Edit modal state
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [editingLoan, setEditingLoan] = useState<Loan | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSavingLoan, setIsSavingLoan] = useState<boolean>(false);
  const [formState, setFormState] = useState({
    loanName: '',
    lender: '',
    loanType: 'PERSONAL_LOAN' as LoanType,
    rateType: 'FIXED' as LoanRateType,
    principal: '',
    outstandingBalance: '',
    interestRate: '',
    tenureMonths: '60',
    remainingMonths: '60',
    emi: '',
    dueDate: '5',
    startDate: new Date().toISOString().split('T')[0],
    maturityDate: new Date(Date.now() + 365 * 5 * 86400000).toISOString().split('T')[0],
    notes: '',
  });

  // Payment modal state
  const [payingLoan, setPayingLoan] = useState<Loan | null>(null);
  const [emiAmount, setEmiAmount] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<'AMORTIZED_INSTALLMENT' | 'PRINCIPAL_REDUCTION'>(
    'AMORTIZED_INSTALLMENT'
  );
  const [payAccountId, setPayAccountId] = useState<string>('');
  const [payNotes, setPayNotes] = useState<string>('');
  const [payError, setPayError] = useState<string | null>(null);
  const [isSubmittingEmi, setIsSubmittingEmi] = useState<boolean>(false);

  // Delete confirmation modal state
  const [deletingLoan, setDeletingLoan] = useState<Loan | null>(null);
  const [isDeletingLoan, setIsDeletingLoan] = useState<boolean>(false);

  // Amortization & Prepayment Simulator modal state
  const [scheduleLoan, setScheduleLoan] = useState<Loan | null>(null);
  const [amortization, setAmortization] = useState<LoanAmortizationSchedule | null>(null);
  const [isLoadingSchedule, setIsLoadingSchedule] = useState<boolean>(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [extraLumpSum, setExtraLumpSum] = useState<string>('');
  const [extraMonthlyPayment, setExtraMonthlyPayment] = useState<string>('');
  const [prepaymentResult, setPrepaymentResult] = useState<LoanPrepaymentScenario | null>(null);
  const [isSimulating, setIsSimulating] = useState<boolean>(false);

  const activeAccounts = useMemo(() => accounts.filter((a) => a.status !== 'CLOSED'), [accounts]);

  const fetchLoans = useCallback(async () => {
    try {
      setIsLoading(true);
      setLoadError(null);
      const [res, accRes] = await Promise.all([api.getLoans(), api.getAccounts()]);
      setLoans(res.loans || []);
      setSummary({
        ...DEFAULT_SUMMARY,
        ...(res.summary || {}),
        closedLoansCount: res.summary?.closedLoansCount ?? 0,
        estimatedMonthlyIncome: res.summary?.estimatedMonthlyIncome ?? null,
      });
      setAccounts(accRes.accounts || []);
    } catch (err: any) {
      setLoadError(err?.message || 'Unable to load debt and loan portfolio.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchLoans();
  }, [fetchLoans]);

  const filteredLoans = useMemo(() => {
    if (statusFilter === 'ACTIVE') return loans.filter((l) => l.status === 'ACTIVE');
    if (statusFilter === 'CLOSED') {
      return loans.filter((l) => l.status === 'CLOSED' || l.status === 'PAID_OFF');
    }
    return loans;
  }, [loans, statusFilter]);

  const handleOpenCreateModal = () => {
    setEditingLoan(null);
    setFormError(null);
    setFormState({
      loanName: '',
      lender: '',
      loanType: 'PERSONAL_LOAN',
      rateType: 'FIXED',
      principal: '',
      outstandingBalance: '',
      interestRate: '',
      tenureMonths: '60',
      remainingMonths: '60',
      emi: '',
      dueDate: '5',
      startDate: new Date().toISOString().split('T')[0],
      maturityDate: new Date(Date.now() + 365 * 5 * 86400000).toISOString().split('T')[0],
      notes: '',
    });
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (loan: Loan) => {
    setEditingLoan(loan);
    setFormError(null);
    setFormState({
      loanName: loan.loanName,
      lender: loan.lender,
      loanType: loan.loanType,
      rateType: loan.rateType || 'FIXED',
      principal: loan.principal.toString(),
      outstandingBalance: loan.outstandingBalance.toString(),
      interestRate: loan.interestRate.toString(),
      tenureMonths: String(loan.tenureMonths || 60),
      remainingMonths: String(loan.remainingMonths ?? loan.tenureMonths ?? 60),
      emi: loan.emi.toString(),
      dueDate: loan.dueDate,
      startDate: loan.startDate,
      maturityDate: loan.maturityDate,
      notes: loan.notes || '',
    });
    setIsModalOpen(true);
  };

  const handleSaveLoan = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const principalVal = Number(formState.principal);
    const outstandingVal =
      formState.outstandingBalance.trim() !== ''
        ? Number(formState.outstandingBalance)
        : principalVal;
    const rateVal = Number(formState.interestRate);
    const tenureVal = Number(formState.tenureMonths);
    const remainingVal =
      formState.remainingMonths.trim() !== '' ? Number(formState.remainingMonths) : tenureVal;

    if (!Number.isFinite(principalVal) || principalVal <= 0) {
      setFormError('Principal amount must be greater than zero.');
      return;
    }
    if (!Number.isFinite(outstandingVal) || outstandingVal < 0) {
      setFormError('Outstanding balance must be zero or greater.');
      return;
    }
    if (!Number.isFinite(rateVal) || rateVal < 0 || rateVal > 100) {
      setFormError('Annual interest rate (APR) must be between 0% and 100%.');
      return;
    }
    if (!Number.isInteger(tenureVal) || tenureVal < 1 || tenureVal > 600) {
      setFormError('Repayment tenure must be a whole number between 1 and 600 months.');
      return;
    }
    if (!Number.isInteger(remainingVal) || remainingVal < 0 || remainingVal > tenureVal) {
      setFormError(`Remaining months must be between 0 and ${tenureVal}.`);
      return;
    }

    const payload: Record<string, any> = {
      loanName: formState.loanName.trim(),
      lender: formState.lender.trim(),
      loanType: formState.loanType,
      rateType: formState.rateType,
      principal: principalVal,
      outstandingBalance: outstandingVal,
      interestRate: rateVal,
      tenureMonths: tenureVal,
      remainingMonths: remainingVal,
      dueDate: formState.dueDate.trim() || '5',
      startDate: formState.startDate,
      maturityDate: formState.maturityDate,
      notes: formState.notes.trim() || undefined,
    };

    if (formState.emi.trim() !== '') {
      const emiVal = Number(formState.emi);
      if (!Number.isFinite(emiVal) || (outstandingVal > 0 && emiVal <= 0)) {
        setFormError('Monthly EMI must be greater than zero, or leave blank to auto-calculate.');
        return;
      }
      payload.emi = emiVal;
    }

    try {
      setIsSavingLoan(true);
      if (editingLoan) {
        await api.updateLoan(editingLoan.id, payload);
        pushToast({ title: `Updated "${payload.loanName}"`, variant: 'success' });
      } else {
        await api.createLoan(payload, makeIdempotencyKey('loan-create'));
        pushToast({ title: `Added "${payload.loanName}" to debt ledger`, variant: 'success' });
      }
      setIsModalOpen(false);
      await fetchLoans();
    } catch (err: any) {
      setFormError(err?.message || 'Unable to save loan record.');
    } finally {
      setIsSavingLoan(false);
    }
  };

  const openPaymentModal = (loan: Loan) => {
    setPayingLoan(loan);
    setPayError(null);
    setPayNotes('');
    setPaymentMode(loan.interestRate === 0 ? 'PRINCIPAL_REDUCTION' : 'AMORTIZED_INSTALLMENT');
    const suggested = Math.min(
      loan.emi > 0 ? loan.emi : loan.outstandingBalance,
      loan.outstandingBalance
    );
    setEmiAmount(String(suggested));
    setPayAccountId(activeAccounts[0]?.id || '');
  };

  const paymentPreview = useMemo(() => {
    if (!payingLoan) return null;
    const amt = Number(emiAmount);
    if (!Number.isFinite(amt) || amt <= 0) return null;
    const bal = payingLoan.outstandingBalance;
    if (paymentMode === 'PRINCIPAL_REDUCTION') {
      const exceeds = amt > bal;
      const principalComponent = exceeds ? 0 : amt;
      return {
        exceeds,
        maxPayoff: bal,
        interestComponent: 0,
        principalComponent,
        newBalance: Math.max(0, Number((bal - principalComponent).toFixed(2))),
      };
    }
    const accruedInterest =
      payingLoan.interestRate === 0
        ? 0
        : Math.round(bal * 100 * (payingLoan.interestRate / 100 / 12)) / 100;
    const maxPayoff = Number((bal + accruedInterest).toFixed(2));
    const exceeds = amt > maxPayoff;
    const interestComponent = Math.min(amt, accruedInterest);
    const principalComponent = exceeds
      ? 0
      : Math.max(0, Number((amt - interestComponent).toFixed(2)));
    return {
      exceeds,
      maxPayoff,
      interestComponent,
      principalComponent,
      newBalance: Math.max(0, Number((bal - principalComponent).toFixed(2))),
    };
  }, [payingLoan, emiAmount, paymentMode]);

  const handleConfirmPayEmi = async () => {
    if (!payingLoan) return;
    setPayError(null);
    const amt = Number(emiAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setPayError('Enter a valid positive payment amount.');
      return;
    }
    if (paymentPreview?.exceeds) {
      setPayError(
        `Payment exceeds maximum payoff amount (${formatCurrency(paymentPreview.maxPayoff, currency)}).`
      );
      return;
    }

    try {
      setIsSubmittingEmi(true);
      const res = await api.recordLoanPayment(
        payingLoan.id,
        {
          paymentAmount: amt,
          accountId: payAccountId || undefined,
          paymentMethod: 'Bank Transfer',
          paymentMode,
          notes: payNotes.trim() || `Repayment for ${payingLoan.loanName}`,
        },
        makeIdempotencyKey(`loan-pay-${payingLoan.id}`)
      );
      pushToast({
        title: res.allocation?.isFullPayoff
          ? `"${payingLoan.loanName}" paid off and closed`
          : `Recorded ${formatCurrency(amt, currency)} payment for ${payingLoan.loanName}`,
        variant: 'success',
      });
      setPayingLoan(null);
      await fetchLoans();
    } catch (err: any) {
      setPayError(err?.message || 'Failed to record loan payment.');
    } finally {
      setIsSubmittingEmi(false);
    }
  };

  const handleDeleteLoan = async () => {
    if (!deletingLoan) return;
    try {
      setIsDeletingLoan(true);
      await api.deleteLoan(deletingLoan.id);
      pushToast({ title: `Deleted loan "${deletingLoan.loanName}"`, variant: 'info' });
      setDeletingLoan(null);
      await fetchLoans();
    } catch (err: any) {
      pushToast({ title: err?.message || 'Failed to delete loan', variant: 'error' });
    } finally {
      setIsDeletingLoan(false);
    }
  };

  const handleOpenSchedule = async (loan: Loan) => {
    setScheduleLoan(loan);
    setAmortization(null);
    setPrepaymentResult(null);
    setExtraLumpSum('');
    setExtraMonthlyPayment('');
    setScheduleError(null);
    setIsLoadingSchedule(true);
    try {
      const res = await api.getLoanAmortization(loan.id);
      setAmortization(res.amortization);
    } catch (err: any) {
      setScheduleError(err?.message || 'Unable to compute amortization schedule.');
    } finally {
      setIsLoadingSchedule(false);
    }
  };

  const handleRunPrepaymentSimulation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scheduleLoan) return;
    setScheduleError(null);
    const lumpVal = extraLumpSum.trim() ? Number(extraLumpSum) : 0;
    const monthlyVal = extraMonthlyPayment.trim() ? Number(extraMonthlyPayment) : 0;
    if (
      !Number.isFinite(lumpVal) ||
      lumpVal < 0 ||
      !Number.isFinite(monthlyVal) ||
      monthlyVal < 0
    ) {
      setScheduleError('Prepayment amounts must be non-negative numbers.');
      return;
    }
    try {
      setIsSimulating(true);
      const res = await api.simulateLoanPrepayment(scheduleLoan.id, {
        extraLumpSum: lumpVal,
        extraMonthlyPayment: monthlyVal,
      });
      setPrepaymentResult(res.simulation);
      setAmortization(res.acceleratedSchedule);
    } catch (err: any) {
      setScheduleError(err?.message || 'Unable to simulate prepayment scenario.');
    } finally {
      setIsSimulating(false);
    }
  };

  const chartData = useMemo(() => {
    if (!amortization?.schedule?.length) return [];
    const sched = amortization.schedule;
    // Sample evenly if > 48 installments so the chart stays crisp and readable
    const step = sched.length > 48 ? Math.ceil(sched.length / 48) : 1;
    const points = sched
      .filter((_, idx) => idx % step === 0 || idx === sched.length - 1)
      .map((row) => ({
        installment: `#${row.installmentNumber}`,
        date: row.dueDate,
        balance: row.closingBalance,
        principal: row.principal,
        interest: row.interest,
      }));
    return points;
  }, [amortization]);

  const dtiTone: BadgeTone = useMemo(() => {
    if (summary.debtToIncomeRatio === null) return 'neutral';
    if (summary.debtToIncomeRatio <= 35) return 'positive';
    if (summary.debtToIncomeRatio <= 50) return 'warning';
    return 'negative';
  }, [summary.debtToIncomeRatio]);

  return (
    <div className="space-y-6" data-testid="debt-tracker-view">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[var(--cl-text)] tracking-tight">
            Debt &amp; Loan Payoff
          </h1>
          <p className="text-xs sm:text-sm text-[var(--cl-text-secondary)] mt-1">
            Reducing-balance amortization schedules, prepayment savings, and account-reconciled
            repayments.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <Button
            variant="secondary"
            size="sm"
            onClick={fetchLoans}
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />}
          >
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleOpenCreateModal}
            leftIcon={<Plus className="w-4 h-4" />}
            data-testid="add-loan-btn"
          >
            Add Loan
          </Button>
        </div>
      </div>

      {/* Explicit Lender Estimation Disclosure */}
      <div
        className="flex items-start gap-3 px-4 py-3 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface)] text-xs text-[var(--cl-text-secondary)]"
        role="note"
        data-testid="lender-disclaimer-banner"
      >
        <Info className="w-4 h-4 text-[var(--cl-info)] shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <span className="font-semibold text-[var(--cl-text)]">Planning Projection Notice: </span>
          {summary.lenderDisclaimer}
        </p>
      </div>

      {/* KPI Cards */}
      {isLoading ? (
        <MetricCardsGridSkeleton count={4} />
      ) : loadError ? (
        <ErrorState
          title="Unable to load debt portfolio"
          description={loadError}
          onRetry={fetchLoans}
        />
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricStatCard
              label="Total Outstanding"
              amount={summary.totalOutstanding}
              currency={currency}
              accent={summary.totalOutstanding > 0 ? 'expense' : 'primary'}
              icon={<TrendingDown className="w-4 h-4" />}
              helperText={`Sanctioned principal: ${formatCurrency(summary.totalPrincipal, currency)}`}
              data-testid="kpi-total-outstanding"
            />
            <MetricStatCard
              label="Monthly EMI Commitment"
              amount={summary.totalMonthlyEmi}
              currency={currency}
              accent="neutral"
              icon={<Calendar className="w-4 h-4" />}
              helperText={`${summary.activeLoansCount} active ${summary.activeLoansCount === 1 ? 'facility' : 'facilities'}${summary.closedLoansCount > 0 ? ` · ${summary.closedLoansCount} paid off` : ''}`}
              data-testid="kpi-monthly-emi"
            />
            <MetricStatCard
              label="Weighted APR"
              formattedValue={`${summary.weightedInterestRate.toFixed(2)}%`}
              accent={summary.weightedInterestRate === 0 ? 'primary' : 'warning'}
              icon={<Percent className="w-4 h-4" />}
              helperText={
                summary.activeLoansCount === 0
                  ? 'No active interest-bearing loans'
                  : summary.weightedInterestRate === 0
                    ? 'Zero-interest active portfolio'
                    : 'Weighted by active balance'
              }
              data-testid="kpi-weighted-apr"
            />
            <MetricStatCard
              label="Debt-to-Income (DTI)"
              formattedValue={
                summary.debtToIncomeRatio !== null ? `${summary.debtToIncomeRatio}%` : '—'
              }
              deltaText={
                summary.debtToIncomeRatio !== null
                  ? summary.debtToIncomeRatio <= 35
                    ? 'Healthy'
                    : summary.debtToIncomeRatio <= 50
                      ? 'Elevated'
                      : 'High'
                  : undefined
              }
              deltaTone={dtiTone}
              accent={
                dtiTone === 'negative' ? 'expense' : dtiTone === 'warning' ? 'warning' : 'primary'
              }
              icon={<CheckCircle2 className="w-4 h-4" />}
              helperText={
                summary.estimatedMonthlyIncome !== null
                  ? `Avg income: ${formatCurrency(summary.estimatedMonthlyIncome, currency)}/mo`
                  : 'Record income transactions to compute DTI'
              }
              data-testid="kpi-dti"
            />
          </div>

          {/* Filter Bar */}
          {loans.length > 0 && (
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--cl-surface)] border border-[var(--cl-border)]">
                {(['ALL', 'ACTIVE', 'CLOSED'] as const).map((tab) => {
                  const active = statusFilter === tab;
                  const count =
                    tab === 'ALL'
                      ? loans.length
                      : tab === 'ACTIVE'
                        ? loans.filter((l) => l.status === 'ACTIVE').length
                        : loans.filter((l) => l.status === 'CLOSED' || l.status === 'PAID_OFF')
                            .length;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setStatusFilter(tab)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                        active
                          ? 'bg-[var(--cl-surface-2)] text-[var(--cl-text)] shadow-xs'
                          : 'text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]'
                      }`}
                    >
                      {tab === 'ALL' ? 'All Loans' : tab === 'ACTIVE' ? 'Active' : 'Paid Off'} (
                      {count})
                    </button>
                  );
                })}
              </div>
              <span className="text-xs text-[var(--cl-text-muted)]">
                Payments update both loan principal and linked account balance atomically.
              </span>
            </div>
          )}

          {/* Loan List or Empty State */}
          {filteredLoans.length === 0 ? (
            <FinancialCard padding="lg">
              <EmptyState
                icon={<CheckCircle2 className="w-6 h-6" />}
                title={
                  loans.length === 0
                    ? 'No tracked loans or debt liabilities'
                    : 'No loans match this filter'
                }
                description={
                  loans.length === 0
                    ? 'Add a fixed-rate, variable-rate, or 0% APR installment loan to project amortization schedules and track repayments.'
                    : 'Switch the status filter above to view your other tracked facilities.'
                }
                actionLabel={loans.length === 0 ? 'Add First Loan' : undefined}
                onAction={loans.length === 0 ? handleOpenCreateModal : undefined}
              />
            </FinancialCard>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {filteredLoans.map((loan) => {
                const Icon = getLoanIcon(loan.loanType);
                const paidPrincipal = Math.max(0, loan.principal - loan.outstandingBalance);
                const payoffPct =
                  loan.principal > 0
                    ? Math.min(100, Math.max(0, Math.round((paidPrincipal / loan.principal) * 100)))
                    : loan.outstandingBalance === 0
                      ? 100
                      : 0;
                const isClosed =
                  loan.status === 'CLOSED' ||
                  loan.status === 'PAID_OFF' ||
                  loan.outstandingBalance <= 0;

                return (
                  <FinancialCard
                    key={loan.id}
                    padding="md"
                    className="flex flex-col justify-between gap-4 hover:border-[var(--cl-border-strong)]"
                  >
                    <div className="space-y-4">
                      {/* Card Header */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] flex items-center justify-center text-[var(--cl-primary)] shrink-0">
                            <Icon className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h3 className="text-sm font-semibold text-[var(--cl-text)] truncate">
                                {loan.loanName}
                              </h3>
                              <StatusBadge tone={getStatusTone(loan.status)}>
                                {isClosed ? 'Paid Off' : loan.status}
                              </StatusBadge>
                              <StatusBadge
                                tone={loan.rateType === 'VARIABLE' ? 'warning' : 'neutral'}
                              >
                                {loan.rateType === 'VARIABLE' ? 'Variable APR' : 'Fixed APR'}
                              </StatusBadge>
                            </div>
                            <p className="text-xs text-[var(--cl-text-secondary)] mt-0.5 truncate">
                              {loan.lender} · {LOAN_TYPE_LABELS[loan.loanType] || loan.loanType}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleOpenEditModal(loan)}
                            aria-label={`Edit ${loan.loanName}`}
                            className="p-1.5 rounded-lg text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingLoan(loan)}
                            aria-label={`Delete ${loan.loanName}`}
                            className="p-1.5 rounded-lg text-[var(--cl-text-muted)] hover:text-[var(--cl-expense)] hover:bg-[var(--cl-expense-subtle)] transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Balance & Progress Block */}
                      <div className="p-4 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] space-y-3">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-xs text-[var(--cl-text-secondary)] font-medium">
                            Outstanding Principal
                          </span>
                          <CurrencyValue
                            amount={loan.outstandingBalance}
                            currency={currency}
                            className={`text-base font-bold ${
                              isClosed ? 'text-[var(--cl-primary)]' : 'text-[var(--cl-expense)]'
                            }`}
                          />
                        </div>

                        <div>
                          <div className="flex items-center justify-between text-[11px] text-[var(--cl-text-muted)] mb-1.5">
                            <span>
                              Cleared: {formatCurrency(paidPrincipal, currency)} of{' '}
                              {formatCurrency(loan.principal, currency)}
                            </span>
                            <span className="font-mono font-semibold text-[var(--cl-primary)]">
                              {payoffPct}%
                            </span>
                          </div>
                          <div className="h-2 rounded-full bg-[var(--cl-bg)] overflow-hidden border border-[var(--cl-border)]">
                            <div
                              className="h-full bg-[var(--cl-primary)] rounded-full transition-all duration-300"
                              style={{ width: `${payoffPct}%` }}
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[var(--cl-border)] text-xs">
                          <div>
                            <div className="text-[11px] text-[var(--cl-text-muted)]">
                              Monthly EMI
                            </div>
                            <div className="font-mono font-semibold text-[var(--cl-text)] mt-0.5 tabular-nums">
                              {formatCurrency(loan.emi, currency)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-[var(--cl-text-muted)]">
                              Interest Rate
                            </div>
                            <div className="font-mono font-semibold text-[var(--cl-text)] mt-0.5 tabular-nums">
                              {loan.interestRate === 0 ? '0% APR' : `${loan.interestRate}% p.a.`}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-[var(--cl-text-muted)]">Remaining</div>
                            <div className="font-mono font-semibold text-[var(--cl-text)] mt-0.5 tabular-nums">
                              {loan.remainingMonths} / {loan.tenureMonths} mo
                            </div>
                          </div>
                        </div>
                      </div>

                      {loan.rateType === 'VARIABLE' && !isClosed && (
                        <div className="flex items-center gap-2 text-[11px] text-[var(--cl-warning)] bg-[var(--cl-warning-subtle)] border border-[var(--cl-warning-border)] rounded-lg px-3 py-2">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            Variable-rate facility: projected schedule assumes current{' '}
                            {loan.interestRate}% APR and will shift on benchmark resets.
                          </span>
                        </div>
                      )}

                      {loan.notes && (
                        <p className="text-xs text-[var(--cl-text-secondary)] bg-[var(--cl-surface-2)] px-3 py-2 rounded-lg border border-[var(--cl-border)]">
                          {loan.notes}
                        </p>
                      )}
                    </div>

                    {/* Footer Actions */}
                    <div className="pt-3 border-t border-[var(--cl-border)] flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11px] text-[var(--cl-text-muted)]">
                        Due: {loan.dueDate} · Matures {loan.maturityDate}
                      </span>

                      <div className="flex items-center gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleOpenSchedule(loan)}
                          leftIcon={<Calculator className="w-3.5 h-3.5" />}
                          data-testid={`loan-schedule-btn-${loan.id}`}
                        >
                          Schedule &amp; Prepay
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={isClosed}
                          onClick={() => openPaymentModal(loan)}
                          leftIcon={<Check className="w-3.5 h-3.5" />}
                          data-testid={`loan-pay-btn-${loan.id}`}
                        >
                          {isClosed ? 'Paid Off' : 'Record Payment'}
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

      {/* Amortization Schedule & Prepayment Simulator Modal */}
      {scheduleLoan && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label={`Amortization schedule for ${scheduleLoan.loanName}`}
          data-testid="amortization-modal"
        >
          <div className="cl-card max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--cl-border)] shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base font-bold text-[var(--cl-text)] truncate">
                    {scheduleLoan.loanName} — Amortization &amp; Prepayment
                  </h2>
                  <StatusBadge tone={scheduleLoan.rateType === 'VARIABLE' ? 'warning' : 'neutral'}>
                    {scheduleLoan.rateType === 'VARIABLE' ? 'Variable APR' : 'Fixed APR'} ·{' '}
                    {scheduleLoan.interestRate}%
                  </StatusBadge>
                </div>
                <p className="text-xs text-[var(--cl-text-secondary)] mt-0.5">
                  {scheduleLoan.lender} · Remaining Principal:{' '}
                  {formatCurrency(scheduleLoan.outstandingBalance, currency)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setScheduleLoan(null)}
                aria-label="Close amortization modal"
                className="p-1.5 rounded-lg text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5">
              {isLoadingSchedule ? (
                <MetricCardsGridSkeleton count={3} />
              ) : scheduleError ? (
                <ErrorState
                  title="Schedule calculation failed"
                  description={scheduleError}
                  onRetry={() => handleOpenSchedule(scheduleLoan)}
                />
              ) : amortization ? (
                <>
                  {/* Rate & Rounding Assumptions */}
                  <div className="p-3.5 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-xs text-[var(--cl-text-secondary)] space-y-1">
                    <p>
                      <strong className="text-[var(--cl-text)]">Rate assumption:</strong>{' '}
                      {amortization.rateAssumptionNote}
                    </p>
                    <p>
                      <strong className="text-[var(--cl-text)]">Rounding policy:</strong>{' '}
                      {amortization.roundingPolicy}
                    </p>
                  </div>

                  {/* Prepayment Simulator Controls */}
                  <form
                    onSubmit={handleRunPrepaymentSimulation}
                    className="p-4 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] space-y-3"
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold text-[var(--cl-text)]">
                      <Calculator className="w-3.5 h-3.5 text-[var(--cl-primary)]" />
                      <span>Early Payoff &amp; Prepayment Simulator</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                      <div>
                        <label
                          htmlFor="prepay-lump-sum"
                          className="block text-[11px] font-medium text-[var(--cl-text-secondary)] mb-1"
                        >
                          One-Time Lump Sum ({currency})
                        </label>
                        <input
                          id="prepay-lump-sum"
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="0.00"
                          value={extraLumpSum}
                          onChange={(e) => setExtraLumpSum(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg text-xs font-mono bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="prepay-extra-monthly"
                          className="block text-[11px] font-medium text-[var(--cl-text-secondary)] mb-1"
                        >
                          Extra Monthly Principal ({currency})
                        </label>
                        <input
                          id="prepay-extra-monthly"
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="0.00"
                          value={extraMonthlyPayment}
                          onChange={(e) => setExtraMonthlyPayment(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg text-xs font-mono bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                        />
                      </div>
                      <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        isLoading={isSimulating}
                        data-testid="run-prepayment-btn"
                      >
                        Simulate Savings
                      </Button>
                    </div>

                    {prepaymentResult && (
                      <div
                        className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-[var(--cl-border)]"
                        data-testid="prepayment-results"
                      >
                        <div className="p-3 rounded-lg bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)]">
                          <div className="text-[11px] text-[var(--cl-text-secondary)]">
                            Estimated Interest Saved
                          </div>
                          <div className="text-sm font-bold font-mono text-[var(--cl-primary)] mt-0.5">
                            {formatCurrency(prepaymentResult.interestSaved, currency)}
                          </div>
                        </div>
                        <div className="p-3 rounded-lg bg-[var(--cl-bg)] border border-[var(--cl-border)]">
                          <div className="text-[11px] text-[var(--cl-text-secondary)]">
                            Installments Saved
                          </div>
                          <div className="text-sm font-bold font-mono text-[var(--cl-text)] mt-0.5">
                            {prepaymentResult.monthsSaved} months ({prepaymentResult.baselineMonths}{' '}
                            → {prepaymentResult.acceleratedMonths})
                          </div>
                        </div>
                        <div className="p-3 rounded-lg bg-[var(--cl-bg)] border border-[var(--cl-border)]">
                          <div className="text-[11px] text-[var(--cl-text-secondary)]">
                            Projected Payoff Date
                          </div>
                          <div className="text-sm font-bold font-mono text-[var(--cl-text)] mt-0.5">
                            {prepaymentResult.acceleratedPayoffDate || 'Immediate'}
                          </div>
                        </div>
                      </div>
                    )}
                  </form>

                  {/* Schedule Summary KPIs */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)]">
                      <div className="text-[11px] text-[var(--cl-text-muted)]">Installments</div>
                      <div className="font-mono font-bold text-sm text-[var(--cl-text)] mt-0.5">
                        {amortization.installmentCount} mo
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)]">
                      <div className="text-[11px] text-[var(--cl-text-muted)]">Total Principal</div>
                      <div className="font-mono font-bold text-sm text-[var(--cl-text)] mt-0.5">
                        {formatCurrency(amortization.totalPrincipal, currency)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)]">
                      <div className="text-[11px] text-[var(--cl-text-muted)]">
                        Est. Total Interest
                      </div>
                      <div className="font-mono font-bold text-sm text-[var(--cl-expense)] mt-0.5">
                        {formatCurrency(amortization.totalInterest, currency)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)]">
                      <div className="text-[11px] text-[var(--cl-text-muted)]">
                        Est. Total Payable
                      </div>
                      <div className="font-mono font-bold text-sm text-[var(--cl-primary)] mt-0.5">
                        {formatCurrency(amortization.totalPayable, currency)}
                      </div>
                    </div>
                  </div>

                  {/* Balance Paydown Area Chart */}
                  {chartData.length > 0 && (
                    <div className="p-4 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)]">
                      <div className="text-xs font-semibold text-[var(--cl-text)] mb-3">
                        Projected Remaining Principal Curve
                      </div>
                      <div className="h-52 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <AreaChart
                            data={chartData}
                            margin={{ top: 6, right: 12, left: 4, bottom: 0 }}
                          >
                            <CartesianGrid strokeDasharray="3 3" stroke="var(--cl-border)" />
                            <XAxis
                              dataKey="installment"
                              tick={{ fontSize: 11, fill: 'var(--cl-text-muted)' }}
                              stroke="var(--cl-border)"
                            />
                            <YAxis
                              tick={{ fontSize: 11, fill: 'var(--cl-text-muted)' }}
                              stroke="var(--cl-border)"
                              width={68}
                            />
                            <Tooltip
                              contentStyle={{
                                backgroundColor: 'var(--cl-surface)',
                                borderColor: 'var(--cl-border-strong)',
                                borderRadius: '0.75rem',
                                fontSize: '12px',
                                color: 'var(--cl-text)',
                              }}
                              formatter={(value: any) => [
                                formatCurrency(Number(value), currency),
                                'Closing Balance',
                              ]}
                            />
                            <Area
                              type="monotone"
                              dataKey="balance"
                              stroke="var(--cl-primary)"
                              fill="var(--cl-primary-subtle)"
                              strokeWidth={2}
                              isAnimationActive={false}
                            />
                          </AreaChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}

                  {/* Amortization Table */}
                  <div className="border border-[var(--cl-border)] rounded-xl overflow-hidden">
                    <div className="overflow-x-auto max-h-72 overflow-y-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="sticky top-0 bg-[var(--cl-surface-2)] border-b border-[var(--cl-border)] text-[11px] uppercase tracking-wider text-[var(--cl-text-muted)]">
                          <tr>
                            <th className="py-2.5 px-3 font-semibold">#</th>
                            <th className="py-2.5 px-3 font-semibold">Due Date</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Opening</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Payment</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Principal</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Interest</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Closing</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--cl-border)] font-mono tabular-nums">
                          {amortization.schedule.map((row) => (
                            <tr
                              key={row.installmentNumber}
                              className="hover:bg-[var(--cl-surface-hover)]"
                            >
                              <td className="py-2 px-3 text-[var(--cl-text-secondary)]">
                                {row.installmentNumber}
                                {row.isFinalAdjustment && (
                                  <span className="ml-1.5 text-[10px] font-sans px-1.5 py-0.5 rounded bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)]">
                                    Final
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 text-[var(--cl-text-secondary)]">
                                {row.dueDate}
                              </td>
                              <td className="py-2 px-3 text-right text-[var(--cl-text)]">
                                {formatCurrency(row.openingBalance, currency)}
                              </td>
                              <td className="py-2 px-3 text-right font-semibold text-[var(--cl-text)]">
                                {formatCurrency(row.payment, currency)}
                              </td>
                              <td className="py-2 px-3 text-right text-[var(--cl-primary)]">
                                {formatCurrency(row.principal, currency)}
                              </td>
                              <td className="py-2 px-3 text-right text-[var(--cl-expense)]">
                                {formatCurrency(row.interest, currency)}
                              </td>
                              <td className="py-2 px-3 text-right text-[var(--cl-text)]">
                                {formatCurrency(row.closingBalance, currency)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Record Payment Modal */}
      {payingLoan && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Record payment for ${payingLoan.loanName}`}
          data-testid="record-payment-modal"
        >
          <div className="cl-card max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--cl-border)]">
              <div>
                <h2 className="text-base font-bold text-[var(--cl-text)]">Record Loan Payment</h2>
                <p className="text-xs text-[var(--cl-text-secondary)] mt-0.5">
                  {payingLoan.loanName} ({payingLoan.lender})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPayingLoan(null)}
                aria-label="Close payment modal"
                className="p-1.5 rounded-lg text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {payError && (
              <div className="p-3 rounded-xl text-xs bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-[var(--cl-expense)]">
                {payError}
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1.5">
                  Allocation Mode
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPaymentMode('AMORTIZED_INSTALLMENT')}
                    className={`px-3 py-2 rounded-xl border text-left transition-colors ${
                      paymentMode === 'AMORTIZED_INSTALLMENT'
                        ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-subtle)] text-[var(--cl-text)]'
                        : 'border-[var(--cl-border)] bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)]'
                    }`}
                  >
                    <div className="font-semibold">Amortized EMI</div>
                    <div className="text-[11px] opacity-80">Interest + principal split</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMode('PRINCIPAL_REDUCTION')}
                    className={`px-3 py-2 rounded-xl border text-left transition-colors ${
                      paymentMode === 'PRINCIPAL_REDUCTION'
                        ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-subtle)] text-[var(--cl-text)]'
                        : 'border-[var(--cl-border)] bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)]'
                    }`}
                  >
                    <div className="font-semibold">Principal Prepay</div>
                    <div className="text-[11px] opacity-80">100% reduces principal</div>
                  </button>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="loan-payment-amount"
                    className="font-semibold text-[var(--cl-text-secondary)]"
                  >
                    Payment Amount ({currency})
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setEmiAmount(
                          String(Math.min(payingLoan.emi, payingLoan.outstandingBalance))
                        )
                      }
                      className="text-[11px] px-2 py-0.5 rounded bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]"
                    >
                      EMI
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const fullPayoff =
                          paymentMode === 'AMORTIZED_INSTALLMENT' && payingLoan.interestRate > 0
                            ? Number(
                                (
                                  payingLoan.outstandingBalance +
                                  Math.round(
                                    payingLoan.outstandingBalance *
                                      100 *
                                      (payingLoan.interestRate / 100 / 12)
                                  ) /
                                    100
                                ).toFixed(2)
                              )
                            : payingLoan.outstandingBalance;
                        setEmiAmount(String(fullPayoff));
                      }}
                      className="text-[11px] px-2 py-0.5 rounded bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] hover:opacity-90"
                    >
                      Full Payoff
                    </button>
                  </div>
                </div>
                <input
                  id="loan-payment-amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={emiAmount}
                  onChange={(e) => setEmiAmount(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono font-bold text-sm focus:outline-none focus:border-[var(--cl-primary)]"
                />
              </div>

              <div>
                <label
                  htmlFor="loan-payment-account"
                  className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                >
                  Debit Funding Account
                </label>
                {activeAccounts.length > 0 ? (
                  <select
                    id="loan-payment-account"
                    value={payAccountId}
                    onChange={(e) => setPayAccountId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                  >
                    {activeAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({formatCurrency(acc.currentBalance, acc.currency)})
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="p-2.5 rounded-xl bg-[var(--cl-warning-subtle)] border border-[var(--cl-warning-border)] text-[var(--cl-warning)]">
                    No active account available. Payment will update loan balance only.
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="loan-payment-notes"
                  className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                >
                  Note (optional)
                </label>
                <input
                  id="loan-payment-notes"
                  type="text"
                  placeholder="e.g. Monthly installment or extra principal payment"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                />
              </div>

              {paymentPreview && (
                <div className="p-3.5 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] space-y-1.5 font-mono tabular-nums">
                  <div className="flex justify-between text-[11px]">
                    <span className="font-sans text-[var(--cl-text-secondary)]">
                      Interest portion
                    </span>
                    <span className="text-[var(--cl-expense)]">
                      {formatCurrency(paymentPreview.interestComponent, currency)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[11px]">
                    <span className="font-sans text-[var(--cl-text-secondary)]">
                      Principal reduction
                    </span>
                    <span className="text-[var(--cl-primary)]">
                      {formatCurrency(paymentPreview.principalComponent, currency)}
                    </span>
                  </div>
                  <div className="flex justify-between text-xs pt-1.5 border-t border-[var(--cl-border)] font-semibold">
                    <span className="font-sans text-[var(--cl-text)]">New loan balance</span>
                    <span className="text-[var(--cl-text)]">
                      {formatCurrency(paymentPreview.newBalance, currency)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="pt-2 flex items-center justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setPayingLoan(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                isLoading={isSubmittingEmi}
                disabled={!emiAmount || Boolean(paymentPreview?.exceeds)}
                onClick={handleConfirmPayEmi}
                data-testid="confirm-loan-payment-btn"
              >
                Confirm Payment
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Loan Modal */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label={editingLoan ? 'Edit loan facility' : 'Add loan facility'}
          data-testid="loan-form-modal"
        >
          <div className="cl-card max-w-lg w-full p-6 space-y-4 my-auto">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--cl-border)]">
              <h2 className="text-base font-bold text-[var(--cl-text)]">
                {editingLoan ? 'Edit Loan Facility' : 'Register Loan Facility'}
              </h2>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                aria-label="Close loan modal"
                className="p-1.5 rounded-lg text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && (
              <div className="p-3 rounded-xl text-xs bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-[var(--cl-expense)]">
                {formError}
              </div>
            )}

            <form onSubmit={handleSaveLoan} className="space-y-3 text-xs">
              <div>
                <label
                  htmlFor="loan-name-input"
                  className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                >
                  Loan Name
                </label>
                <input
                  id="loan-name-input"
                  type="text"
                  required
                  placeholder="e.g. Home Mortgage, 0% Auto Installment"
                  value={formState.loanName}
                  onChange={(e) => setFormState({ ...formState, loanName: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="loan-lender-input"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    Lender
                  </label>
                  <input
                    id="loan-lender-input"
                    type="text"
                    required
                    placeholder="e.g. Meridian Bank"
                    value={formState.lender}
                    onChange={(e) => setFormState({ ...formState, lender: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="loan-type-select"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    Loan Type
                  </label>
                  <select
                    id="loan-type-select"
                    value={formState.loanType}
                    onChange={(e) =>
                      setFormState({ ...formState, loanType: e.target.value as LoanType })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                  >
                    <option value="PERSONAL_LOAN">Personal Loan</option>
                    <option value="HOME_LOAN">Home Loan</option>
                    <option value="EDUCATION_LOAN">Education Loan</option>
                    <option value="VEHICLE_LOAN">Vehicle Loan</option>
                    <option value="CREDIT_CARD">Credit Card</option>
                    <option value="OTHER">Other</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="loan-rate-type-select"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    Rate Structure
                  </label>
                  <select
                    id="loan-rate-type-select"
                    value={formState.rateType}
                    onChange={(e) =>
                      setFormState({ ...formState, rateType: e.target.value as LoanRateType })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                  >
                    <option value="FIXED">Fixed APR</option>
                    <option value="VARIABLE">Variable APR</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="loan-principal-input"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    Principal ({currency})
                  </label>
                  <input
                    id="loan-principal-input"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    placeholder="25000"
                    value={formState.principal}
                    onChange={(e) => setFormState({ ...formState, principal: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono focus:outline-none focus:border-[var(--cl-primary)]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="loan-balance-input"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    Outstanding Balance ({currency})
                  </label>
                  <input
                    id="loan-balance-input"
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    placeholder="20000"
                    value={formState.outstandingBalance}
                    onChange={(e) =>
                      setFormState({ ...formState, outstandingBalance: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono focus:outline-none focus:border-[var(--cl-primary)]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="loan-apr-input"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    APR % (0–100)
                  </label>
                  <input
                    id="loan-apr-input"
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    required
                    placeholder="0 or 8.5"
                    value={formState.interestRate}
                    onChange={(e) => setFormState({ ...formState, interestRate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono focus:outline-none focus:border-[var(--cl-primary)]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="loan-tenure-input"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    Tenure (mo)
                  </label>
                  <input
                    id="loan-tenure-input"
                    type="number"
                    min="1"
                    max="600"
                    required
                    value={formState.tenureMonths}
                    onChange={(e) => {
                      const nextTenure = e.target.value;
                      const tenureNum = Number(nextTenure);
                      let nextMaturity = formState.maturityDate;
                      if (
                        !editingLoan &&
                        Number.isInteger(tenureNum) &&
                        tenureNum >= 1 &&
                        tenureNum <= 600 &&
                        /^\d{4}-\d{2}-\d{2}$/.test(formState.startDate)
                      ) {
                        const base = new Date(`${formState.startDate}T00:00:00Z`);
                        base.setUTCMonth(base.getUTCMonth() + tenureNum);
                        nextMaturity = base.toISOString().split('T')[0];
                      }
                      setFormState({
                        ...formState,
                        tenureMonths: nextTenure,
                        remainingMonths: editingLoan ? formState.remainingMonths : nextTenure,
                        maturityDate: nextMaturity,
                      });
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono focus:outline-none focus:border-[var(--cl-primary)]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="loan-emi-input"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    EMI (blank = auto)
                  </label>
                  <input
                    id="loan-emi-input"
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="Auto"
                    value={formState.emi}
                    onChange={(e) => setFormState({ ...formState, emi: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono focus:outline-none focus:border-[var(--cl-primary)]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="loan-due-input"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    Due Day / Date
                  </label>
                  <input
                    id="loan-due-input"
                    type="text"
                    value={formState.dueDate}
                    onChange={(e) => setFormState({ ...formState, dueDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="loan-start-input"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    Start Date
                  </label>
                  <input
                    id="loan-start-input"
                    type="date"
                    required
                    value={formState.startDate}
                    onChange={(e) => setFormState({ ...formState, startDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="loan-maturity-input"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    Maturity Date
                  </label>
                  <input
                    id="loan-maturity-input"
                    type="date"
                    required
                    value={formState.maturityDate}
                    onChange={(e) => setFormState({ ...formState, maturityDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="loan-notes-input"
                  className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                >
                  Notes (optional)
                </label>
                <input
                  id="loan-notes-input"
                  type="text"
                  placeholder="e.g. Promotional 0% financing for 12 months"
                  value={formState.notes}
                  onChange={(e) => setFormState({ ...formState, notes: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                />
              </div>

              <div className="pt-3 flex items-center justify-end gap-2">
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
                  isLoading={isSavingLoan}
                  data-testid="submit-loan-btn"
                >
                  {editingLoan ? 'Save Changes' : 'Register Loan'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingLoan && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm loan deletion"
        >
          <div className="cl-card max-w-sm w-full p-6 space-y-4">
            <h2 className="text-base font-bold text-[var(--cl-text)]">Delete Loan Facility</h2>
            <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">
              Remove <strong className="text-[var(--cl-text)]">{deletingLoan.loanName}</strong> (
              {deletingLoan.lender}) from your tracked liabilities? Past payment transactions remain
              preserved in your audit ledger.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => setDeletingLoan(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                isLoading={isDeletingLoan}
                onClick={handleDeleteLoan}
              >
                Delete Loan
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
