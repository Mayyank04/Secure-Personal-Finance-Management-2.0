import { describe, expect, it } from 'vitest';
import { parseReceiptText } from '../../src/lib/ocr/receiptParser.js';
import { parseReceiptData, parseVoiceExpense } from '../../server/ai_ml.js';

describe('Phase 15 — Receipt OCR & Voice Expense Parsing Unit Tests', () => {
  it('client receipt parser extracts merchant, date, amount, tax, currency, and line items accurately', () => {
    const receiptText = `TARGET STORES #1892
Seattle, WA
04/12/2026 14:32
Wireless Mouse 29.99
USB-C Cable 14.50
Subtotal: 44.49
Sales Tax: 3.51
TOTAL DUE: $48.00
Payment: Visa Contactless`;

    const parsed = parseReceiptText(receiptText, 'USD');
    expect(parsed.merchant).toContain('TARGET STORES');
    expect(parsed.date).toBe('2026-04-12');
    expect(parsed.totalAmount).toBe(48);
    expect(parsed.taxAmount).toBe(3.51);
    expect(parsed.currency).toBe('USD');
    expect(parsed.confidence).toBeGreaterThanOrEqual(75);
    expect(parsed.isLowConfidence).toBe(false);
    expect(parsed.items.length).toBeGreaterThanOrEqual(2);
  });

  it('client and server receipt parsers never fabricate amounts or merchants on empty/noisy text', async () => {
    const clientBlank = parseReceiptText('', 'USD');
    expect(clientBlank.totalAmount).toBe(0);
    expect(clientBlank.isLowConfidence).toBe(true);
    expect(clientBlank.confidence).toBeLessThanOrEqual(30);

    const clientNoisy = parseReceiptText('### --- ... @@@', 'USD');
    expect(clientNoisy.totalAmount).toBe(0);
    expect(clientNoisy.isLowConfidence).toBe(true);

    const serverBlank = await parseReceiptData({ text: '' }, { allowExternalAi: false });
    expect(serverBlank.merchant).not.toContain('Cafe Coffee Day');
    expect(serverBlank.totalAmount).toBe(0);
    expect(serverBlank.taxAmount).toBe(0);
    expect(serverBlank.confidence).toBeLessThanOrEqual(25);
    expect(serverBlank.isLowConfidence).toBe(true);
    expect(serverBlank.warnings.length).toBeGreaterThan(0);

    const serverClear = await parseReceiptData(
      {
        text: `TRADER JOES #104\nDate: 2026-04-11\nSales Tax: $4.20\nGRAND TOTAL: $62.40\nPaid via Debit Card`,
      },
      { allowExternalAi: false }
    );
    expect(serverClear.merchant).toContain('TRADER JOES');
    expect(serverClear.date).toBe('2026-04-11');
    expect(serverClear.totalAmount).toBe(62.4);
    expect(serverClear.taxAmount).toBe(4.2);
    expect(serverClear.currency).toBe('USD');
    expect(serverClear.isLowConfidence).toBe(false);
  });

  it('voice parser extracts structured fields and never fabricates amounts on noisy speech', async () => {
    const noisy = await parseVoiceExpense('um uh hello testing mic', { allowExternalAi: false });
    expect(noisy.amount).toBe(0);
    expect(noisy.isLowConfidence).toBe(true);
    expect(noisy.needsReview).toBe(true);
    expect(noisy.confidence).toBeLessThanOrEqual(35);
    expect(noisy.warnings.length).toBeGreaterThan(0);

    const clearUsd = await parseVoiceExpense(
      'Paid $1,245.50 at Whole Foods Market for groceries with debit card',
      { allowExternalAi: false }
    );
    expect(clearUsd.amount).toBe(1245.5);
    expect(clearUsd.detectedCurrency).toBe('USD');
    expect(clearUsd.type).toBe('EXPENSE');
    expect(clearUsd.category).toBe('Groceries');
    expect(clearUsd.paymentMethod).toBe('Debit Card');
    expect(clearUsd.isLowConfidence).toBe(false);

    const salaryInr = await parseVoiceExpense(
      'Received 75,000 rupees monthly salary from Acme Corp via bank transfer',
      { allowExternalAi: false }
    );
    expect(salaryInr.amount).toBe(75000);
    expect(salaryInr.detectedCurrency).toBe('INR');
    expect(salaryInr.type).toBe('INCOME');
    expect(salaryInr.paymentMethod).toBe('Bank Transfer');
  });
});
