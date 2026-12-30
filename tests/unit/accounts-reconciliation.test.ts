import { describe, it, expect } from 'vitest';
import {
  computeAccountReconciliation,
  computeAccountsPortfolioSummary,
  computeAvailableBalance,
  VALID_ACCOUNT_TYPES,
} from '../../server/services/accountService.js';
import type { FinancialAccount, Loan, Transaction } from '../../server/types.js';

function makeAccount(overrides: Partial<FinancialAccount>): FinancialAccount {
  return {
    id: 'acc-1',
    userId: 'usr-1',
    name: 'Checking',
    institution: 'Metro Bank',
    accountType: 'BANK',
    maskedIdentifier: '•••• 1234',
    currency: 'USD',
    openingBalance: 1000,
    currentBalance: 1000,
    availableBalance: 1000,
    status: 'ACTIVE',
    isDemo: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: 'tx-1',
    userId: 'usr-1',
    accountId: 'acc-1',
    date: '2026-06-10',
    description: 'Entry',
    amount: 100,
    type: 'EXPENSE',
    category: 'Other',
    paymentMethod: 'Bank Transfer',
    merchant: 'Merchant',
    aiConfidence: 100,
    blockchainHash: 'hash',
    blockNumber: 1,
    blockchainVerified: true,
    createdAt: '2026-06-10T10:00:00Z',
    updatedAt: '2026-06-10T10:00:00Z',
    ...overrides,
  };
}

describe('Phase 09 — Accounts Lifecycle, Reconciliation & Net-Worth Engine', () => {
  it('supports cash, bank, savings, credit cards, investments, assets, and liabilities', () => {
    expect(VALID_ACCOUNT_TYPES).toEqual(
      expect.arrayContaining([
        'BANK',
        'SAVINGS',
        'CASH',
        'UPI',
        'DEBIT_CARD',
        'CREDIT_CARD',
        'INVESTMENT',
        'ASSET',
        'LIABILITY',
      ])
    );
  });

  it('computes exact credit-card available balance and clamps over-limit to zero', () => {
    expect(computeAvailableBalance('CREDIT_CARD', -425.75, 5000)).toBe(4574.25);
    expect(computeAvailableBalance('CREDIT_CARD', -5200, 5000)).toBe(0);
    expect(computeAvailableBalance('SAVINGS', 12500.5)).toBe(12500.5);
  });

  it('excludes archived (CLOSED) accounts from net worth and reconciles assets, liabilities, and loans across multiple currencies', () => {
    const accounts: FinancialAccount[] = [
      makeAccount({
        id: 'acc-sav',
        accountType: 'SAVINGS',
        currency: 'USD',
        currentBalance: 8000.5,
        availableBalance: 8000.5,
      }),
      makeAccount({
        id: 'acc-asset',
        accountType: 'ASSET',
        currency: 'EUR',
        currentBalance: 2500,
        availableBalance: 2500,
      }),
      makeAccount({
        id: 'acc-cc',
        accountType: 'CREDIT_CARD',
        currency: 'USD',
        currentBalance: -600.25,
        creditLimit: 4000,
        availableBalance: 3399.75,
      }),
      makeAccount({
        id: 'acc-liab',
        accountType: 'LIABILITY',
        currency: 'USD',
        currentBalance: -400.25,
        availableBalance: -400.25,
      }),
      makeAccount({
        id: 'acc-archived',
        accountType: 'BANK',
        currency: 'USD',
        currentBalance: 99999,
        availableBalance: 99999,
        status: 'CLOSED',
      }),
    ];

    const loans: Loan[] = [
      {
        id: 'loan-1',
        userId: 'usr-1',
        lender: 'Credit Union',
        loanName: 'Equipment Loan',
        loanType: 'PERSONAL_LOAN',
        principal: 3000,
        outstandingBalance: 1500,
        interestRate: 7.5,
        emi: 250,
        dueDate: '2026-12-25',
        startDate: '2026-01-01',
        maturityDate: '2027-06-01',
        status: 'ACTIVE',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
    ];

    const summary = computeAccountsPortfolioSummary(accounts, loans);
    expect(summary.activeAccountCount).toBe(4);
    expect(summary.archivedAccountCount).toBe(1);
    expect(summary.totalAssets).toBe(10500.5); // 8000.50 + 2500 (archived 99999 excluded!)
    expect(summary.totalAccountLiabilities).toBe(1000.5); // 600.25 + 400.25
    expect(summary.totalLoanLiabilities).toBe(1500);
    expect(summary.totalLiabilities).toBe(2500.5);
    expect(summary.netLiquidBalance).toBe(9500);
    expect(summary.totalNetWorth).toBe(8000);
    expect(summary.hasMultipleCurrencies).toBe(true);
    expect(summary.accountsByCurrency).toHaveLength(2);
    expect(summary.reconciled).toBe(true);
  });

  it('derives chronological running balance history and detects stored-vs-ledger drift accurately', () => {
    const acc = makeAccount({
      id: 'acc-hist',
      openingBalance: 1000,
      currentBalance: 1350.25, // Drifted by +$100 vs ledger!
      availableBalance: 1350.25,
      createdAt: '2026-06-01T00:00:00Z',
    });

    const txs: Transaction[] = [
      makeTx({
        id: 'tx-a',
        accountId: 'acc-hist',
        date: '2026-06-05',
        type: 'INCOME',
        amount: 500.5,
      }),
      makeTx({
        id: 'tx-b',
        accountId: 'acc-hist',
        date: '2026-06-12',
        type: 'EXPENSE',
        amount: 250.25,
      }),
    ];

    const recon = computeAccountReconciliation(acc, txs);
    expect(recon.expectedBalance).toBe(1250.25); // 1000 + 500.50 - 250.25
    expect(recon.storedBalance).toBe(1350.25);
    expect(recon.discrepancy).toBe(-100);
    expect(recon.isReconciled).toBe(false);
    expect(recon.history).toHaveLength(3);
    expect(recon.history.map((h) => h.balance)).toEqual([1000, 1500.5, 1250.25]);
  });
});
