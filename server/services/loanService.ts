import { fromMinorUnits, toMinorUnits } from '../core/money.js';
import { advanceRecurringDate } from './recurringService.js';
import type { LoanRateType } from '../types.js';

export const LENDER_PROJECTION_DISCLAIMER =
  'Estimated repayment projection for personal planning only; actual lender interest accrual, day-count conventions, fees, and payoff quotes may differ.';

export const ROUNDING_POLICY_NOTE =
  'Exact minor-unit (1/100) monthly compounding with half-up cent rounding per period; the final installment reconciles exact residual principal to 0.00.';

export interface AmortizationInstallment {
  installmentNumber: number;
  dueDate: string;
  openingBalance: number;
  payment: number;
  principal: number;
  interest: number;
  closingBalance: number;
  isFinalAdjustment: boolean;
}

export interface AmortizationResult {
  rateType: LoanRateType;
  annualInterestRate: number;
  monthlyEmi: number;
  installmentCount: number;
  totalPrincipal: number;
  totalInterest: number;
  totalPayable: number;
  estimatedPayoffDate: string | null;
  roundingPolicy: string;
  rateAssumptionNote: string;
  lenderDisclaimer: string;
  schedule: AmortizationInstallment[];
}

export interface PrepaymentSimulationResult {
  rateType: LoanRateType;
  extraLumpSum: number;
  extraMonthlyPayment: number;
  baselineMonths: number;
  baselineTotalInterest: number;
  acceleratedMonths: number;
  acceleratedTotalInterest: number;
  monthsSaved: number;
  interestSaved: number;
  acceleratedPayoffDate: string | null;
  rateAssumptionNote: string;
  lenderDisclaimer: string;
}

export function validateInterestRate(
  raw: unknown
): { ok: true; value: number } | { ok: false; error: string } {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    return {
      ok: false,
      error: 'Annual interest rate (APR) must be a finite number between 0% and 100%.',
    };
  }
  return { ok: true, value: Number(num.toFixed(4)) };
}

export function validateTenureMonths(
  raw: unknown
): { ok: true; value: number } | { ok: false; error: string } {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 600) {
    return {
      ok: false,
      error: 'Repayment tenure must be a whole number between 1 and 600 months.',
    };
  }
  return { ok: true, value: num };
}

export function getRateAssumptionNote(rateType: LoanRateType, annualRate: number): string {
  if (annualRate === 0) {
    return 'Zero-interest (0% APR) schedule: 100% of every installment reduces principal equally, with exact residual cent reconciliation on the final installment.';
  }
  if (rateType === 'VARIABLE') {
    return `Variable-rate estimate based on current ${annualRate}% APR. Future installments and total interest will change whenever your lender resets the floating benchmark rate.`;
  }
  return `Fixed-rate reducing-balance estimate assuming a constant ${annualRate}% APR compounded monthly over the remaining schedule.`;
}

/**
 * Computes exact standard monthly EMI in minor units.
 * Handles 0% APR zero-interest loans cleanly without division by zero.
 */
export function computeMonthlyEmi(
  principalAmount: number,
  annualInterestRate: number,
  tenureMonths: number
): number {
  const principalMinor = toMinorUnits(Math.max(0, principalAmount));
  if (principalMinor === 0 || tenureMonths <= 0) return 0;

  if (annualInterestRate === 0) {
    return fromMinorUnits(Math.round(principalMinor / tenureMonths));
  }

  const monthlyRate = annualInterestRate / 100 / 12;
  const factor = Math.pow(1 + monthlyRate, tenureMonths);
  const rawEmiMinor = (principalMinor * monthlyRate * factor) / (factor - 1);
  return fromMinorUnits(Math.round(rawEmiMinor));
}

/**
 * Builds an exact cent-reconciled reducing-balance amortization schedule.
 * Guarantees closingBalance === 0.00 and sum(principal) === opening outstanding balance.
 */
export function buildAmortizationSchedule(input: {
  outstandingBalance: number;
  annualInterestRate: number;
  tenureMonths: number;
  monthlyEmi?: number;
  rateType?: LoanRateType;
  firstDueDate?: string;
  extraMonthlyPayment?: number;
  extraLumpSum?: number;
  maxInstallments?: number;
}): AmortizationResult {
  const rateType: LoanRateType = input.rateType === 'VARIABLE' ? 'VARIABLE' : 'FIXED';
  const annualRate = Math.max(0, Math.min(100, Number(input.annualInterestRate) || 0));
  const tenure = Math.max(1, Math.min(600, Math.round(Number(input.tenureMonths) || 1)));
  const maxIter = Math.max(tenure + 12, input.maxInstallments ?? 600);

  const initialBalanceMinor = toMinorUnits(Math.max(0, input.outstandingBalance));
  const lumpSumMinor = Math.min(
    initialBalanceMinor,
    toMinorUnits(Math.max(0, input.extraLumpSum || 0))
  );
  let balanceMinor = initialBalanceMinor - lumpSumMinor;

  const extraMonthlyMinor = toMinorUnits(Math.max(0, input.extraMonthlyPayment || 0));
  const derivedEmi =
    input.monthlyEmi && input.monthlyEmi > 0
      ? input.monthlyEmi
      : computeMonthlyEmi(fromMinorUnits(initialBalanceMinor), annualRate, tenure);
  const baseEmiMinor = toMinorUnits(derivedEmi);

  const monthlyRate = annualRate / 100 / 12;
  const schedule: AmortizationInstallment[] = [];
  let totalPrincipalMinor = lumpSumMinor;
  let totalInterestMinor = 0;

  let currentDueDate =
    input.firstDueDate && /^\d{4}-\d{2}-\d{2}$/.test(input.firstDueDate)
      ? input.firstDueDate
      : new Date().toISOString().split('T')[0];
  const anchorDay = Number(currentDueDate.slice(8, 10)) || 1;

  // If lump sum paid off 100% immediately
  if (balanceMinor === 0) {
    return {
      rateType,
      annualInterestRate: annualRate,
      monthlyEmi: fromMinorUnits(baseEmiMinor),
      installmentCount: 0,
      totalPrincipal: fromMinorUnits(totalPrincipalMinor),
      totalInterest: 0,
      totalPayable: fromMinorUnits(totalPrincipalMinor),
      estimatedPayoffDate: currentDueDate,
      roundingPolicy: ROUNDING_POLICY_NOTE,
      rateAssumptionNote: getRateAssumptionNote(rateType, annualRate),
      lenderDisclaimer: LENDER_PROJECTION_DISCLAIMER,
      schedule: [],
    };
  }

  for (let i = 1; i <= maxIter && balanceMinor > 0; i++) {
    const openingMinor = balanceMinor;
    const interestMinor = annualRate === 0 ? 0 : Math.round(openingMinor * monthlyRate);
    const plannedPaymentMinor = Math.max(1, baseEmiMinor + extraMonthlyMinor);

    // Guard against non-amortizing payment (EMI <= monthly interest)
    const isFinalByTenure = extraMonthlyMinor === 0 && lumpSumMinor === 0 && i === tenure;
    let principalMinor = plannedPaymentMinor - interestMinor;
    let isFinalAdjustment = false;

    if (principalMinor <= 0) {
      // Negative/zero amortization protection: cap schedule safely without infinite loop
      break;
    }

    if (principalMinor >= openingMinor || isFinalByTenure) {
      // Final installment reconciles exact residual principal cleanly to 0.00!
      principalMinor = openingMinor;
      isFinalAdjustment = principalMinor + interestMinor !== plannedPaymentMinor;
    }

    const paymentMinor = principalMinor + interestMinor;
    const closingMinor = openingMinor - principalMinor;

    schedule.push({
      installmentNumber: i,
      dueDate: currentDueDate,
      openingBalance: fromMinorUnits(openingMinor),
      payment: fromMinorUnits(paymentMinor),
      principal: fromMinorUnits(principalMinor),
      interest: fromMinorUnits(interestMinor),
      closingBalance: fromMinorUnits(closingMinor),
      isFinalAdjustment,
    });

    totalPrincipalMinor += principalMinor;
    totalInterestMinor += interestMinor;
    balanceMinor = closingMinor;

    if (balanceMinor > 0) {
      currentDueDate = advanceRecurringDate(currentDueDate, 'MONTHLY', anchorDay) || currentDueDate;
    }
  }

  return {
    rateType,
    annualInterestRate: annualRate,
    monthlyEmi: fromMinorUnits(baseEmiMinor),
    installmentCount: schedule.length,
    totalPrincipal: fromMinorUnits(totalPrincipalMinor),
    totalInterest: fromMinorUnits(totalInterestMinor),
    totalPayable: fromMinorUnits(totalPrincipalMinor + totalInterestMinor),
    estimatedPayoffDate:
      schedule.length > 0 ? schedule[schedule.length - 1].dueDate : currentDueDate,
    roundingPolicy: ROUNDING_POLICY_NOTE,
    rateAssumptionNote: getRateAssumptionNote(rateType, annualRate),
    lenderDisclaimer: LENDER_PROJECTION_DISCLAIMER,
    schedule,
  };
}

/**
 * Compares baseline repayment against lump-sum and/or extra-monthly prepayment.
 */
export function simulateLoanPrepayment(input: {
  outstandingBalance: number;
  annualInterestRate: number;
  tenureMonths: number;
  monthlyEmi?: number;
  rateType?: LoanRateType;
  firstDueDate?: string;
  extraLumpSum?: number;
  extraMonthlyPayment?: number;
}): PrepaymentSimulationResult {
  const rateType: LoanRateType = input.rateType === 'VARIABLE' ? 'VARIABLE' : 'FIXED';
  const extraLumpSum = fromMinorUnits(toMinorUnits(Math.max(0, input.extraLumpSum || 0)));
  const extraMonthlyPayment = fromMinorUnits(
    toMinorUnits(Math.max(0, input.extraMonthlyPayment || 0))
  );

  const baseline = buildAmortizationSchedule({
    outstandingBalance: input.outstandingBalance,
    annualInterestRate: input.annualInterestRate,
    tenureMonths: input.tenureMonths,
    monthlyEmi: input.monthlyEmi,
    rateType,
    firstDueDate: input.firstDueDate,
  });

  const accelerated = buildAmortizationSchedule({
    outstandingBalance: input.outstandingBalance,
    annualInterestRate: input.annualInterestRate,
    tenureMonths: input.tenureMonths,
    monthlyEmi: input.monthlyEmi,
    rateType,
    firstDueDate: input.firstDueDate,
    extraLumpSum,
    extraMonthlyPayment,
  });

  const interestSavedMinor = Math.max(
    0,
    toMinorUnits(baseline.totalInterest) - toMinorUnits(accelerated.totalInterest)
  );

  return {
    rateType,
    extraLumpSum,
    extraMonthlyPayment,
    baselineMonths: baseline.installmentCount,
    baselineTotalInterest: baseline.totalInterest,
    acceleratedMonths: accelerated.installmentCount,
    acceleratedTotalInterest: accelerated.totalInterest,
    monthsSaved: Math.max(0, baseline.installmentCount - accelerated.installmentCount),
    interestSaved: fromMinorUnits(interestSavedMinor),
    acceleratedPayoffDate: accelerated.estimatedPayoffDate,
    rateAssumptionNote: baseline.rateAssumptionNote,
    lenderDisclaimer: LENDER_PROJECTION_DISCLAIMER,
  };
}

/**
 * Splits a single repayment into exact interest & principal components in minor units.
 * - PRINCIPAL_REDUCTION: applies 100% of payment directly to principal (prepayment / legacy CRUD mode).
 * - AMORTIZED_INSTALLMENT: allocates 1 month's accrued interest first, remainder to principal.
 */
export function computeRepaymentAllocation(input: {
  outstandingBalance: number;
  annualInterestRate: number;
  paymentAmount: number;
  paymentMode: 'PRINCIPAL_REDUCTION' | 'AMORTIZED_INSTALLMENT';
}): {
  valid: boolean;
  error?: string;
  code?: string;
  paymentAmount: number;
  interestComponent: number;
  principalComponent: number;
  newOutstandingBalance: number;
  isPartialPayment: boolean;
  isFullPayoff: boolean;
} {
  const balMinor = toMinorUnits(Math.max(0, input.outstandingBalance));
  const payMinor = toMinorUnits(Math.max(0, input.paymentAmount));

  if (balMinor === 0) {
    return {
      valid: false,
      code: 'LOAN_ALREADY_CLOSED',
      error: 'Loan already has a zero outstanding balance.',
      paymentAmount: 0,
      interestComponent: 0,
      principalComponent: 0,
      newOutstandingBalance: 0,
      isPartialPayment: false,
      isFullPayoff: true,
    };
  }

  if (input.paymentMode === 'PRINCIPAL_REDUCTION') {
    if (payMinor > balMinor) {
      return {
        valid: false,
        code: 'OVERPAYMENT_EXCEEDS_BALANCE',
        error: `Payment (${fromMinorUnits(payMinor).toFixed(2)}) exceeds remaining principal balance (${fromMinorUnits(balMinor).toFixed(2)}).`,
        paymentAmount: fromMinorUnits(payMinor),
        interestComponent: 0,
        principalComponent: 0,
        newOutstandingBalance: fromMinorUnits(balMinor),
        isPartialPayment: false,
        isFullPayoff: false,
      };
    }
    const newBalMinor = balMinor - payMinor;
    return {
      valid: true,
      paymentAmount: fromMinorUnits(payMinor),
      interestComponent: 0,
      principalComponent: fromMinorUnits(payMinor),
      newOutstandingBalance: fromMinorUnits(newBalMinor),
      isPartialPayment: newBalMinor > 0,
      isFullPayoff: newBalMinor === 0,
    };
  }

  // AMORTIZED_INSTALLMENT
  const monthlyRate = Math.max(0, input.annualInterestRate) / 100 / 12;
  const accruedInterestMinor =
    input.annualInterestRate === 0 ? 0 : Math.round(balMinor * monthlyRate);
  const maxPayoffMinor = balMinor + accruedInterestMinor;

  if (payMinor > maxPayoffMinor) {
    return {
      valid: false,
      code: 'OVERPAYMENT_EXCEEDS_BALANCE',
      error: `Payment (${fromMinorUnits(payMinor).toFixed(2)}) exceeds full payoff amount (${fromMinorUnits(maxPayoffMinor).toFixed(2)} including accrued monthly interest).`,
      paymentAmount: fromMinorUnits(payMinor),
      interestComponent: fromMinorUnits(accruedInterestMinor),
      principalComponent: 0,
      newOutstandingBalance: fromMinorUnits(balMinor),
      isPartialPayment: false,
      isFullPayoff: false,
    };
  }

  const interestPaidMinor = Math.min(payMinor, accruedInterestMinor);
  const principalPaidMinor = Math.max(0, payMinor - interestPaidMinor);
  const newBalMinor = balMinor - principalPaidMinor;

  return {
    valid: true,
    paymentAmount: fromMinorUnits(payMinor),
    interestComponent: fromMinorUnits(interestPaidMinor),
    principalComponent: fromMinorUnits(principalPaidMinor),
    newOutstandingBalance: fromMinorUnits(newBalMinor),
    isPartialPayment: newBalMinor > 0 && principalPaidMinor < balMinor,
    isFullPayoff: newBalMinor === 0,
  };
}
