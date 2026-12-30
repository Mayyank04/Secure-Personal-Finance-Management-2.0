import { describe, it, expect } from 'vitest';
import {
  toMinorUnits,
  fromMinorUnits,
  addMoney,
  subtractMoney,
  sumMoney,
  roundMoney,
  formatMoneyDecimal,
  normalizeCurrency,
  computeTransactionBalanceDelta,
} from '../../server/core/money.js';

describe('Exact Monetary Arithmetic (server/core/money.ts)', () => {
  it('eliminates IEEE-754 floating-point drift on decimal addition and subtraction', () => {
    expect(addMoney(0.1, 0.2)).toBe(0.3);
    expect(addMoney('0.10', '0.20')).toBe(0.3);
    expect(subtractMoney(10000.0, 100.25)).toBe(9899.75);
    expect(sumMoney([0.1, 0.2, 0.3, 19.99, 0.01])).toBe(20.6);
    expect(formatMoneyDecimal(addMoney(0.1, 0.2))).toBe('0.30');
    expect(formatMoneyDecimal(-42.5)).toBe('-42.50');
  });

  it('handles half-up rounding and boundary values safely without binary artifacts', () => {
    expect(toMinorUnits('1.005')).toBe(101);
    expect(toMinorUnits(1.005)).toBe(101);
    expect(roundMoney(19.994)).toBe(19.99);
    expect(roundMoney(19.995)).toBe(20);
    expect(fromMinorUnits(0)).toBe(0);
    expect(() => toMinorUnits(NaN)).toThrow();
    expect(() => toMinorUnits(Infinity)).toThrow();
    expect(() => toMinorUnits('abc')).toThrow();
  });

  it('validates ISO-4217 currency codes and transaction balance deltas', () => {
    expect(normalizeCurrency('inr')).toBe('INR');
    expect(normalizeCurrency('USD')).toBe('USD');
    expect(normalizeCurrency(undefined)).toBe('INR');
    expect(() => normalizeCurrency('INVALID')).toThrow(/Unsupported or invalid ISO-4217/);
    expect(() => normalizeCurrency('123')).toThrow();

    expect(computeTransactionBalanceDelta('INCOME', 250.5)).toBe(250.5);
    expect(computeTransactionBalanceDelta('REFUND', 40.25)).toBe(40.25);
    expect(computeTransactionBalanceDelta('EXPENSE', 120.75)).toBe(-120.75);
  });
});
