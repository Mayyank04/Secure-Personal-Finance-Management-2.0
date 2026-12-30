const MINOR_UNIT_SCALE = 100;
const MAX_SAFE_MAJOR = 999_999_999_999.99; // Fits comfortably in NUMERIC(18,2) and JS safe integer minor units

export const ISO_4217_CURRENCIES = new Set([
  'INR',
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'AUD',
  'CAD',
  'SGD',
  'AED',
  'CHF',
  'CNY',
]);

/**
 * Converts a finite monetary value (number or decimal string) into exact integer
 * minor units (paise/cents) without IEEE-754 addition drift.
 */
export function toMinorUnits(value: number | string, fieldName = 'Monetary amount'): number {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
      throw new Error(`${fieldName} must be a valid decimal number.`);
    }
    const negative = trimmed.startsWith('-');
    const unsigned = trimmed.replace(/^[+-]/, '');
    const [wholePart, fracPart = ''] = unsigned.split('.');
    const paddedFrac = (fracPart + '000').slice(0, 3);
    const twoDigits = parseInt(paddedFrac.slice(0, 2), 10);
    const thirdDigit = parseInt(paddedFrac.slice(2, 3), 10);
    const wholeMinor = parseInt(wholePart, 10) * MINOR_UNIT_SCALE;
    const roundedMinor = wholeMinor + twoDigits + (thirdDigit >= 5 ? 1 : 0);
    const signed = negative ? -roundedMinor : roundedMinor;
    if (!Number.isSafeInteger(signed) || Math.abs(signed) > MAX_SAFE_MAJOR * MINOR_UNIT_SCALE) {
      throw new Error(`${fieldName} exceeds supported monetary precision range.`);
    }
    return signed === 0 ? 0 : signed;
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${fieldName} must be a finite number.`);
  }
  if (Math.abs(value) > MAX_SAFE_MAJOR) {
    throw new Error(`${fieldName} exceeds supported monetary precision range.`);
  }

  // Route through the exact decimal-string parser so 1.005 * 100 never suffers IEEE-754 float truncation
  return toMinorUnits(value.toFixed(6), fieldName);
}

export function fromMinorUnits(minorUnits: number): number {
  if (!Number.isSafeInteger(minorUnits)) {
    throw new Error('Minor unit value must be a safe integer.');
  }
  const major = minorUnits / MINOR_UNIT_SCALE;
  return major === 0 ? 0 : Number(major.toFixed(2));
}

export function roundMoney(value: number | string, fieldName = 'Monetary amount'): number {
  return fromMinorUnits(toMinorUnits(value, fieldName));
}

export function formatMoneyDecimal(value: number | string, fieldName = 'Monetary amount'): string {
  const minor = toMinorUnits(value, fieldName);
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / MINOR_UNIT_SCALE);
  const frac = String(abs % MINOR_UNIT_SCALE).padStart(2, '0');
  return `${sign}${whole}.${frac}`;
}

export function addMoney(a: number | string, b: number | string): number {
  return fromMinorUnits(toMinorUnits(a) + toMinorUnits(b));
}

export function subtractMoney(a: number | string, b: number | string): number {
  return fromMinorUnits(toMinorUnits(a) - toMinorUnits(b));
}

export function sumMoney(values: ReadonlyArray<number | string>): number {
  let totalMinor = 0;
  for (const v of values) {
    totalMinor += toMinorUnits(v);
  }
  return fromMinorUnits(totalMinor);
}

export function normalizeCurrency(code: unknown, fallback = 'INR'): string {
  if (code === undefined || code === null || code === '') {
    return fallback;
  }
  const upper = String(code).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(upper) || !ISO_4217_CURRENCIES.has(upper)) {
    throw new Error(`Unsupported or invalid ISO-4217 currency code: "${String(code)}".`);
  }
  return upper;
}

export function computeTransactionBalanceDelta(
  type: string,
  amount: number | string,
  options?: { transferDirection?: string | null; adjustmentDirection?: string | null }
): number {
  const normalized = roundMoney(amount, 'Transaction amount');
  const upperType = String(type).toUpperCase();
  if (upperType === 'INCOME' || upperType === 'REFUND') {
    return normalized;
  }
  if (upperType === 'TRANSFER') {
    return String(options?.transferDirection || 'OUT').toUpperCase() === 'IN'
      ? normalized
      : -normalized;
  }
  if (upperType === 'ADJUSTMENT') {
    return String(options?.adjustmentDirection || 'DEBIT').toUpperCase() === 'CREDIT'
      ? normalized
      : -normalized;
  }
  return -normalized;
}
