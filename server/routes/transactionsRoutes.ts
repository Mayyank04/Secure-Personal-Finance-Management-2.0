import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { blockchainAdapter } from '../blockchain.js';
import { cleanTransactionDescription, predictTransactionCategory, recordCategoryFeedback } from '../ai_ml.js';
import { uploadRateLimiter } from '../security.js';
import { sendSuccess, sendError, parsePositiveAmount, isValidIsoDate, parsePaginationParams } from '../apiResponse.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { roundMoney } from '../core/money.js';
import { Transaction, TransactionCategory, FinancialAccount } from '../types.js';

export const transactionsRouter = Router();

transactionsRouter.post('/categorize-preview', (req: Request, res: Response) => {
  const { description = '', amount = 0, type = 'EXPENSE' } = req.body;
  const { cleaned, extractedMerchant } = cleanTransactionDescription(description);
  const prediction = predictTransactionCategory(cleaned, Number(amount), type);

  return res.json({
    cleanDescription: cleaned,
    extractedMerchant,
    predictedCategory: prediction.predictedCategory,
    subcategory: prediction.subcategory,
    confidence: prediction.confidence,
    isUncertain: prediction.isUncertain,
    reasons: prediction.reasons,
    explanation: prediction.explanation,
  });
});

transactionsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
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
  } catch (err: any) {
    return sendError(res, 500, 'TRANSACTIONS_FETCH_ERROR', 'Failed to retrieve transactions.');
  }
});

transactionsRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const txId = req.params.id;
    const adapter = getDatabaseAdapter();

    let tx = await adapter.getTransactionForUser(txId, userId);
    if (!tx) {
      const memTx = db.transactions.get(txId);
      if (memTx && memTx.userId === userId) {
        tx = memTx;
      }
    }

    if (!tx) {
      return sendError(res, 404, 'TRANSACTION_NOT_FOUND', 'Transaction not found or inaccessible.');
    }

    if (tx.accountId && !tx.accountName) {
      const acc = db.accounts.get(tx.accountId);
      if (acc) tx.accountName = acc.name;
    }

    return sendSuccess(res, 200, { transaction: tx });
  } catch (err: any) {
    return sendError(res, 500, 'TRANSACTION_FETCH_ERROR', 'Failed to retrieve transaction.');
  }
});

transactionsRouter.post('/', idempotencyMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const {
      description,
      amount,
      type = 'EXPENSE',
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
    } = req.body;

    if (!description || typeof description !== 'string' || description.trim() === '') {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Transaction description is required.');
    }

    const parsedAmount = parsePositiveAmount(amount, 'Transaction amount');
    if (parsedAmount.error) {
      return sendError(res, 400, 'VALIDATION_ERROR', parsedAmount.error);
    }

    if (date && !isValidIsoDate(date)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid date format. Must be YYYY-MM-DD.');
    }

    const validTypes = ['INCOME', 'EXPENSE'];
    const finalType = validTypes.includes(String(type).toUpperCase()) ? String(type).toUpperCase() : 'EXPENSE';

    const { cleaned, extractedMerchant } = cleanTransactionDescription(description);
    const prediction = predictTransactionCategory(cleaned, parsedAmount.value, finalType as 'INCOME' | 'EXPENSE');
    const finalCategory: TransactionCategory = manualCategory || prediction.predictedCategory;
    const finalMerchant = merchant ? String(merchant).trim() : extractedMerchant;

    const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
    const canonicalData = {
      id: txId,
      userId,
      date,
      amount: parsedAmount.value,
      type: finalType,
      category: finalCategory,
      merchant: finalMerchant,
    };

    const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
    const onChainRecord = blockchainAdapter.recordTransactionHash(txId, blockchainHash);

    const adapter = getDatabaseAdapter();
    let targetAccount: FinancialAccount | null = null;
    if (accountId) {
      targetAccount = await adapter.getAccountForUser(accountId, userId);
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

    const now = new Date().toISOString();
    const newTx: Transaction = {
      id: txId,
      userId,
      accountId: targetAccount?.id,
      accountName: targetAccount?.name,
      receiptId: receiptId || undefined,
      billId: billId || undefined,
      source,
      date,
      description: description.trim(),
      cleanDescription: cleaned,
      amount: parsedAmount.value,
      type: finalType as 'INCOME' | 'EXPENSE',
      category: finalCategory,
      paymentMethod,
      merchant: finalMerchant,
      notes,
      isRecurring: Boolean(isRecurring),
      recurringFrequency: isRecurring ? (recurringFrequency || 'MONTHLY') : undefined,
      aiConfidence: manualCategory ? 100 : prediction.confidence,
      aiPredictedCategory: prediction.predictedCategory,
      userCorrected: Boolean(manualCategory && manualCategory !== prediction.predictedCategory),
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
        description: `Recorded ${newTx.type} of ₹${newTx.amount} for "${newTx.description}".`,
        timestamp: now,
        ipAddress: req.ip || '127.0.0.1',
        userAgent: (req.headers['user-agent'] as string) || 'Modern Web Client',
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
      const rcpt = db.receipts.get(receiptId);
      if (rcpt && rcpt.userId === userId) {
        rcpt.linkedTransactionId = txId;
        rcpt.processingStatus = 'LINKED';
        rcpt.updatedAt = now;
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
      recordCategoryFeedback(description, manualCategory);
    }

    return sendSuccess(
      res,
      201,
      { transaction: newTx, blockchainRecord: onChainRecord },
      'Transaction created and anchored on cryptographic ledger.'
    );
  } catch (err: any) {
    return sendError(res, 500, 'TRANSACTION_CREATE_ERROR', 'Failed to save transaction.');
  }
});

async function handleUpdateTransaction(req: Request, res: Response) {
  try {
    const userId = (req as any).userId;
    const txId = req.params.id;
    const adapter = getDatabaseAdapter();

    let tx = await adapter.getTransactionForUser(txId, userId);
    if (!tx) {
      const memTx = db.transactions.get(txId);
      if (memTx && memTx.userId === userId) {
        tx = memTx;
      }
    }

    if (!tx) {
      return sendError(res, 404, 'TRANSACTION_NOT_FOUND', 'Transaction not found or inaccessible.');
    }

    const { description, amount, type, category, paymentMethod, merchant, date, notes, isRecurring, accountId } = req.body;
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
      const validTypes = ['INCOME', 'EXPENSE'];
      if (!validTypes.includes(String(type).toUpperCase())) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Type must be INCOME or EXPENSE.');
      }
      tx.type = String(type).toUpperCase() as 'INCOME' | 'EXPENSE';
    }

    if (paymentMethod !== undefined) tx.paymentMethod = String(paymentMethod) as any;
    if (merchant !== undefined) tx.merchant = String(merchant).trim();

    if (date !== undefined) {
      if (!isValidIsoDate(date)) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Invalid date format. Must be YYYY-MM-DD.');
      }
      tx.date = date;
    }

    if (notes !== undefined) tx.notes = notes;
    if (isRecurring !== undefined) tx.isRecurring = Boolean(isRecurring);

    let targetAccount: FinancialAccount | null = null;
    if (accountId !== undefined) {
      if (accountId) {
        targetAccount = await adapter.getAccountForUser(accountId, userId);
        if (!targetAccount) {
          return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Target account not found or inaccessible.');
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
      recordCategoryFeedback(tx.description, category);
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
    const onChainRecord = blockchainAdapter.recordTransactionHash(tx.id, newHash);

    tx.blockchainHash = newHash;
    tx.blockNumber = onChainRecord.blockNumber;
    tx.blockchainVerified = true;

    const updateRes = await adapter.updateTransactionAtomic({
      transaction: tx,
      account: targetAccount || undefined,
      ledgerRecord: onChainRecord,
    });

    if (oldAccountId && oldAccountId !== tx.accountId && updateRes.updatedOldBalance !== undefined) {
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

    return sendSuccess(res, 200, { transaction: tx }, 'Transaction updated and re-anchored on blockchain.');
  } catch (err: any) {
    return sendError(res, 500, 'TRANSACTION_UPDATE_ERROR', 'Failed to update transaction.');
  }
}

transactionsRouter.patch('/:id', handleUpdateTransaction);
transactionsRouter.put('/:id', handleUpdateTransaction);

transactionsRouter.delete('/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const txId = req.params.id;
    const adapter = getDatabaseAdapter();

    let tx = await adapter.getTransactionForUser(txId, userId);
    if (!tx) {
      const memTx = db.transactions.get(txId);
      if (memTx && memTx.userId === userId) {
        tx = memTx;
      }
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
        description: `Removed ${tx.type} transaction of ₹${tx.amount} for "${tx.description}".`,
        timestamp: new Date().toISOString(),
        ipAddress: req.ip || '127.0.0.1',
        userAgent: (req.headers['user-agent'] as string) || 'Modern Web Client',
      },
    });

    if (tx.accountId && delResult.revertedBalance !== undefined) {
      const memAcc = db.accounts.get(tx.accountId);
      if (memAcc) {
        memAcc.currentBalance = delResult.revertedBalance;
        memAcc.availableBalance =
          delResult.revertedAvailableBalance ?? delResult.revertedBalance;
        memAcc.updatedAt = new Date().toISOString();
        db.accounts.set(memAcc.id, memAcc);
      }
    }

    db.transactions.delete(txId);

    return sendSuccess(res, 200, { id: txId }, 'Transaction deleted.');
  } catch (err: any) {
    return sendError(res, 500, 'TRANSACTION_DELETE_ERROR', 'Failed to delete transaction.');
  }
});

transactionsRouter.post('/import', async (req: Request, res: Response) => {
  try {
    const ip = req.ip || '127.0.0.1';
    const rateCheck = uploadRateLimiter.check(`import:${ip}`);
    if (!rateCheck.allowed) {
      return sendError(res, 429, 'RATE_LIMIT_EXCEEDED', `Too many import requests. Please try again in ${rateCheck.retryAfterSeconds} seconds.`);
    }

    const userId = (req as any).userId;
    const { items = [] } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'No transaction records provided in import payload.');
    }

    const adapter = getDatabaseAdapter();
    const imported: Transaction[] = [];

    for (const raw of items) {
      const desc = raw.description || raw.desc || 'Imported Transaction';
      const amount = Math.abs(Number(raw.amount) || 100);
      const type = (raw.type || 'EXPENSE').toUpperCase() as 'INCOME' | 'EXPENSE';
      const date = raw.date || new Date().toISOString().split('T')[0];

      const { cleaned, extractedMerchant } = cleanTransactionDescription(desc);
      const prediction = predictTransactionCategory(cleaned, amount, type);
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
      const onChainRecord = blockchainAdapter.recordTransactionHash(txId, hash);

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
        paymentMethod: (raw.paymentMethod as any) || 'Credit Card',
        merchant,
        notes: raw.notes || 'Imported statement record',
        aiConfidence: prediction.confidence,
        aiPredictedCategory: prediction.predictedCategory,
        blockchainHash: hash,
        blockNumber: onChainRecord.blockNumber,
        blockchainVerified: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await adapter.execute(
        `INSERT INTO transactions (id, user_id, account_id, source, date, description, clean_description, amount, type, category, payment_method, merchant, notes, is_recurring, ai_confidence, ai_predicted_category, blockchain_hash, block_number, blockchain_verified, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21);`,
        [
          newTx.id, newTx.userId, newTx.accountId || null, newTx.source, newTx.date, newTx.description,
          newTx.cleanDescription, newTx.amount, newTx.type, newTx.category, newTx.paymentMethod,
          newTx.merchant, newTx.notes || null, 0, newTx.aiConfidence || 90,
          newTx.aiPredictedCategory || newTx.category, newTx.blockchainHash, newTx.blockNumber,
          1, newTx.createdAt, newTx.updatedAt,
        ]
      ).catch(() => {});

      db.transactions.set(txId, newTx);
      imported.push(newTx);
    }

    db.recordAuditEvent({
      userId,
      eventType: 'TRANSACTIONS_IMPORTED',
      description: `Imported ${imported.length} transaction records with cryptographic verification.`,
    });

    return sendSuccess(res, 201, { count: imported.length, transactions: imported }, `Imported ${imported.length} transactions successfully.`);
  } catch (err: any) {
    return sendError(res, 500, 'TRANSACTION_IMPORT_ERROR', 'Failed to import transactions.');
  }
});
