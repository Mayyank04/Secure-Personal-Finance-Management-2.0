import type { Anomaly, Transaction } from '../types.js';

// Regulated Indian PAN format: 5 uppercase letters, 4 digits, 1 uppercase letter
const PAN_PATTERN = /\b[A-Z]{5}\d{4}[A-Z]\b/g;

// 12-digit Aadhaar-like pattern (grouped 4-4-4 with spaces/hyphens or contiguous 12 digits)
const AADHAAR_PATTERN = /\b[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}\b/g;

// Generic 12-digit government ID pattern used in validation checks
const STRICT_12_DIGIT_ID = /^\d{4}[\s-]?\d{4}[\s-]?\d{4}$/;

// Payment card numbers (13-19 digits, optionally grouped by spaces or hyphens)
const CARD_NUMBER_PATTERN = /\b(?:\d[ -]*?){13,19}\b/g;

// Standard email addresses
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

// UPI VPA handles (e.g., name@okaxis, user@ybl)
const UPI_HANDLE_PATTERN =
  /\b[A-Za-z0-9._-]{2,}@(?:ok[a-z]+|upi|ybl|ibl|axl|paytm|icici|hdfcbank|sbi|axisbank)\b/gi;

// International / domestic phone numbers (+91..., +1..., or 10-digit mobile numbers prefixed with +/tel/phone)
const PHONE_PATTERN =
  /(?:\+\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,5}|\b(?:\+?91[\s-]?)?[6-9]\d{9}\b)/g;

// IBAN / explicit bank account numbers
const IBAN_PATTERN = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const EXPLICIT_ACCOUNT_PATTERN =
  /\b((?:account|acct|a\/c|ifsc|routing)[\s#:.-]{1,4})([A-Z0-9-]{6,22})\b/gi;

// SSN-like 3-2-4 pattern
const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/g;

/**
 * Redacts personal identifiers and sensitive payment credentials from free-form text
 * prior to logging or sending prompts to external AI providers.
 */
export function redactPiiFromText(input: string): string {
  if (!input || typeof input !== 'string') return '';

  return input
    .replace(EMAIL_PATTERN, '[REDACTED_EMAIL]')
    .replace(UPI_HANDLE_PATTERN, '[REDACTED_UPI]')
    .replace(PAN_PATTERN, '[REDACTED_TAX_ID]')
    .replace(SSN_PATTERN, '[REDACTED_GOV_ID]')
    .replace(IBAN_PATTERN, '[REDACTED_IBAN]')
    .replace(EXPLICIT_ACCOUNT_PATTERN, '$1[REDACTED_ACCOUNT]')
    .replace(CARD_NUMBER_PATTERN, (match) => {
      const digitsOnly = match.replace(/\D/g, '');
      if (digitsOnly.length >= 13 && digitsOnly.length <= 19) {
        return '[REDACTED_CARD]';
      }
      return match;
    })
    .replace(AADHAAR_PATTERN, '[REDACTED_GOV_ID]')
    .replace(PHONE_PATTERN, '[REDACTED_PHONE]');
}

/**
 * Detects whether a string contains a regulated government ID format (Aadhaar or PAN)
 * that is disallowed under the application's data-minimization policy.
 */
export function containsRegulatedIdentityNumber(input: string): {
  detected: boolean;
  kind?: 'AADHAAR' | 'PAN';
} {
  if (!input || typeof input !== 'string') return { detected: false };
  const trimmed = input.trim();

  if (PAN_PATTERN.test(trimmed.toUpperCase())) {
    PAN_PATTERN.lastIndex = 0;
    return { detected: true, kind: 'PAN' };
  }
  PAN_PATTERN.lastIndex = 0;

  if (STRICT_12_DIGIT_ID.test(trimmed) || AADHAAR_PATTERN.test(trimmed)) {
    AADHAAR_PATTERN.lastIndex = 0;
    return { detected: true, kind: 'AADHAAR' };
  }
  AADHAAR_PATTERN.lastIndex = 0;

  return { detected: false };
}

export interface AiFinancialContext {
  userName: string;
  currency: string;
  totalBalance: number;
  monthlyIncome: number;
  monthlyExpenses: number;
  budgetTotal: number;
  recentTransactions: Transaction[];
  anomalies: Anomaly[];
  topCategories: { category: string; amount: number }[];
  savingsGoals: { title: string; current: number; target: number }[];
}

/**
 * Produces a PII-stripped copy of financial context before transmitting data to external AI APIs.
 * Strips real account-holder names, emails, UPI handles, card numbers, phone numbers, and IDs
 * while preserving monetary figures and category semantics needed for grounded financial insights.
 */
export function sanitizeAiFinancialContext(ctx: AiFinancialContext): AiFinancialContext {
  return {
    userName: 'Account Holder',
    currency: ctx.currency,
    totalBalance: ctx.totalBalance,
    monthlyIncome: ctx.monthlyIncome,
    monthlyExpenses: ctx.monthlyExpenses,
    budgetTotal: ctx.budgetTotal,
    topCategories: ctx.topCategories.map((c) => ({
      category: c.category,
      amount: c.amount,
    })),
    anomalies: ctx.anomalies.map((a) => ({
      ...a,
      userId: 'redacted',
      transactionDescription: redactPiiFromText(a.transactionDescription),
      flaggedReasons: (a.flaggedReasons || []).map((r) => redactPiiFromText(r)),
    })),
    savingsGoals: ctx.savingsGoals.map((g) => ({
      title: redactPiiFromText(g.title),
      current: g.current,
      target: g.target,
    })),
    recentTransactions: ctx.recentTransactions.map((t) => ({
      ...t,
      userId: 'redacted',
      accountName: undefined,
      description: redactPiiFromText(t.description),
      cleanDescription: t.cleanDescription ? redactPiiFromText(t.cleanDescription) : undefined,
      merchant: redactPiiFromText(t.merchant),
      notes: t.notes ? redactPiiFromText(t.notes) : undefined,
    })),
  };
}
