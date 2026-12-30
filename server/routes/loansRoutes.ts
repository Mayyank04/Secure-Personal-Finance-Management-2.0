import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { blockchainAdapter } from '../blockchain.js';
import { fromMinorUnits, toMinorUnits } from '../core/money.js';
import {
  sendSuccess,
  sendError,
  parsePositiveAmount,
  parseNonNegativeAmount,
  isValidIsoDate,
} from '../apiResponse.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { Loan, LoanRateType, LoanStatus, LoanType, Transaction } from '../types.js';
import {
  LENDER_PROJECTION_DISCLAIMER,
  ROUNDING_POLICY_NOTE,
  buildAmortizationSchedule,
  computeMonthlyEmi,
  computeRepaymentAllocation,
  simulateLoanPrepayment,
  validateInterestRate,
  validateTenureMonths,
} from '../services/loanService.js';

export const loansRouter = Router();

const VALID_LOAN_TYPES: LoanType[] = [
  'HOME_LOAN',
  'EDUCATION_LOAN',
  'PERSONAL_LOAN',
  'VEHICLE_LOAN',
  'CREDIT_CARD',
  'CREDIT_CARD_DEBT',
  'OTHER',
  'OTHER_DEBT',
];

const VALID_LOAN_STATUSES: LoanStatus[] = ['ACTIVE', 'PAID_OFF', 'CLOSED', 'DEFAULTED'];

function resolveFirstDueDate(dueDate: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return dueDate;
  }
  const dayMatch = dueDate.match(/\b(\d{1,2})\b/);
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1;
  const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = dayMatch ? Math.min(maxDay, Math.max(1, Number(dayMatch[1]))) : now.getUTCDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

async function computeAverageMonthlyIncome(userId: string): Promise<number | null> {
  const adapter = getDatabaseAdapter();
  const { transactions } = await adapter.queryTransactionsPaginated(userId, {
    type: 'INCOME',
    page: 1,
    limit: 500,
  });

  const monthlyTotals = new Map<string, number>();
  for (const tx of transactions) {
    if (tx.isReversed) continue;
    if (tx.type !== 'INCOME') continue;
    const monthKey = String(tx.date || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(monthKey)) continue;
    monthlyTotals.set(monthKey, (monthlyTotals.get(monthKey) || 0) + toMinorUnits(tx.amount));
  }

  if (monthlyTotals.size === 0) return null;
  let totalMinor = 0;
  for (const v of monthlyTotals.values()) {
    totalMinor += v;
  }
  const avgMinor = Math.round(totalMinor / monthlyTotals.size);
  return avgMinor > 0 ? fromMinorUnits(avgMinor) : null;
}

loansRouter.get('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();

    const loans = await adapter.getLoansForUser(userId);
    const activeLoans = loans.filter((l) => l.status === 'ACTIVE');
    const closedLoans = loans.filter((l) => l.status === 'CLOSED' || l.status === 'PAID_OFF');

    const totalPrincipalMinor = loans.reduce((s, l) => s + toMinorUnits(l.principal), 0);
    const totalOutstandingMinor = loans.reduce((s, l) => s + toMinorUnits(l.outstandingBalance), 0);
    const activeOutstandingMinor = activeLoans.reduce(
      (s, l) => s + toMinorUnits(l.outstandingBalance),
      0
    );
    const totalMonthlyEmiMinor = activeLoans.reduce((s, l) => s + toMinorUnits(l.emi), 0);

    const totalPrincipal = fromMinorUnits(totalPrincipalMinor);
    const totalOutstanding = fromMinorUnits(totalOutstandingMinor);
    const totalMonthlyEmi = fromMinorUnits(totalMonthlyEmiMinor);

    let weightedInterestRate = 0;
    if (activeLoans.length > 0 && activeOutstandingMinor > 0) {
      const weightedNumerator = activeLoans.reduce(
        (s, l) => s + l.interestRate * toMinorUnits(l.outstandingBalance),
        0
      );
      weightedInterestRate = Number((weightedNumerator / activeOutstandingMinor).toFixed(2));
    }

    const estimatedMonthlyIncome = await computeAverageMonthlyIncome(userId);
    const debtToIncomeRatio =
      estimatedMonthlyIncome !== null && estimatedMonthlyIncome > 0
        ? Number(((totalMonthlyEmi / estimatedMonthlyIncome) * 100).toFixed(1))
        : null;

    return sendSuccess(res, 200, {
      loans,
      summary: {
        totalPrincipal,
        totalOutstanding,
        totalMonthlyEmi,
        weightedInterestRate,
        activeLoansCount: activeLoans.length,
        closedLoansCount: closedLoans.length,
        debtToIncomeRatio,
        estimatedMonthlyIncome,
        lenderDisclaimer: LENDER_PROJECTION_DISCLAIMER,
        roundingPolicy: ROUNDING_POLICY_NOTE,
      },
    });
  } catch (err: any) {
    return sendError(res, 500, 'LOANS_FETCH_ERROR', 'Failed to retrieve debt and loan portfolio.');
  }
});

loansRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const loanId = req.params.id;
    const adapter = getDatabaseAdapter();

    const loan = await adapter.getLoanForUser(loanId, userId);
    if (!loan) {
      return sendError(res, 404, 'LOAN_NOT_FOUND', 'Loan record not found or inaccessible.');
    }

    return sendSuccess(res, 200, { loan });
  } catch (err: any) {
    return sendError(res, 500, 'LOAN_FETCH_ERROR', 'Failed to retrieve loan.');
  }
});

loansRouter.get('/:id/amortization', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const loanId = req.params.id;
    const adapter = getDatabaseAdapter();

    const loan = await adapter.getLoanForUser(loanId, userId);
    if (!loan) {
      return sendError(res, 404, 'LOAN_NOT_FOUND', 'Loan record not found or inaccessible.');
    }

    const extraLumpSumRaw = req.query.extraLumpSum ?? 0;
    const extraMonthlyRaw = req.query.extraMonthly ?? 0;
    const parsedLump = parseNonNegativeAmount(extraLumpSumRaw, 'Extra lump sum');
    if (parsedLump.error) return sendError(res, 400, 'VALIDATION_ERROR', parsedLump.error);
    const parsedExtraMonthly = parseNonNegativeAmount(extraMonthlyRaw, 'Extra monthly payment');
    if (parsedExtraMonthly.error) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedExtraMonthly.error);
    }

    const amortization = buildAmortizationSchedule({
      outstandingBalance: loan.outstandingBalance,
      annualInterestRate: loan.interestRate,
      tenureMonths: Math.max(1, loan.remainingMonths || loan.tenureMonths || 12),
      monthlyEmi: loan.emi,
      rateType: loan.rateType || 'FIXED',
      firstDueDate: resolveFirstDueDate(loan.dueDate),
      extraLumpSum: parsedLump.value,
      extraMonthlyPayment: parsedExtraMonthly.value,
    });

    return sendSuccess(res, 200, { loan, amortization });
  } catch (err: any) {
    return sendError(
      res,
      500,
      'LOAN_AMORTIZATION_ERROR',
      'Failed to calculate amortization schedule.'
    );
  }
});

loansRouter.post('/:id/prepayment-preview', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const loanId = req.params.id;
    const adapter = getDatabaseAdapter();

    const loan = await adapter.getLoanForUser(loanId, userId);
    if (!loan) {
      return sendError(res, 404, 'LOAN_NOT_FOUND', 'Loan record not found or inaccessible.');
    }

    const parsedLump = parseNonNegativeAmount(req.body.extraLumpSum ?? 0, 'Extra lump sum');
    if (parsedLump.error) return sendError(res, 400, 'VALIDATION_ERROR', parsedLump.error);

    const parsedExtraMonthly = parseNonNegativeAmount(
      req.body.extraMonthlyPayment ?? 0,
      'Extra monthly payment'
    );
    if (parsedExtraMonthly.error) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedExtraMonthly.error);
    }

    const firstDueDate = resolveFirstDueDate(loan.dueDate);
    const tenureMonths = Math.max(1, loan.remainingMonths || loan.tenureMonths || 12);

    const simulation = simulateLoanPrepayment({
      outstandingBalance: loan.outstandingBalance,
      annualInterestRate: loan.interestRate,
      tenureMonths,
      monthlyEmi: loan.emi,
      rateType: loan.rateType || 'FIXED',
      firstDueDate,
      extraLumpSum: parsedLump.value,
      extraMonthlyPayment: parsedExtraMonthly.value,
    });

    const acceleratedSchedule = buildAmortizationSchedule({
      outstandingBalance: loan.outstandingBalance,
      annualInterestRate: loan.interestRate,
      tenureMonths,
      monthlyEmi: loan.emi,
      rateType: loan.rateType || 'FIXED',
      firstDueDate,
      extraLumpSum: parsedLump.value,
      extraMonthlyPayment: parsedExtraMonthly.value,
    });

    return sendSuccess(res, 200, { loan, simulation, acceleratedSchedule });
  } catch (err: any) {
    return sendError(res, 500, 'LOAN_PREPAYMENT_ERROR', 'Failed to simulate loan prepayment.');
  }
});

loansRouter.post('/', idempotencyMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const {
      lender,
      loanName,
      loanType = 'PERSONAL_LOAN',
      rateType = 'FIXED',
      principal,
      outstandingBalance,
      interestRate,
      emi,
      dueDate = '5th of every month',
      startDate,
      maturityDate,
      tenureMonths = 60,
      remainingMonths,
      notes,
    } = req.body;

    if (!lender || typeof lender !== 'string' || lender.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Lender name is required.');
    }
    if (!loanName || typeof loanName !== 'string' || loanName.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Loan title / name is required.');
    }
    if (!VALID_LOAN_TYPES.includes(loanType)) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        `Loan type must be one of: ${VALID_LOAN_TYPES.join(', ')}.`
      );
    }
    if (rateType !== 'FIXED' && rateType !== 'VARIABLE') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Rate type must be FIXED or VARIABLE.');
    }

    const parsedPrincipal = parsePositiveAmount(principal, 'Principal amount');
    if (parsedPrincipal.error) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedPrincipal.error);
    }

    const rawOutstanding =
      outstandingBalance !== undefined ? outstandingBalance : parsedPrincipal.value;
    const parsedBalance = parseNonNegativeAmount(rawOutstanding, 'Outstanding balance');
    if (parsedBalance.error) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedBalance.error);
    }

    const rateCheck = validateInterestRate(interestRate);
    if (!rateCheck.ok) {
      return sendError(res, 400, 'VALIDATION_ERROR', rateCheck.error);
    }

    const tenureCheck = validateTenureMonths(tenureMonths);
    if (!tenureCheck.ok) {
      return sendError(res, 400, 'VALIDATION_ERROR', tenureCheck.error);
    }

    let resolvedRemaining = tenureCheck.value;
    if (remainingMonths !== undefined) {
      const remNum = Number(remainingMonths);
      if (!Number.isInteger(remNum) || remNum < 0 || remNum > tenureCheck.value) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          `Remaining tenure must be an integer between 0 and ${tenureCheck.value} months.`
        );
      }
      resolvedRemaining = remNum;
    }
    if (parsedBalance.value === 0) {
      resolvedRemaining = 0;
    }

    let numEmi: number;
    if (emi !== undefined && emi !== null && emi !== '') {
      const parsedEmi = parseNonNegativeAmount(emi, 'Monthly EMI');
      if (parsedEmi.error) return sendError(res, 400, 'VALIDATION_ERROR', parsedEmi.error);
      if (parsedBalance.value > 0 && parsedEmi.value <= 0) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Monthly EMI must be greater than zero for an active balance.'
        );
      }
      numEmi = parsedEmi.value;
    } else {
      numEmi = computeMonthlyEmi(
        parsedBalance.value,
        rateCheck.value,
        Math.max(1, resolvedRemaining || tenureCheck.value)
      );
    }

    const loanId = 'loan-' + crypto.randomBytes(6).toString('hex');
    const now = new Date().toISOString();
    const resolvedStart = startDate && isValidIsoDate(startDate) ? startDate : now.split('T')[0];
    const resolvedMaturity =
      maturityDate && isValidIsoDate(maturityDate)
        ? maturityDate
        : new Date(Date.now() + tenureCheck.value * 30.4375 * 86400000).toISOString().split('T')[0];

    const newLoan: Loan = {
      id: loanId,
      userId,
      lender: lender.trim(),
      loanName: loanName.trim(),
      loanType: loanType as LoanType,
      rateType: rateType as LoanRateType,
      principal: parsedPrincipal.value,
      outstandingBalance: parsedBalance.value,
      interestRate: rateCheck.value,
      emi: numEmi,
      dueDate: String(dueDate).trim() || '5th of every month',
      startDate: resolvedStart,
      maturityDate: resolvedMaturity,
      tenureMonths: tenureCheck.value,
      remainingMonths: resolvedRemaining,
      status: parsedBalance.value === 0 ? 'CLOSED' : 'ACTIVE',
      notes: typeof notes === 'string' && notes.trim() ? notes.trim() : undefined,
      createdAt: now,
      updatedAt: now,
    };

    const adapter = getDatabaseAdapter();
    await adapter.saveLoan(newLoan);
    db.loans.set(loanId, newLoan);

    db.recordAuditEvent({
      userId,
      eventType: 'LOAN_ADDED',
      description: `Registered ${newLoan.rateType} ${newLoan.loanType} "${newLoan.loanName}" with ${newLoan.lender} (${newLoan.interestRate}% APR, balance ${newLoan.outstandingBalance.toFixed(2)}).`,
    });

    return sendSuccess(res, 201, { loan: newLoan }, 'Loan registered successfully.');
  } catch (err: any) {
    return sendError(res, 500, 'LOAN_CREATE_ERROR', 'Failed to create loan record.');
  }
});

async function handleUpdateLoan(req: Request, res: Response) {
  try {
    const userId = (req as any).userId;
    const loanId = req.params.id;
    const adapter = getDatabaseAdapter();

    const loan = await adapter.getLoanForUser(loanId, userId);
    if (!loan) {
      return sendError(res, 404, 'LOAN_NOT_FOUND', 'Loan record not found or inaccessible.');
    }

    const {
      lender,
      loanName,
      loanType,
      rateType,
      principal,
      outstandingBalance,
      interestRate,
      emi,
      dueDate,
      startDate,
      maturityDate,
      tenureMonths,
      remainingMonths,
      status,
      notes,
    } = req.body;

    if (lender !== undefined) {
      if (typeof lender !== 'string' || lender.trim() === '') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Lender name cannot be empty.');
      }
      loan.lender = lender.trim();
    }

    if (loanName !== undefined) {
      if (typeof loanName !== 'string' || loanName.trim() === '') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Loan title cannot be empty.');
      }
      loan.loanName = loanName.trim();
    }

    if (loanType !== undefined) {
      if (!VALID_LOAN_TYPES.includes(loanType)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          `Loan type must be one of: ${VALID_LOAN_TYPES.join(', ')}.`
        );
      }
      loan.loanType = loanType as LoanType;
    }

    if (rateType !== undefined) {
      if (rateType !== 'FIXED' && rateType !== 'VARIABLE') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Rate type must be FIXED or VARIABLE.');
      }
      loan.rateType = rateType;
    }

    if (principal !== undefined) {
      const parsed = parsePositiveAmount(principal, 'Principal amount');
      if (parsed.error) return sendError(res, 400, 'VALIDATION_ERROR', parsed.error);
      loan.principal = parsed.value;
    }

    if (outstandingBalance !== undefined) {
      const parsed = parseNonNegativeAmount(outstandingBalance, 'Outstanding balance');
      if (parsed.error) return sendError(res, 400, 'VALIDATION_ERROR', parsed.error);
      loan.outstandingBalance = parsed.value;
      if (loan.outstandingBalance === 0 && status === undefined) {
        loan.status = 'CLOSED';
        loan.remainingMonths = 0;
      }
    }

    if (interestRate !== undefined) {
      const rateCheck = validateInterestRate(interestRate);
      if (!rateCheck.ok) return sendError(res, 400, 'VALIDATION_ERROR', rateCheck.error);
      loan.interestRate = rateCheck.value;
    }

    if (tenureMonths !== undefined) {
      const tenureCheck = validateTenureMonths(tenureMonths);
      if (!tenureCheck.ok) return sendError(res, 400, 'VALIDATION_ERROR', tenureCheck.error);
      loan.tenureMonths = tenureCheck.value;
      if ((loan.remainingMonths ?? tenureCheck.value) > loan.tenureMonths) {
        loan.remainingMonths = loan.tenureMonths;
      }
    }

    if (remainingMonths !== undefined) {
      const remNum = Number(remainingMonths);
      const maxTenure = loan.tenureMonths ?? 60;
      if (!Number.isInteger(remNum) || remNum < 0 || remNum > maxTenure) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          `Remaining tenure must be an integer between 0 and ${maxTenure} months.`
        );
      }
      loan.remainingMonths = remNum;
    }

    if (emi !== undefined) {
      const parsed = parseNonNegativeAmount(emi, 'EMI amount');
      if (parsed.error) return sendError(res, 400, 'VALIDATION_ERROR', parsed.error);
      if (loan.outstandingBalance > 0 && parsed.value <= 0) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Monthly EMI must be greater than zero while balance remains.'
        );
      }
      loan.emi = parsed.value;
    }

    if (dueDate !== undefined) loan.dueDate = String(dueDate);
    if (startDate !== undefined && isValidIsoDate(startDate)) loan.startDate = String(startDate);
    if (maturityDate !== undefined && isValidIsoDate(maturityDate)) {
      loan.maturityDate = String(maturityDate);
    }

    if (status !== undefined) {
      if (!VALID_LOAN_STATUSES.includes(status)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Status must be ACTIVE, PAID_OFF, CLOSED, or DEFAULTED.'
        );
      }
      loan.status = status as LoanStatus;
    }

    if (notes !== undefined) {
      loan.notes = typeof notes === 'string' && notes.trim() ? notes.trim() : undefined;
    }

    loan.updatedAt = new Date().toISOString();

    await adapter.saveLoan(loan);
    db.loans.set(loanId, loan);

    db.recordAuditEvent({
      userId,
      eventType: 'LOAN_UPDATED',
      description: `Updated details for loan "${loan.loanName}".`,
    });

    return sendSuccess(res, 200, { loan }, 'Loan updated successfully.');
  } catch (err: any) {
    return sendError(res, 500, 'LOAN_UPDATE_ERROR', 'Failed to update loan.');
  }
}

loansRouter.put('/:id', handleUpdateLoan);
loansRouter.patch('/:id', handleUpdateLoan);

loansRouter.post('/:id/payment', idempotencyMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const loanId = req.params.id;
    const adapter = getDatabaseAdapter();

    const loan = await adapter.getLoanForUser(loanId, userId);
    if (!loan) {
      return sendError(res, 404, 'LOAN_NOT_FOUND', 'Loan record not found or inaccessible.');
    }

    if (loan.status === 'CLOSED' || loan.status === 'PAID_OFF' || loan.outstandingBalance <= 0) {
      return sendError(
        res,
        409,
        'LOAN_ALREADY_CLOSED',
        'This loan is already paid off and closed.'
      );
    }

    const {
      paymentAmount,
      amount: legacyAmount,
      accountId,
      paymentMethod = 'Bank Transfer',
      paymentMode: rawPaymentMode = 'PRINCIPAL_REDUCTION',
      notes,
    } = req.body;

    if (rawPaymentMode !== 'PRINCIPAL_REDUCTION' && rawPaymentMode !== 'AMORTIZED_INSTALLMENT') {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'paymentMode must be PRINCIPAL_REDUCTION or AMORTIZED_INSTALLMENT.'
      );
    }
    const paymentMode: 'PRINCIPAL_REDUCTION' | 'AMORTIZED_INSTALLMENT' = rawPaymentMode;

    const suppliedAmount = paymentAmount !== undefined ? paymentAmount : legacyAmount;
    const parsedAmount =
      suppliedAmount !== undefined
        ? parsePositiveAmount(suppliedAmount, 'Payment amount')
        : { value: loan.emi };

    if ('error' in parsedAmount && parsedAmount.error) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedAmount.error);
    }

    const amount = parsedAmount.value;
    const allocation = computeRepaymentAllocation({
      outstandingBalance: loan.outstandingBalance,
      annualInterestRate: loan.interestRate,
      paymentAmount: amount,
      paymentMode,
    });

    if (!allocation.valid) {
      const statusCode = allocation.code === 'LOAN_ALREADY_CLOSED' ? 409 : 400;
      return sendError(
        res,
        statusCode,
        allocation.code || 'VALIDATION_ERROR',
        allocation.error || 'Invalid repayment amount.'
      );
    }

    let targetAccount = null;
    if (accountId) {
      targetAccount = await adapter.getAccountForUser(accountId, userId);
      if (!targetAccount) {
        return sendError(
          res,
          404,
          'ACCOUNT_NOT_FOUND',
          'Selected funding account was not found or is inaccessible.'
        );
      }
      if (targetAccount.status === 'CLOSED') {
        return sendError(
          res,
          409,
          'ACCOUNT_ARCHIVED',
          'Cannot debit an archived or closed account for loan repayment.'
        );
      }
    } else {
      const accounts = await adapter.getAccountsForUser(userId);
      targetAccount = accounts.find((a) => a.status !== 'CLOSED') || null;
    }

    const nowIso = new Date().toISOString();
    const todayDate = nowIso.split('T')[0];
    loan.updatedAt = nowIso;

    const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
    const canonicalData = {
      id: txId,
      userId,
      date: todayDate,
      amount: allocation.paymentAmount,
      type: 'EXPENSE' as const,
      category: 'Bills' as const,
      merchant: loan.lender,
    };

    const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
    const { record: onChainRecord } = await blockchainAdapter.appendRecordAtomic({
      eventType: 'TRANSACTION_RECORDED',
      recordId: txId,
      sha256Hash: blockchainHash,
      userId,
    });

    const allocationSummary =
      paymentMode === 'AMORTIZED_INSTALLMENT'
        ? `Principal: ${allocation.principalComponent.toFixed(2)}, Interest: ${allocation.interestComponent.toFixed(2)}`
        : `Direct principal reduction: ${allocation.principalComponent.toFixed(2)}`;

    const newTx: Transaction = {
      id: txId,
      userId,
      accountId: targetAccount?.id,
      accountName: targetAccount?.name,
      date: todayDate,
      description: allocation.isFullPayoff
        ? `Loan Payoff: ${loan.loanName}`
        : `Loan Payment: ${loan.loanName}`,
      cleanDescription: `Loan Payment - ${loan.lender}`,
      amount: allocation.paymentAmount,
      type: 'EXPENSE',
      category: 'Bills',
      paymentMethod,
      merchant: loan.lender,
      notes: notes ? `${notes} (${allocationSummary})` : allocationSummary,
      source: 'MANUAL',
      aiConfidence: 100,
      aiPredictedCategory: 'Bills',
      userCorrected: false,
      blockchainHash,
      blockNumber: onChainRecord.blockNumber,
      blockchainVerified: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    let updatedAccountBalance: number | undefined;
    if (targetAccount) {
      const payRes = await adapter.payLoanEmiAtomic({
        loan,
        paymentAmount: allocation.paymentAmount,
        principalReduction: allocation.principalComponent,
        transaction: newTx,
        account: targetAccount,
        auditEvent: {
          id: 'aud-' + crypto.randomBytes(6).toString('hex'),
          userId,
          eventType: allocation.isFullPayoff ? 'LOAN_PAID_OFF' : 'LOAN_PAYMENT_RECORDED',
          description: `Recorded payment of ${allocation.paymentAmount.toFixed(2)} for "${loan.loanName}" (${allocationSummary}).`,
          timestamp: nowIso,
          ipAddress: req.ip || '127.0.0.1',
          userAgent: (req.headers['user-agent'] as string) || 'Modern Web Client',
          blockchainTxId: blockchainHash,
        },
        ledgerRecord: onChainRecord,
      });

      if (payRes.updatedOutstandingBalance !== undefined) {
        loan.outstandingBalance = payRes.updatedOutstandingBalance;
      }
      if (payRes.updatedRemainingMonths !== undefined) {
        loan.remainingMonths = payRes.updatedRemainingMonths;
      }
      if (payRes.updatedStatus !== undefined) {
        loan.status = payRes.updatedStatus;
      }

      db.transactions.set(txId, newTx);
      if (payRes.updatedBalance !== undefined) {
        updatedAccountBalance = payRes.updatedBalance;
        targetAccount.currentBalance = payRes.updatedBalance;
        targetAccount.availableBalance = payRes.updatedAvailableBalance ?? payRes.updatedBalance;
        db.accounts.set(targetAccount.id, targetAccount);
      }
    } else {
      loan.outstandingBalance = allocation.newOutstandingBalance;
      loan.remainingMonths = allocation.isFullPayoff
        ? 0
        : Math.max(0, (loan.remainingMonths || 1) - 1);
      if (loan.outstandingBalance === 0) loan.status = 'CLOSED';
      await adapter.saveLoan(loan);
      db.recordAuditEvent({
        userId,
        eventType: allocation.isFullPayoff ? 'LOAN_PAID_OFF' : 'LOAN_PAYMENT_RECORDED',
        description: `Recorded unlinked payment of ${allocation.paymentAmount.toFixed(2)} for "${loan.loanName}" (${allocationSummary}).`,
      });
    }

    db.loans.set(loan.id, loan);

    return sendSuccess(
      res,
      200,
      {
        loan,
        transaction: targetAccount ? newTx : undefined,
        allocation: {
          ...allocation,
          paymentMode,
        },
        updatedAccountBalance,
      },
      allocation.isFullPayoff
        ? `Loan "${loan.loanName}" has been paid off and closed.`
        : `Payment of ${allocation.paymentAmount.toFixed(2)} recorded for ${loan.loanName}.`
    );
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg === 'LOAN_NOT_FOUND') {
      return sendError(res, 404, 'LOAN_NOT_FOUND', 'Loan record not found or inaccessible.');
    }
    if (msg === 'LOAN_ALREADY_CLOSED') {
      return sendError(
        res,
        409,
        'LOAN_ALREADY_CLOSED',
        'This loan is already paid off and closed.'
      );
    }
    if (msg === 'ACCOUNT_ARCHIVED') {
      return sendError(res, 409, 'ACCOUNT_ARCHIVED', 'Cannot debit an archived or closed account.');
    }
    if (msg === 'OVERPAYMENT_EXCEEDS_BALANCE') {
      return sendError(
        res,
        400,
        'OVERPAYMENT_EXCEEDS_BALANCE',
        'Payment principal reduction exceeds the remaining outstanding balance.'
      );
    }
    if (msg === 'TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED') {
      return sendError(
        res,
        404,
        'ACCOUNT_NOT_FOUND',
        'Target funding account not found or unauthorized.'
      );
    }
    return sendError(res, 500, 'LOAN_PAYMENT_ERROR', 'Failed to record loan payment.');
  }
});

loansRouter.delete('/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const loanId = req.params.id;
    const adapter = getDatabaseAdapter();

    const loan = await adapter.getLoanForUser(loanId, userId);
    if (!loan) {
      return sendError(res, 404, 'LOAN_NOT_FOUND', 'Loan record not found or inaccessible.');
    }

    await adapter.deleteLoan(loanId, userId);
    db.loans.delete(loanId);

    db.recordAuditEvent({
      userId,
      eventType: 'LOAN_DELETED',
      description: `Deleted loan "${loan.loanName}".`,
    });

    return sendSuccess(res, 200, { id: loanId }, 'Loan deleted successfully.');
  } catch (err: any) {
    return sendError(res, 500, 'LOAN_DELETE_ERROR', 'Failed to delete loan.');
  }
});
