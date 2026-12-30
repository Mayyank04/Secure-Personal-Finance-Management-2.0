import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { blockchainAdapter } from '../blockchain.js';
import {
  cleanTransactionDescription,
  predictTransactionCategory,
} from '../ai_ml.js';
import { uploadRateLimiter } from '../security.js';
import {
  sendSuccess,
  sendError,
  parsePositiveAmount,
  isValidIsoDate,
  parsePaginationParams,
} from '../apiResponse.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { roundMoney } from '../core/money.js';
import {
  assertSupportedCurrency,
  currencyService,
  CurrencyServiceError,
  roundForCurrency,
  roundRate,
} from '../currencyService.js';
import type {
  Transaction,
  TransactionCategory,
  TransactionType,
  FinancialAccount,
  BlockchainRecord,
} from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
}

const SINGLE_LEG_TYPES = new Set<TransactionType>(['INCOME', 'EXPENSE', 'REFUND', 'ADJUSTMENT']);

export const transactionsRouter = Router();

transactionsRouter.post('/categorize-preview', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const { description = '', amount = 0, type = 'EXPENSE' } = req.body || {};
    const userFeedback = await getDatabaseAdapter().getCategoryFeedbackForUser(userId);
    const { cleaned, extractedMerchant } = cleanTransactionDescription(String(description));
    const prediction = predictTransactionCategory(
      cleaned,
      Number(amount) || 0,
      String(type).toUpperCase() === 'INCOME' ? 'INCOME' : 'EXPENSE',
      userFeedback
    );

    return res.json({
      cleanDescription: cleaned,
      extractedMerchant,
      predictedCategory: prediction.predictedCategory,
      subcategory: prediction.subcategory,
      confidence: prediction.confidence,
      isUncertain: prediction.isUncertain,
      learnedFromUserFeedback: Boolean(prediction.learnedFromUserFeedback),
      feedbackMatchId: prediction.feedbackMatchId,
      alternativeCategories: prediction.alternativeCategories || [],
      reasons: prediction.reasons,
      explanation: prediction.explanation,
    });
  } catch {
    return sendError(res, 500, 'CATEGORIZE_PREVIEW_ERROR', 'Failed to preview category.');
  }
});

transactionsRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const adapter = getDatabaseAdapter();

    const {
      search,
      category,
      type,
      paymentMethod,
      accountId,
      startDate,
      endDate,
      minAmount,
      maxAmount,
      sortBy = 'date',
      sortOrder = 'desc',
    } = req.query as Record<string, string>;

    const { page, limit } = parsePaginationParams(req.query, 15, 100);

    const parsedMin = minAmount !== undefined && minAmount !== '' ? Number(minAmount) : undefined;
    const parsedMax = maxAmount !== undefined && maxAmount !== '' ? Number(maxAmount) : undefined;

    const { transactions: paginatedItems, totalCount } = await adapter.queryTransactionsPaginated(
      userId,
      {
        search,
        category,
        type,
        paymentMethod,
        accountId,
        startDate,
        endDate,
        minAmount: parsedMin !== undefined && Number.isFinite(parsedMin) ? parsedMin : undefined,
        maxAmount: parsedMax !== undefined && Number.isFinite(parsedMax) ? parsedMax : undefined,
        sortBy,
        sortOrder: sortOrder === 'asc' ? 'asc' : 'desc',
        page,
        limit,
      }
    );

    const userAccounts = await adapter.getAccountsForUser(userId);
    const accountNameById = new Map(userAccounts.map((a) => [a.id, a.name]));
    for (const tx of paginatedItems) {
      if (tx.accountId && !tx.accountName) {
        tx.accountName = accountNameById.get(tx.accountId) || db.accounts.get(tx.accountId)?.name;
      }
      if (tx.counterpartyAccountId && !tx.counterpartyAccountName) {
        tx.counterpartyAccountName =
          accountNameById.get(tx.counterpartyAccountId) ||
          db.accounts.get(tx.counterpartyAccountId)?.name;
      }
    }

    const totalPages = Math.ceil(totalCount / limit) || 1;

    return sendSuccess(res, 200, {
      transactions: paginatedItems,
      pagination: {
        page,
        limit,
        totalCount,
        totalPages,
      },
    });
  } catch {
    return sendError(res, 500, 'TRANSACTIONS_FETCH_ERROR', 'Failed to retrieve transactions.');
  }
});

/**
 * Atomic, deadlock-free account-to-account transfer.
 * Creates two linked TRANSFER legs (OUT & IN) sharing a transferGroupId.
 * Excluded from dashboard income and expenditure sums so net worth stays invariant.
 */
transactionsRouter.post(
  '/transfer',
  idempotencyMiddleware,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.userId!;
      const {
        fromAccountId,
        toAccountId,
        amount,
        date = new Date().toISOString().split('T')[0],
        description,
        notes = '',
      } = req.body || {};

      if (!fromAccountId || !toAccountId) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Both source (fromAccountId) and destination (toAccountId) accounts are required.'
        );
      }

      if (String(fromAccountId) === String(toAccountId)) {
        return sendError(
          res,
          400,
          'SAME_ACCOUNT_TRANSFER',
          'Source and destination accounts must be different.'
        );
      }

      const parsedAmount = parsePositiveAmount(amount, 'Transfer amount');
      if (parsedAmount.error) {
        return sendError(res, 400, 'VALIDATION_ERROR', parsedAmount.error);
      }

      if (!isValidIsoDate(date)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid date format. Must be YYYY-MM-DD.');
      }

      const adapter = getDatabaseAdapter();
      const [fromAcc, toAcc] = await Promise.all([
        adapter.getAccountForUser(String(fromAccountId), userId),
        adapter.getAccountForUser(String(toAccountId), userId),
      ]);

      if (!fromAcc || !toAcc) {
        return sendError(
          res,
          404,
          'ACCOUNT_NOT_FOUND',
          'One or both transfer accounts were not found or do not belong to the authenticated user.'
        );
      }

      if (fromAcc.status === 'CLOSED' || toAcc.status === 'CLOSED') {
        return sendError(
          res,
          409,
          'ACCOUNT_ARCHIVED',
          'Cannot transfer funds involving an archived account. Reactivate the account first.'
        );
      }

      if (fromAcc.currency !== toAcc.currency) {
        return sendError(
          res,
          400,
          'CURRENCY_MISMATCH',
          `Cannot transfer directly between ${fromAcc.currency} and ${toAcc.currency} accounts without an explicit FX conversion.`
        );
      }

      const exactAmount = roundMoney(parsedAmount.value);
      const transferGroupId = 'trf-' + crypto.randomBytes(6).toString('hex');
      const outId = 'tx-' + crypto.randomBytes(8).toString('hex');
      const inId = 'tx-' + crypto.randomBytes(8).toString('hex');
      const now = new Date().toISOString();

      const baseDesc =
        typeof description === 'string' && description.trim()
          ? description.trim()
          : `Transfer: ${fromAcc.name} → ${toAcc.name}`;

      const outHash = blockchainAdapter.computeCanonicalTransactionHash({
        id: outId,
        userId,
        date,
        amount: exactAmount,
        type: 'TRANSFER',
        category: 'Other',
        merchant: toAcc.name,
      });
      const { record: outRecord } = await blockchainAdapter.appendRecordAtomic({
        eventType: 'TRANSACTION_RECORDED',
        recordId: outId,
        sha256Hash: outHash,
        userId,
      });

      const inHash = blockchainAdapter.computeCanonicalTransactionHash({
        id: inId,
        userId,
        date,
        amount: exactAmount,
        type: 'TRANSFER',
        category: 'Other',
        merchant: fromAcc.name,
      });
      const { record: inRecord } = await blockchainAdapter.appendRecordAtomic({
        eventType: 'TRANSACTION_RECORDED',
        recordId: inId,
        sha256Hash: inHash,
        userId,
      });

      const outgoingTransaction: Transaction = {
        id: outId,
        userId,
        accountId: fromAcc.id,
        accountName: fromAcc.name,
        source: 'MANUAL',
        date,
        description: `${baseDesc} (Out)`,
        cleanDescription: baseDesc,
        amount: exactAmount,
        type: 'TRANSFER',
        category: 'Other',
        paymentMethod: 'Bank Transfer',
        merchant: toAcc.name,
        notes: notes ? String(notes).trim() : `Transfer to ${toAcc.name}`,
        aiConfidence: 100,
        aiPredictedCategory: 'Other',
        transferGroupId,
        transferDirection: 'OUT',
        counterpartyAccountId: toAcc.id,
        counterpartyAccountName: toAcc.name,
        blockchainHash: outHash,
        blockNumber: outRecord.blockNumber,
        blockchainVerified: true,
        createdAt: now,
        updatedAt: now,
      };

      const incomingTransaction: Transaction = {
        id: inId,
        userId,
        accountId: toAcc.id,
        accountName: toAcc.name,
        source: 'MANUAL',
        date,
        description: `${baseDesc} (In)`,
        cleanDescription: baseDesc,
        amount: exactAmount,
        type: 'TRANSFER',
        category: 'Other',
        paymentMethod: 'Bank Transfer',
        merchant: fromAcc.name,
        notes: notes ? String(notes).trim() : `Transfer from ${fromAcc.name}`,
        aiConfidence: 100,
        aiPredictedCategory: 'Other',
        transferGroupId,
        transferDirection: 'IN',
        counterpartyAccountId: fromAcc.id,
        counterpartyAccountName: fromAcc.name,
        blockchainHash: inHash,
        blockNumber: inRecord.blockNumber,
        blockchainVerified: true,
        createdAt: now,
        updatedAt: now,
      };

      const transferResult = await adapter.createTransferAtomic({
        userId,
        fromAccountId: fromAcc.id,
        toAccountId: toAcc.id,
        amount: exactAmount,
        outgoingTransaction,
        incomingTransaction,
        auditEvent: {
          id: 'aud-' + crypto.randomBytes(6).toString('hex'),
          userId,
          eventType: 'ACCOUNT_TRANSFER',
          description: `Transferred ${exactAmount} ${fromAcc.currency} from "${fromAcc.name}" to "${toAcc.name}" (${transferGroupId}).`,
          timestamp: now,
          ipAddress: req.ip || '127.0.0.1',
          userAgent: String(req.headers['user-agent'] || 'Web Client').slice(0, 120),
          blockchainTxId: outHash,
        },
        ledgerRecords: [outRecord, inRecord],
      });

      fromAcc.currentBalance = transferResult.fromAccountBalance;
      fromAcc.availableBalance = transferResult.fromAccountAvailableBalance;
      fromAcc.updatedAt = now;
      db.accounts.set(fromAcc.id, fromAcc);

      toAcc.currentBalance = transferResult.toAccountBalance;
      toAcc.availableBalance = transferResult.toAccountAvailableBalance;
      toAcc.updatedAt = now;
      db.accounts.set(toAcc.id, toAcc);

      db.transactions.set(outId, outgoingTransaction);
      db.transactions.set(inId, incomingTransaction);

      return sendSuccess(
        res,
        201,
        {
          transferGroupId,
          outgoingTransaction,
          incomingTransaction,
          fromAccountBalance: transferResult.fromAccountBalance,
          toAccountBalance: transferResult.toAccountBalance,
        },
        `Transferred ${exactAmount} ${fromAcc.currency} atomically between accounts.`
      );
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message || '';
      if (msg === 'TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED') {
        return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Target transfer account not found.');
      }
      if (msg === 'ACCOUNT_ARCHIVED') {
        return sendError(
          res,
          409,
          'ACCOUNT_ARCHIVED',
          'Cannot transfer using an archived account.'
        );
      }
      if (msg === 'CURRENCY_MISMATCH') {
        return sendError(
          res,
          400,
          'CURRENCY_MISMATCH',
          'Transfer accounts must use the same currency.'
        );
      }
      if (msg === 'SAME_ACCOUNT_TRANSFER') {
        return sendError(
          res,
          400,
          'SAME_ACCOUNT_TRANSFER',
          'Source and destination accounts must differ.'
        );
      }
      return sendError(res, 500, 'TRANSFER_CREATE_ERROR', 'Failed to complete atomic transfer.');
    }
  }
);

transactionsRouter.get('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const txId = req.params.id;
    const adapter = getDatabaseAdapter();

    let tx = await adapter.getTransactionForUser(txId, userId);
    if (!tx && userId === 'usr-demo-fintech-01') {
      const memTx = db.transactions.get(txId);
      if (memTx && memTx.userId === userId) tx = memTx;
    }

    if (!tx) {
      return sendError(res, 404, 'TRANSACTION_NOT_FOUND', 'Transaction not found or inaccessible.');
    }

    if (tx.accountId && !tx.accountName) {
      const acc = await adapter.getAccountForUser(tx.accountId, userId);
      if (acc) tx.accountName = acc.name;
    }

    return sendSuccess(res, 200, { transaction: tx });
  } catch {
    return sendError(res, 500, 'TRANSACTION_FETCH_ERROR', 'Failed to retrieve transaction.');
  }
});

transactionsRouter.post(
  '/',
  idempotencyMiddleware,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.userId!;
      const {
        description,
        amount,
        type = 'EXPENSE',
        adjustmentDirection,
        category: manualCategory,
        paymentMethod = 'Credit Card',
        merchant,
        date = new Date().toISOString().split('T')[0],
        notes = '',
        isRecurring = false,
        recurringFrequency,
        accountId,
        receiptId,
        billId,
        source = 'MANUAL',
        originalCurrency,
        originalAmount,
        exchangeRate,
        convertedCurrency,
        autoConvertFx = false,
      } = req.body || {};

      if (!description || typeof description !== 'string' || description.trim() === '') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Transaction description is required.');
      }

      if (date && !isValidIsoDate(date)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid date format. Must be YYYY-MM-DD.');
      }

      const upperType = String(type).toUpperCase() as TransactionType;
      if (upperType === 'TRANSFER') {
        return sendError(
          res,
          400,
          'USE_TRANSFER_ENDPOINT',
          'Account-to-account transfers must be submitted through POST /api/transactions/transfer for double-entry atomicity.'
        );
      }

      if (!SINGLE_LEG_TYPES.has(upperType)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Type must be INCOME, EXPENSE, REFUND, or ADJUSTMENT.'
        );
      }

      let resolvedAdjDirection: 'CREDIT' | 'DEBIT' | undefined;
      if (upperType === 'ADJUSTMENT') {
        const dir = String(adjustmentDirection || 'DEBIT').toUpperCase();
        if (dir !== 'CREDIT' && dir !== 'DEBIT') {
          return sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'adjustmentDirection must be CREDIT or DEBIT for ADJUSTMENT entries.'
          );
        }
        resolvedAdjDirection = dir;
      }

      const adapter = getDatabaseAdapter();
      let targetAccount: FinancialAccount | null = null;
      if (accountId) {
        targetAccount = await adapter.getAccountForUser(String(accountId), userId);
        if (!targetAccount) {
          return sendError(
            res,
            404,
            'ACCOUNT_NOT_FOUND',
            'Target account not found or does not belong to the authenticated user.'
          );
        }
        if (targetAccount.status === 'CLOSED') {
          return sendError(
            res,
            409,
            'ACCOUNT_ARCHIVED',
            `Account "${targetAccount.name}" is archived. Reactivate it before posting new transactions.`
          );
        }
      }

      // Optional multi-currency FX provenance resolution
      let resolvedAmountValue: number;
      let fxOriginalCurrency: string | undefined;
      let fxOriginalAmount: number | undefined;
      let fxExchangeRate: number | undefined;
      let fxConvertedCurrency: string | undefined;

      const hasFxInput =
        originalCurrency !== undefined &&
        originalCurrency !== null &&
        String(originalCurrency).trim() !== '';

      if (hasFxInput) {
        try {
          fxOriginalCurrency = assertSupportedCurrency(String(originalCurrency), 'originalCurrency');
          const profile = await adapter.getProfileForUser(userId);
          fxConvertedCurrency = assertSupportedCurrency(
            String(convertedCurrency || targetAccount?.currency || profile?.preferredCurrency || 'INR'),
            'convertedCurrency'
          );
        } catch (fxErr: unknown) {
          if (fxErr instanceof CurrencyServiceError) {
            return sendError(res, fxErr.statusCode, fxErr.code, fxErr.message);
          }
          throw fxErr;
        }

        const parsedOrig = parsePositiveAmount(
          originalAmount !== undefined ? originalAmount : amount,
          'Original transaction amount'
        );
        if (parsedOrig.error) {
          return sendError(res, 400, 'VALIDATION_ERROR', parsedOrig.error);
        }
        fxOriginalAmount = roundForCurrency(parsedOrig.value, fxOriginalCurrency);

        if (autoConvertFx || amount === undefined || amount === null || amount === '') {
          try {
            const conv = await currencyService.convert(
              fxOriginalAmount,
              fxOriginalCurrency,
              fxConvertedCurrency
            );
            resolvedAmountValue = conv.convertedAmount;
            fxExchangeRate = conv.rate;
          } catch (fxErr: unknown) {
            if (fxErr instanceof CurrencyServiceError) {
              return sendError(res, fxErr.statusCode, fxErr.code, fxErr.message);
            }
            throw fxErr;
          }
        } else {
          const parsedConv = parsePositiveAmount(amount, 'Transaction amount');
          if (parsedConv.error) {
            return sendError(res, 400, 'VALIDATION_ERROR', parsedConv.error);
          }
          resolvedAmountValue = roundForCurrency(parsedConv.value, fxConvertedCurrency);

          if (exchangeRate !== undefined && exchangeRate !== null && exchangeRate !== '') {
            const numericRate = Number(exchangeRate);
            if (!Number.isFinite(numericRate) || numericRate <= 0) {
              return sendError(
                res,
                400,
                'VALIDATION_ERROR',
                'exchangeRate must be a positive finite number.'
              );
            }
            fxExchangeRate = roundRate(numericRate, 6);
          } else {
            fxExchangeRate = roundRate(resolvedAmountValue / fxOriginalAmount, 6);
          }
        }
      } else {
        const parsedAmount = parsePositiveAmount(amount, 'Transaction amount');
        if (parsedAmount.error) {
          return sendError(res, 400, 'VALIDATION_ERROR', parsedAmount.error);
        }
        resolvedAmountValue = roundMoney(parsedAmount.value);
      }

      const parsedAmount = { value: resolvedAmountValue };

      if (receiptId) {
        const rcpt = await adapter.getReceiptForUser(String(receiptId), userId);
        if (!rcpt) {
          return sendError(
            res,
            404,
            'RECEIPT_NOT_FOUND',
            'Attached receipt not found or does not belong to the authenticated user.'
          );
        }
      }

      const { cleaned, extractedMerchant } = cleanTransactionDescription(description);
      const userFeedback = await adapter.getCategoryFeedbackForUser(userId);
      const prediction = predictTransactionCategory(
        cleaned,
        parsedAmount.value,
        upperType === 'INCOME' ? 'INCOME' : 'EXPENSE',
        userFeedback
      );
      const finalCategory: TransactionCategory = manualCategory || prediction.predictedCategory;
      const finalMerchant = merchant ? String(merchant).trim() : extractedMerchant;

      const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
      const canonicalData = {
        id: txId,
        userId,
        date,
        amount: roundMoney(parsedAmount.value),
        type: upperType,
        category: finalCategory,
        merchant: finalMerchant,
      };

      const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
      const { record: onChainRecord } = await blockchainAdapter.appendRecordAtomic({
        eventType: 'TRANSACTION_RECORDED',
        recordId: txId,
        sha256Hash: blockchainHash,
        userId,
      });

      const now = new Date().toISOString();
      const newTx: Transaction = {
        id: txId,
        userId,
        accountId: targetAccount?.id,
        accountName: targetAccount?.name,
        receiptId: receiptId ? String(receiptId) : undefined,
        billId: billId ? String(billId) : undefined,
        source,
        date,
        description: description.trim(),
        cleanDescription: cleaned,
        amount: roundMoney(parsedAmount.value),
        type: upperType,
        adjustmentDirection: resolvedAdjDirection,
        category: finalCategory,
        paymentMethod,
        merchant: finalMerchant,
        notes,
        isRecurring: Boolean(isRecurring),
        recurringFrequency: isRecurring ? recurringFrequency || 'MONTHLY' : undefined,
        aiConfidence: manualCategory ? 100 : prediction.confidence,
        aiPredictedCategory: prediction.predictedCategory,
        userCorrected: Boolean(manualCategory && manualCategory !== prediction.predictedCategory),
        originalCurrency: fxOriginalCurrency,
        originalAmount: fxOriginalAmount,
        exchangeRate: fxExchangeRate,
        convertedCurrency: fxConvertedCurrency,
        blockchainHash,
        blockNumber: onChainRecord.blockNumber,
        blockchainVerified: true,
        createdAt: now,
        updatedAt: now,
      };

      const atomicResult = await adapter.createTransactionAtomic({
        transaction: newTx,
        account: targetAccount || undefined,
        auditEvent: {
          id: 'aud-' + crypto.randomBytes(6).toString('hex'),
          userId,
          eventType: 'TRANSACTION_CREATED',
          description: `Recorded ${newTx.type} of ${newTx.amount} for "${newTx.description}".`,
          timestamp: now,
          ipAddress: req.ip || '127.0.0.1',
          userAgent: String(req.headers['user-agent'] || 'Web Client').slice(0, 120),
          blockchainTxId: blockchainHash,
        },
        ledgerRecord: onChainRecord,
      });

      if (targetAccount && atomicResult.updatedBalance !== undefined) {
        targetAccount.currentBalance = atomicResult.updatedBalance;
        targetAccount.availableBalance =
          atomicResult.updatedAvailableBalance ?? atomicResult.updatedBalance;
        targetAccount.updatedAt = now;
        db.accounts.set(targetAccount.id, targetAccount);
      }

      db.transactions.set(txId, newTx);

      if (receiptId) {
        const rcpt = await adapter.getReceiptForUser(String(receiptId), userId);
        if (rcpt) {
          rcpt.linkedTransactionId = txId;
          rcpt.processingStatus = 'LINKED';
          rcpt.updatedAt = now;
          await adapter.saveReceipt(rcpt).catch(() => {});
          db.receipts.set(rcpt.id, rcpt);
        }
      }

      if (billId) {
        const bill = db.bills.get(billId);
        if (bill && bill.userId === userId) {
          bill.status = 'PAID';
          bill.linkedTransactionId = txId;
          bill.updatedAt = now;
          await adapter.saveBill(bill).catch(() => {});
        }
      }

      if (manualCategory && manualCategory !== prediction.predictedCategory) {
        await adapter
          .saveCategoryFeedback({
            id: 'fb-' + crypto.randomBytes(6).toString('hex'),
            userId,
            description: description.trim(),
            originalPrediction: prediction.predictedCategory,
            userCategory: manualCategory,
            timestamp: now,
          })
          .catch(() => {});
      }

      return sendSuccess(
        res,
        201,
        { transaction: newTx, blockchainRecord: onChainRecord },
        'Transaction created and anchored on cryptographic ledger.'
      );
    } catch {
      return sendError(res, 500, 'TRANSACTION_CREATE_ERROR', 'Failed to save transaction.');
    }
  }
);

/**
 * Non-destructive safe reversal / correction workflow.
 * Marks the original entry reversed and posts a compensating entry atomically.
 */
transactionsRouter.post(
  '/:id/reverse',
  idempotencyMiddleware,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.userId!;
      const txId = req.params.id;
      const reason =
        typeof req.body?.reason === 'string' && req.body.reason.trim()
          ? req.body.reason.trim().slice(0, 200)
          : 'User-initiated ledger reversal';

      const adapter = getDatabaseAdapter();
      const origTx = await adapter.getTransactionForUser(txId, userId);
      if (!origTx) {
        return sendError(
          res,
          404,
          'TRANSACTION_NOT_FOUND',
          'Transaction not found or inaccessible.'
        );
      }

      if (origTx.isReversed) {
        return sendError(
          res,
          409,
          'ALREADY_REVERSED',
          'This transaction has already been reversed.'
        );
      }

      const now = new Date().toISOString();
      const todayIso = now.slice(0, 10);
      const originalTransactionIds: string[] = [];
      const reversalTransactions: Transaction[] = [];
      const ledgerRecords: BlockchainRecord[] = [];

      if (origTx.type === 'TRANSFER' && origTx.transferGroupId) {
        const groupRows = await adapter.query(
          `SELECT * FROM transactions WHERE transfer_group_id = $1 AND user_id = $2;`,
          [origTx.transferGroupId, userId]
        );
        const revGroupId = 'trf-rev-' + crypto.randomBytes(5).toString('hex');
        for (const r of groupRows) {
          originalTransactionIds.push(String(r.id));
          const revId = 'tx-rev-' + crypto.randomBytes(6).toString('hex');
          const origDir = String(r.transfer_direction || 'OUT').toUpperCase();
          const revDir: 'OUT' | 'IN' = origDir === 'OUT' ? 'IN' : 'OUT';
          const amt = roundMoney(Number(r.amount));
          const desc = `Reversal: ${String(r.clean_description || r.description)}`;
          const hash = blockchainAdapter.computeCanonicalTransactionHash({
            id: revId,
            userId,
            date: todayIso,
            amount: amt,
            type: 'TRANSFER',
            category: 'Other',
            merchant: String(r.merchant || 'Transfer Reversal'),
          });
          const { record: rec } = await blockchainAdapter.appendRecordAtomic({
            eventType: 'TRANSACTION_REVERSED',
            recordId: revId,
            sha256Hash: hash,
            userId,
            correctionReason: `Reversal of ${String(r.id)}: ${reason}`,
          });
          ledgerRecords.push(rec);

          reversalTransactions.push({
            id: revId,
            userId,
            accountId: r.account_id ? String(r.account_id) : undefined,
            source: 'MANUAL',
            date: todayIso,
            description: `${desc} (${revDir})`,
            cleanDescription: desc,
            amount: amt,
            type: 'TRANSFER',
            category: 'Other',
            paymentMethod: 'Bank Transfer',
            merchant: String(r.merchant || 'Transfer Reversal'),
            notes: reason,
            aiConfidence: 100,
            aiPredictedCategory: 'Other',
            transferGroupId: revGroupId,
            transferDirection: revDir,
            counterpartyAccountId: r.counterparty_account_id
              ? String(r.counterparty_account_id)
              : undefined,
            reversedTransactionId: String(r.id),
            blockchainHash: hash,
            blockNumber: rec.blockNumber,
            blockchainVerified: true,
            createdAt: now,
            updatedAt: now,
          });
        }
      } else {
        originalTransactionIds.push(origTx.id);
        const revId = 'tx-rev-' + crypto.randomBytes(6).toString('hex');
        const amt = roundMoney(origTx.amount);

        let revType: TransactionType = 'ADJUSTMENT';
        let revAdjDirection: 'CREDIT' | 'DEBIT' | undefined;
        if (origTx.type === 'EXPENSE') {
          revType = 'REFUND';
        } else if (origTx.type === 'INCOME' || origTx.type === 'REFUND') {
          revType = 'ADJUSTMENT';
          revAdjDirection = 'DEBIT';
        } else {
          revType = 'ADJUSTMENT';
          revAdjDirection = origTx.adjustmentDirection === 'CREDIT' ? 'DEBIT' : 'CREDIT';
        }

        const desc = `Reversal: ${origTx.description}`;
        const hash = blockchainAdapter.computeCanonicalTransactionHash({
          id: revId,
          userId,
          date: todayIso,
          amount: amt,
          type: revType,
          category: origTx.category,
          merchant: origTx.merchant,
        });
        const { record: rec } = await blockchainAdapter.appendRecordAtomic({
          eventType: 'TRANSACTION_REVERSED',
          recordId: revId,
          sha256Hash: hash,
          userId,
          correctionReason: `Reversal of ${origTx.id}: ${reason}`,
        });
        ledgerRecords.push(rec);

        reversalTransactions.push({
          id: revId,
          userId,
          accountId: origTx.accountId,
          accountName: origTx.accountName,
          source: 'MANUAL',
          date: todayIso,
          description: desc,
          cleanDescription: desc,
          amount: amt,
          type: revType,
          adjustmentDirection: revAdjDirection,
          category: origTx.category,
          paymentMethod: origTx.paymentMethod,
          merchant: origTx.merchant,
          notes: reason,
          aiConfidence: 100,
          aiPredictedCategory: origTx.category,
          reversedTransactionId: origTx.id,
          blockchainHash: hash,
          blockNumber: rec.blockNumber,
          blockchainVerified: true,
          createdAt: now,
          updatedAt: now,
        });
      }

      const result = await adapter.reverseTransactionAtomic({
        userId,
        originalTransactionIds,
        reversalTransactions,
        auditEvent: {
          id: 'aud-' + crypto.randomBytes(6).toString('hex'),
          userId,
          eventType: 'TRANSACTION_REVERSED',
          description: `Reversed ${origTx.type} "${origTx.description}" (${origTx.amount}): ${reason}`,
          timestamp: now,
          ipAddress: req.ip || '127.0.0.1',
          userAgent: String(req.headers['user-agent'] || 'Web Client').slice(0, 120),
          blockchainTxId: ledgerRecords[0]?.sha256Hash,
        },
        ledgerRecords,
      });

      for (const origId of originalTransactionIds) {
        const memOrig = db.transactions.get(origId);
        if (memOrig) {
          memOrig.isReversed = true;
          memOrig.updatedAt = now;
        }
      }
      for (const revTx of result.reversalTransactions) {
        db.transactions.set(revTx.id, revTx);
      }
      for (const accUpd of result.updatedAccounts) {
        const memAcc = db.accounts.get(accUpd.accountId);
        if (memAcc) {
          memAcc.currentBalance = accUpd.currentBalance;
          memAcc.availableBalance = accUpd.availableBalance;
          memAcc.updatedAt = now;
        }
      }

      return sendSuccess(
        res,
        201,
        {
          reversedTransactionIds: originalTransactionIds,
          reversalTransactions: result.reversalTransactions,
          updatedAccounts: result.updatedAccounts,
        },
        'Transaction reversed with compensating audit entry.'
      );
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message || '';
      if (msg === 'ALREADY_REVERSED') {
        return sendError(
          res,
          409,
          'ALREADY_REVERSED',
          'This transaction has already been reversed.'
        );
      }
      if (msg === 'ACCOUNT_ARCHIVED') {
        return sendError(
          res,
          409,
          'ACCOUNT_ARCHIVED',
          'Cannot reverse a transaction on an archived account. Reactivate the account first.'
        );
      }
      if (msg === 'TRANSACTION_NOT_FOUND') {
        return sendError(res, 404, 'TRANSACTION_NOT_FOUND', 'Transaction not found.');
      }
      return sendError(res, 500, 'TRANSACTION_REVERSE_ERROR', 'Failed to reverse transaction.');
    }
  }
);

async function handleUpdateTransaction(req: AuthenticatedRequest, res: Response) {
  try {
    const userId = req.userId!;
    const txId = req.params.id;
    const adapter = getDatabaseAdapter();

    let tx = await adapter.getTransactionForUser(txId, userId);
    if (!tx && userId === 'usr-demo-fintech-01') {
      const memTx = db.transactions.get(txId);
      if (memTx && memTx.userId === userId) tx = memTx;
    }

    if (!tx) {
      return sendError(res, 404, 'TRANSACTION_NOT_FOUND', 'Transaction not found or inaccessible.');
    }

    const {
      description,
      amount,
      type,
      adjustmentDirection,
      category,
      paymentMethod,
      merchant,
      date,
      notes,
      isRecurring,
      accountId,
      receiptId,
    } = req.body || {};

    // Prevent corrupting a single leg of a double-entry transfer
    if (
      tx.type === 'TRANSFER' &&
      (amount !== undefined || type !== undefined || accountId !== undefined)
    ) {
      return sendError(
        res,
        400,
        'TRANSFER_EDIT_RESTRICTED',
        'Transfer amounts and accounts cannot be edited on a single leg. Reverse or delete the transfer to preserve double-entry integrity.'
      );
    }

    const oldAccountId = tx.accountId;

    if (description !== undefined) {
      if (typeof description !== 'string' || description.trim() === '') {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Description cannot be empty.');
      }
      tx.description = description.trim();
      const { cleaned, extractedMerchant } = cleanTransactionDescription(description);
      tx.cleanDescription = cleaned;
      if (!merchant) tx.merchant = extractedMerchant;
    }

    if (amount !== undefined) {
      const parsedAmount = parsePositiveAmount(amount, 'Transaction amount');
      if (parsedAmount.error) return sendError(res, 400, 'VALIDATION_ERROR', parsedAmount.error);
      tx.amount = roundMoney(parsedAmount.value);
    }

    if (type !== undefined) {
      const upperType = String(type).toUpperCase() as TransactionType;
      if (!SINGLE_LEG_TYPES.has(upperType)) {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Type must be INCOME, EXPENSE, REFUND, or ADJUSTMENT.'
        );
      }
      tx.type = upperType;
    }

    if (adjustmentDirection !== undefined) {
      const dir = String(adjustmentDirection).toUpperCase();
      if (dir !== 'CREDIT' && dir !== 'DEBIT') {
        return sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'adjustmentDirection must be CREDIT or DEBIT.'
        );
      }
      tx.adjustmentDirection = dir;
    }

    if (paymentMethod !== undefined)
      tx.paymentMethod = String(paymentMethod) as Transaction['paymentMethod'];
    if (merchant !== undefined) tx.merchant = String(merchant).trim();

    if (date !== undefined) {
      if (!isValidIsoDate(date)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid date format. Must be YYYY-MM-DD.');
      }
      tx.date = date;
    }

    if (notes !== undefined) tx.notes = notes;
    if (isRecurring !== undefined) tx.isRecurring = Boolean(isRecurring);

    if (receiptId !== undefined) {
      if (receiptId === null || receiptId === '') {
        tx.receiptId = undefined;
      } else {
        const rcpt = await adapter.getReceiptForUser(String(receiptId), userId);
        if (!rcpt) {
          return sendError(
            res,
            404,
            'RECEIPT_NOT_FOUND',
            'Attached receipt not found or inaccessible.'
          );
        }
        tx.receiptId = rcpt.id;
      }
    }

    let targetAccount: FinancialAccount | null = null;
    if (accountId !== undefined) {
      if (accountId) {
        targetAccount = await adapter.getAccountForUser(String(accountId), userId);
        if (!targetAccount) {
          return sendError(
            res,
            404,
            'ACCOUNT_NOT_FOUND',
            'Target account not found or inaccessible.'
          );
        }
        if (targetAccount.status === 'CLOSED') {
          return sendError(
            res,
            409,
            'ACCOUNT_ARCHIVED',
            'Cannot reassign a transaction to an archived account.'
          );
        }
        tx.accountId = targetAccount.id;
        tx.accountName = targetAccount.name;
      } else {
        tx.accountId = undefined;
        tx.accountName = undefined;
      }
    } else if (tx.accountId) {
      targetAccount = await adapter.getAccountForUser(tx.accountId, userId);
    }

    if (category && category !== tx.category) {
      await adapter
        .saveCategoryFeedback({
          id: 'fb-' + crypto.randomBytes(6).toString('hex'),
          userId,
          description: tx.description,
          originalPrediction: tx.category,
          userCategory: category,
          timestamp: new Date().toISOString(),
        })
        .catch(() => {});
      tx.category = category;
      tx.userCorrected = true;
    }

    tx.updatedAt = new Date().toISOString();

    const canonicalData = {
      id: tx.id,
      userId: tx.userId,
      date: tx.date,
      amount: tx.amount,
      type: tx.type,
      category: tx.category,
      merchant: tx.merchant,
    };
    const newHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
    const { record: onChainRecord } = await blockchainAdapter.appendRecordAtomic({
      eventType: 'TRANSACTION_CORRECTED',
      recordId: tx.id,
      sha256Hash: newHash,
      userId: tx.userId,
      correctionReason: 'Append-only transaction modification anchor',
    });

    tx.blockchainHash = newHash;
    tx.blockNumber = onChainRecord.blockNumber;
    tx.blockchainVerified = true;

    const updateRes = await adapter.updateTransactionAtomic({
      transaction: tx,
      account: targetAccount || undefined,
      ledgerRecord: onChainRecord,
    });

    if (
      oldAccountId &&
      oldAccountId !== tx.accountId &&
      updateRes.updatedOldBalance !== undefined
    ) {
      const oldMem = db.accounts.get(oldAccountId);
      if (oldMem) {
        oldMem.currentBalance = updateRes.updatedOldBalance;
        oldMem.availableBalance = updateRes.updatedOldBalance;
        db.accounts.set(oldAccountId, oldMem);
      }
    }
    if (targetAccount && updateRes.updatedBalance !== undefined) {
      targetAccount.currentBalance = updateRes.updatedBalance;
      targetAccount.availableBalance =
        updateRes.updatedAvailableBalance ?? updateRes.updatedBalance;
      db.accounts.set(targetAccount.id, targetAccount);
    }

    db.transactions.set(tx.id, tx);

    return sendSuccess(
      res,
      200,
      { transaction: tx },
      'Transaction updated and re-anchored on cryptographic ledger.'
    );
  } catch {
    return sendError(res, 500, 'TRANSACTION_UPDATE_ERROR', 'Failed to update transaction.');
  }
}

transactionsRouter.patch('/:id', handleUpdateTransaction);
transactionsRouter.put('/:id', handleUpdateTransaction);

transactionsRouter.delete('/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const txId = req.params.id;
    const adapter = getDatabaseAdapter();

    let tx = await adapter.getTransactionForUser(txId, userId);
    if (!tx && userId === 'usr-demo-fintech-01') {
      const memTx = db.transactions.get(txId);
      if (memTx && memTx.userId === userId) tx = memTx;
    }

    if (!tx) {
      return sendError(res, 404, 'TRANSACTION_NOT_FOUND', 'Transaction not found or inaccessible.');
    }

    if (tx.receiptId) {
      const rcpt = db.receipts.get(tx.receiptId);
      if (rcpt) {
        rcpt.linkedTransactionId = undefined;
        rcpt.processingStatus = 'UNLINKED';
      }
    }

    const delResult = await adapter.deleteTransactionAtomic({
      transactionId: txId,
      userId,
      auditEvent: {
        id: 'aud-' + crypto.randomBytes(6).toString('hex'),
        userId,
        eventType: 'TRANSACTION_DELETED',
        description: `Removed ${tx.type} transaction of ${tx.amount} for "${tx.description}".`,
        timestamp: new Date().toISOString(),
        ipAddress: req.ip || '127.0.0.1',
        userAgent: String(req.headers['user-agent'] || 'Web Client').slice(0, 120),
      },
    });

    if (delResult.updatedAccounts && delResult.updatedAccounts.length > 0) {
      for (const accUpd of delResult.updatedAccounts) {
        const memAcc = db.accounts.get(accUpd.accountId);
        if (memAcc) {
          memAcc.currentBalance = accUpd.currentBalance;
          memAcc.availableBalance = accUpd.availableBalance;
          memAcc.updatedAt = new Date().toISOString();
          db.accounts.set(memAcc.id, memAcc);
        }
      }
    } else if (tx.accountId && delResult.revertedBalance !== undefined) {
      const memAcc = db.accounts.get(tx.accountId);
      if (memAcc) {
        memAcc.currentBalance = delResult.revertedBalance;
        memAcc.availableBalance = delResult.revertedAvailableBalance ?? delResult.revertedBalance;
        memAcc.updatedAt = new Date().toISOString();
        db.accounts.set(memAcc.id, memAcc);
      }
    }

    const deletedIds = delResult.deletedTransactionIds || [txId];
    for (const delId of deletedIds) {
      db.transactions.delete(delId);
    }

    return sendSuccess(
      res,
      200,
      { id: txId, deletedTransactionIds: deletedIds },
      deletedIds.length > 1
        ? 'Paired transfer deleted and both accounts restored.'
        : 'Transaction deleted.'
    );
  } catch {
    return sendError(res, 500, 'TRANSACTION_DELETE_ERROR', 'Failed to delete transaction.');
  }
});

transactionsRouter.post('/import', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const ip = req.ip || '127.0.0.1';
    const rateCheck = uploadRateLimiter.check(`import:${ip}`);
    if (!rateCheck.allowed) {
      return sendError(
        res,
        429,
        'RATE_LIMIT_EXCEEDED',
        `Too many import requests. Please try again in ${rateCheck.retryAfterSeconds} seconds.`
      );
    }

    const userId = req.userId!;
    const { items = [] } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'No transaction records provided in import payload.'
      );
    }

    const adapter = getDatabaseAdapter();
    const imported: Transaction[] = [];

    for (const raw of items) {
      const desc = raw.description || raw.desc || 'Imported Transaction';
      const amount = roundMoney(Math.abs(Number(raw.amount) || 100));
      const rawType = String(raw.type || 'EXPENSE').toUpperCase() as TransactionType;
      const type: TransactionType = SINGLE_LEG_TYPES.has(rawType) ? rawType : 'EXPENSE';
      const date = raw.date || new Date().toISOString().split('T')[0];

      const { cleaned, extractedMerchant } = cleanTransactionDescription(desc);
      const prediction = predictTransactionCategory(
        cleaned,
        amount,
        type === 'INCOME' ? 'INCOME' : 'EXPENSE'
      );
      const category = raw.category || prediction.predictedCategory;
      const merchant = raw.merchant || extractedMerchant;

      const txId = 'tx-imp-' + crypto.randomBytes(6).toString('hex');
      const canonicalData = {
        id: txId,
        userId,
        date,
        amount,
        type,
        category,
        merchant,
      };

      const hash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
      const { record: onChainRecord } = await blockchainAdapter.appendRecordAtomic({
        eventType: 'TRANSACTION_RECORDED',
        recordId: txId,
        sha256Hash: hash,
        userId,
      });

      const nowIso = new Date().toISOString();
      const newTx: Transaction = {
        id: txId,
        userId,
        accountId: raw.accountId || undefined,
        source: 'CSV_IMPORT',
        date,
        description: desc,
        cleanDescription: cleaned,
        amount,
        type,
        category,
        paymentMethod: (raw.paymentMethod as Transaction['paymentMethod']) || 'Credit Card',
        merchant,
        notes: raw.notes || 'Imported statement record',
        aiConfidence: prediction.confidence,
        aiPredictedCategory: prediction.predictedCategory,
        blockchainHash: hash,
        blockNumber: onChainRecord.blockNumber,
        blockchainVerified: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      await adapter
        .createTransactionAtomic({
          transaction: newTx,
          ledgerRecord: onChainRecord,
        })
        .catch(() => {});

      db.transactions.set(txId, newTx);
      imported.push(newTx);
    }

    db.recordAuditEvent({
      userId,
      eventType: 'TRANSACTIONS_IMPORTED',
      description: `Batch imported ${imported.length} financial transactions.`,
    });

    return sendSuccess(
      res,
      201,
      { count: imported.length, transactions: imported },
      `Successfully imported ${imported.length} transactions.`
    );
  } catch {
    return sendError(res, 500, 'IMPORT_ERROR', 'Failed to import transactions.');
  }
});
