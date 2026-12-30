import { describe, expect, it } from 'vitest';
import {
  LENDER_PROJECTION_DISCLAIMER,
  buildAmortizationSchedule,
  computeMonthlyEmi,
  computeRepaymentAllocation,
  simulateLoanPrepayment,
  validateInterestRate,
  validateTenureMonths,
} from '../../server/services/loanService.js';

describe('Phase 13 — Loan Amortization, Prepayment & Repayment Allocation Unit Tests', () => {
  it('validates interest rates strictly between 0% and 100% and rejects invalid values', () => {
    expect(validateInterestRate(0)).toEqual({ ok: true, value: 0 });
    expect(validateInterestRate(8.75)).toEqual({ ok: true, value: 8.75 });
    expect(validateInterestRate(100)).toEqual({ ok: true, value: 100 });

    expect(validateInterestRate(-0.01).ok).toBe(false);
    expect(validateInterestRate(100.5).ok).toBe(false);
    expect(validateInterestRate(Number.NaN).ok).toBe(false);
    expect(validateInterestRate(Number.POSITIVE_INFINITY).ok).toBe(false);
  });

  it('validates repayment tenure strictly as integer 1..600 months', () => {
    expect(validateTenureMonths(1)).toEqual({ ok: true, value: 1 });
    expect(validateTenureMonths(360)).toEqual({ ok: true, value: 360 });
    expect(validateTenureMonths(0).ok).toBe(false);
    expect(validateTenureMonths(-12).ok).toBe(false);
    expect(validateTenureMonths(12.5).ok).toBe(false);
    expect(validateTenureMonths(601).ok).toBe(false);
  });

  it('handles 0% APR zero-interest loans without NaN and reconciles exact residual cents on final installment', () => {
    const emi = computeMonthlyEmi(1000, 0, 3);
    expect(emi).toBe(333.33);

    const schedule = buildAmortizationSchedule({
      outstandingBalance: 1000,
      annualInterestRate: 0,
      tenureMonths: 3,
      monthlyEmi: emi,
      rateType: 'FIXED',
      firstDueDate: '2026-06-05',
    });

    expect(schedule.installmentCount).toBe(3);
    expect(schedule.totalInterest).toBe(0);
    expect(schedule.totalPrincipal).toBe(1000);
    expect(schedule.totalPayable).toBe(1000);
    expect(schedule.schedule[0].payment).toBe(333.33);
    expect(schedule.schedule[1].payment).toBe(333.33);
    expect(schedule.schedule[2].payment).toBe(333.34);
    expect(schedule.schedule[2].closingBalance).toBe(0);
    expect(schedule.schedule[2].isFinalAdjustment).toBe(true);
    expect(schedule.rateAssumptionNote).toContain('Zero-interest');
    expect(schedule.lenderDisclaimer).toBe(LENDER_PROJECTION_DISCLAIMER);
  });

  it('reconciles fixed-rate reducing-balance amortization exactly to 0.00 closing balance', () => {
    const emi = computeMonthlyEmi(10000, 12, 12);
    expect(emi).toBe(888.49);

    const result = buildAmortizationSchedule({
      outstandingBalance: 10000,
      annualInterestRate: 12,
      tenureMonths: 12,
      monthlyEmi: emi,
      rateType: 'FIXED',
      firstDueDate: '2026-06-15',
    });

    expect(result.installmentCount).toBe(12);
    expect(result.totalPrincipal).toBe(10000);
    expect(result.totalInterest).toBeGreaterThan(650);
    expect(result.totalInterest).toBeLessThan(670);
    expect(result.schedule[result.schedule.length - 1].closingBalance).toBe(0);
    expect(result.rateAssumptionNote).toContain('Fixed-rate');
  });

  it('distinguishes variable-rate schedules with floating benchmark assumptions', () => {
    const result = buildAmortizationSchedule({
      outstandingBalance: 25000,
      annualInterestRate: 9.5,
      tenureMonths: 36,
      rateType: 'VARIABLE',
      firstDueDate: '2026-07-01',
    });

    expect(result.rateType).toBe('VARIABLE');
    expect(result.rateAssumptionNote).toContain('Variable-rate');
    expect(result.rateAssumptionNote).toContain('floating benchmark');
    expect(result.schedule[result.schedule.length - 1].closingBalance).toBe(0);
  });

  it('simulates lump-sum and extra-monthly prepayments reducing both tenure and total interest', () => {
    const sim = simulateLoanPrepayment({
      outstandingBalance: 50000,
      annualInterestRate: 10,
      tenureMonths: 60,
      rateType: 'FIXED',
      firstDueDate: '2026-06-05',
      extraLumpSum: 5000,
      extraMonthlyPayment: 200,
    });

    expect(sim.baselineMonths).toBe(60);
    expect(sim.acceleratedMonths).toBeLessThan(48);
    expect(sim.monthsSaved).toBe(sim.baselineMonths - sim.acceleratedMonths);
    expect(sim.interestSaved).toBeGreaterThan(4000);
    expect(sim.lenderDisclaimer).toBe(LENDER_PROJECTION_DISCLAIMER);

    // 100% immediate lump-sum payoff
    const fullPayoff = simulateLoanPrepayment({
      outstandingBalance: 5000,
      annualInterestRate: 12,
      tenureMonths: 12,
      extraLumpSum: 5000,
    });
    expect(fullPayoff.acceleratedMonths).toBe(0);
    expect(fullPayoff.acceleratedTotalInterest).toBe(0);
    expect(fullPayoff.monthsSaved).toBe(12);
  });

  it('allocates amortized installments vs direct principal prepayments and blocks overpayments', () => {
    // Amortized partial payment: 10,000 @ 12% APR -> 100.00 monthly interest, 900.00 principal
    const amortized = computeRepaymentAllocation({
      outstandingBalance: 10000,
      annualInterestRate: 12,
      paymentAmount: 1000,
      paymentMode: 'AMORTIZED_INSTALLMENT',
    });
    expect(amortized.valid).toBe(true);
    expect(amortized.interestComponent).toBe(100);
    expect(amortized.principalComponent).toBe(900);
    expect(amortized.newOutstandingBalance).toBe(9100);
    expect(amortized.isPartialPayment).toBe(true);
    expect(amortized.isFullPayoff).toBe(false);

    // Early full payoff including accrued interest (10,000 + 100 = 10,100)
    const fullAmortized = computeRepaymentAllocation({
      outstandingBalance: 10000,
      annualInterestRate: 12,
      paymentAmount: 10100,
      paymentMode: 'AMORTIZED_INSTALLMENT',
    });
    expect(fullAmortized.valid).toBe(true);
    expect(fullAmortized.newOutstandingBalance).toBe(0);
    expect(fullAmortized.isFullPayoff).toBe(true);

    // Overpayment beyond principal + accrued interest rejected
    const overpay = computeRepaymentAllocation({
      outstandingBalance: 10000,
      annualInterestRate: 12,
      paymentAmount: 10100.01,
      paymentMode: 'AMORTIZED_INSTALLMENT',
    });
    expect(overpay.valid).toBe(false);
    expect(overpay.code).toBe('OVERPAYMENT_EXCEEDS_BALANCE');

    // Direct principal prepayment exceeding balance rejected
    const directOverpay = computeRepaymentAllocation({
      outstandingBalance: 500,
      annualInterestRate: 0,
      paymentAmount: 500.01,
      paymentMode: 'PRINCIPAL_REDUCTION',
    });
    expect(directOverpay.valid).toBe(false);
    expect(directOverpay.code).toBe('OVERPAYMENT_EXCEEDS_BALANCE');

    // Zero balance rejected as already closed
    const closed = computeRepaymentAllocation({
      outstandingBalance: 0,
      annualInterestRate: 8,
      paymentAmount: 100,
      paymentMode: 'PRINCIPAL_REDUCTION',
    });
    expect(closed.valid).toBe(false);
    expect(closed.code).toBe('LOAN_ALREADY_CLOSED');
  });
});
