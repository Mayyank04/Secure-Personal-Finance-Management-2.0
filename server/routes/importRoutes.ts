import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { blockchainAdapter } from '../blockchain.js';
import { cleanTransactionDescription, predictTransactionCategory } from '../ai_ml.js';
import { roundMoney } from '../core/money.js';
import { sendError, sendSuccess, isValidIsoDate } from '../apiResponse.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import {
  ImportBatchErrorItem,
  ImportBatchRecord,
  Transaction,
  BlockchainRecord,
} from '../types.js';
import {
  MAX_STATEMENT_ROWS,
  StatementDateFormat,
  computeTransactionFingerprint,
  normalizeCategory,
  normalizePaymentMethod,
  parseStatementPreview,
  serializeCsv,
  validateAndDecodeStatementInput,
} from '../services/statementImportService.js';

export const importRouter = Router();

const VALID_DATE_FORMATS: StatementDateFormat[] = ['AUTO', 'YMD', 'MDY', 'DMY'];

importRouter.post('/csv-preview', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const { csvContent, fileBase64, fileName, accountId, customMapping, dateFormat } =
      req.body || {};

    if (dateFormat !== undefined && !VALID_DATE_FORMATS.includes(dateFormat)) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        `dateFormat must be one of: ${VALID_DATE_FORMATS.join(', ')}.`
      );
    }

    const decoded = validateAndDecodeStatementInput({ csvContent, fileBase64, fileName });
    if (!decoded.ok) {
      return sendError(res, decoded.statusCode, decoded.code, decoded.error);
    }

    let targetAccountCurrency: string | undefined;
    if (accountId) {
      const targetAccount = await adapter.getAccountForUser(String(accountId), userId);
      if (!targetAccount) {
        return sendError(
          res,
          404,
          'ACCOUNT_NOT_FOUND',
          'Selected target account was not found or is inaccessible.'
        );
      }
      targetAccountCurrency = targetAccount.currency;
    }

    const { transactions: existingTransactions } = await adapter.queryTransactionsPaginated(
      userId,
      { page: 1, limit: 2000 }
    );

    const parsed = parseStatementPreview({
      text: decoded.text,
      fileName: decoded.fileName,
      fileHash: decoded.fileHash,
      encoding: decoded.encoding,
      customMapping: customMapping && typeof customMapping === 'object' ? customMapping : null,
      dateFormat: (dateFormat as StatementDateFormat) || 'AUTO',
      existingTransactions,
      targetAccountCurrency,
    });

    if (!parsed.ok) {
      return res.status(parsed.statusCode).json({
        success: false,
        code: parsed.code,
        error: parsed.error,
        detectedHeaders: parsed.detectedHeaders,
      });
    }

    return sendSuccess(res, 200, { ...parsed.preview });
  } catch (err: any) {
    return sendError(
      res,
      500,
      'CSV_PREVIEW_ERROR',
      'Failed to parse statement preview. Please verify the file format.'
    );
  }
});

importRouter.post('/csv-confirm', idempotencyMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const {
      accountId,
      fileName = 'statement.csv',
      fileHash,
      detectedCurrency,
      totalRows,
      skippedCount = 0,
      skipDuplicates = false,
      rows,
    } = req.body || {};

    if (!Array.isArray(rows) || rows.length === 0) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'No transaction rows provided for import.');
    }

    if (rows.length > MAX_STATEMENT_ROWS) {
      return sendError(
        res,
        400,
        'TOO_MANY_ROWS',
        `A single import batch cannot exceed ${MAX_STATEMENT_ROWS} rows. Split the statement into smaller files.`
      );
    }

    let targetAccount = undefined;
    if (accountId) {
      targetAccount = (await adapter.getAccountForUser(String(accountId), userId)) || undefined;
      if (!targetAccount) {
        return sendError(
          res,
          403,
          'ACCOUNT_OWNERSHIP_REQUIRED',
          'Access denied: you cannot import transactions into an inaccessible financial account.'
        );
      }
      if (targetAccount.status === 'CLOSED') {
        return sendError(
          res,
          409,
          'ACCOUNT_ARCHIVED',
          'Cannot import transactions into an archived or closed account.'
        );
      }
    } else {
      const userAccounts = await adapter.getAccountsForUser(userId);
      targetAccount = userAccounts.find((a) => a.status !== 'CLOSED');
    }

    const existingFingerprints = new Set<string>();
    if (skipDuplicates) {
      const { transactions: existingTxs } = await adapter.queryTransactionsPaginated(userId, {
        page: 1,
        limit: 2000,
      });
      for (const tx of existingTxs) {
        if (tx.isReversed) continue;
        if (tx.type !== 'INCOME' && tx.type !== 'EXPENSE') continue;
        existingFingerprints.add(
          computeTransactionFingerprint({
            date: tx.date,
            amount: tx.amount,
            type: tx.type,
            description: tx.description,
          })
        );
      }
    }

    const batchId = 'imp-' + crypto.randomBytes(6).toString('hex');
    const nowIso = new Date().toISOString();
    const safeFileName = String(fileName || 'statement.csv')
      .trim()
      .replace(/[\\/]/g, '_')
      .slice(0, 180);
    const resolvedFileHash =
      typeof fileHash === 'string' && /^[a-f0-9]{64}$/i.test(fileHash)
        ? fileHash.toLowerCase()
        : crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');

    const importedTxs: Transaction[] = [];
    const ledgerRecords: BlockchainRecord[] = [];
    const failedRows: ImportBatchErrorItem[] = [];
    let resolvedSkipped = Math.max(0, Number(skippedCount) || 0);

    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx] || {};
      const rowIndex = Number.isInteger(row.rowIndex) ? Number(row.rowIndex) : idx + 2;

      const dateStr = String(row.parsedDate || row.date || '').trim();
      const rawDesc = String(row.rawDescription || row.description || '').trim();
      const rawAmt = Number(row.parsedAmount ?? row.amount);
      const rawType = String(row.type || 'EXPENSE').toUpperCase();

      const rowErrors: string[] = [];
      if (!isValidIsoDate(dateStr)) {
        rowErrors.push(`Invalid ISO date "${dateStr || 'empty'}"`);
      }
      if (!rawDesc) {
        rowErrors.push('Missing transaction description');
      }
      if (!Number.isFinite(rawAmt) || rawAmt <= 0) {
        rowErrors.push('Amount must be a positive number');
      }
      if (rawType !== 'INCOME' && rawType !== 'EXPENSE') {
        rowErrors.push(`Unsupported transaction type "${rawType}"`);
      }

      if (rowErrors.length > 0) {
        failedRows.push({
          rowIndex,
          reason: rowErrors.join('; '),
          rawDate: dateStr,
          rawDescription: rawDesc,
          rawAmount: String(row.rawAmount ?? row.parsedAmount ?? row.amount ?? ''),
        });
        continue;
      }

      const amount = roundMoney(rawAmt, 'Imported transaction amount');
      const txType = rawType as 'INCOME' | 'EXPENSE';

      if (skipDuplicates) {
        const fp = computeTransactionFingerprint({
          date: dateStr,
          amount,
          type: txType,
          description: rawDesc,
        });
        if (existingFingerprints.has(fp)) {
          resolvedSkipped++;
          continue;
        }
        existingFingerprints.add(fp);
      }

      const { cleaned, extractedMerchant } = cleanTransactionDescription(rawDesc);
      const aiCat = predictTransactionCategory(rawDesc, amount, txType);
      const category = normalizeCategory(
        row.predictedCategory || row.category,
        aiCat.predictedCategory
      );
      const paymentMethod = normalizePaymentMethod(row.paymentMethod, rawDesc);
      const merchant =
        (typeof row.merchant === 'string' && row.merchant.trim()) ||
        extractedMerchant ||
        rawDesc.slice(0, 48);

      const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
      const canonicalData = {
        id: txId,
        userId,
        date: dateStr,
        amount,
        type: txType,
        category,
        merchant,
      };

      const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
      const { record: onChainRecord } = await blockchainAdapter.appendRecordAtomic({
        eventType: 'TRANSACTION_RECORDED',
        recordId: txId,
        sha256Hash: blockchainHash,
        userId,
      });
      ledgerRecords.push(onChainRecord);

      importedTxs.push({
        id: txId,
        userId,
        accountId: targetAccount?.id,
        accountName: targetAccount?.name,
        importBatchId: batchId,
        date: dateStr,
        description: rawDesc.slice(0, 240),
        cleanDescription: (row.cleanDescription || cleaned || rawDesc).slice(0, 240),
        amount,
        type: txType,
        category,
        paymentMethod,
        merchant: merchant.slice(0, 120),
        notes: `Imported from ${safeFileName} (Batch ${batchId})`,
        source: 'CSV_IMPORT',
        aiConfidence: Number.isFinite(Number(row.aiConfidence))
          ? Math.min(100, Math.max(0, Number(row.aiConfidence)))
          : aiCat.confidence,
        aiPredictedCategory: aiCat.predictedCategory,
        userCorrected: false,
        blockchainHash,
        blockNumber: onChainRecord.blockNumber,
        blockchainVerified: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    if (importedTxs.length === 0) {
      return res.status(400).json({
        success: false,
        code: 'NO_VALID_ROWS',
        error:
          failedRows.length > 0
            ? `All ${failedRows.length} submitted row(s) failed validation.`
            : 'No new valid transactions remained to import after duplicate filtering.',
        failedRows,
        skippedCount: resolvedSkipped,
      });
    }

    const batchRecord: ImportBatchRecord = {
      id: batchId,
      userId,
      accountId: targetAccount?.id,
      fileName: safeFileName,
      fileHash: resolvedFileHash,
      detectedCurrency:
        typeof detectedCurrency === 'string' && detectedCurrency.trim()
          ? detectedCurrency.trim().toUpperCase().slice(0, 12)
          : targetAccount?.currency,
      totalRows: Math.max(Number(totalRows) || rows.length, importedTxs.length + failedRows.length),
      importedCount: importedTxs.length,
      skippedCount: resolvedSkipped,
      failedCount: failedRows.length,
      netBalanceDelta: 0,
      status: 'COMPLETED',
      errors: failedRows,
      importedTransactionIds: importedTxs.map((t) => t.id),
      createdAt: nowIso,
    };

    const commitRes = await adapter.commitImportBatchAtomic({
      batch: batchRecord,
      transactions: importedTxs,
      account: targetAccount,
      auditEvent: {
        id: 'aud-' + crypto.randomBytes(6).toString('hex'),
        userId,
        eventType: 'CSV_STATEMENT_IMPORTED',
        description: `Imported ${importedTxs.length} transaction(s) from "${safeFileName}" (batch ${batchId}, skipped ${resolvedSkipped}, failed ${failedRows.length}).`,
        timestamp: nowIso,
        ipAddress: req.ip || '127.0.0.1',
        userAgent: (req.headers['user-agent'] as string) || 'Modern Web Client',
        blockchainTxId: ledgerRecords[0]?.sha256Hash,
      },
      ledgerRecords,
    });

    for (const tx of importedTxs) {
      db.transactions.set(tx.id, tx);
    }
    if (targetAccount && commitRes.updatedBalance !== undefined) {
      targetAccount.currentBalance = commitRes.updatedBalance;
      targetAccount.availableBalance =
        commitRes.updatedAvailableBalance ?? commitRes.updatedBalance;
      db.accounts.set(targetAccount.id, targetAccount);
    }

    return sendSuccess(
      res,
      201,
      {
        batch: commitRes.batch,
        importedCount: importedTxs.length,
        skippedCount: resolvedSkipped,
        failedCount: failedRows.length,
        failedRows,
        transactions: importedTxs,
        updatedAccountBalance: commitRes.updatedBalance,
      },
      `Imported ${importedTxs.length} transaction(s) from ${safeFileName}.`
    );
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg === 'ACCOUNT_ARCHIVED') {
      return sendError(
        res,
        409,
        'ACCOUNT_ARCHIVED',
        'Cannot import transactions into an archived or closed account.'
      );
    }
    if (msg === 'TARGET_ACCOUNT_NOT_FOUND_OR_UNAUTHORIZED') {
      return sendError(
        res,
        403,
        'ACCOUNT_OWNERSHIP_REQUIRED',
        'Target account not found or unauthorized.'
      );
    }
    return sendError(res, 500, 'CSV_IMPORT_ERROR', 'Failed to commit statement import batch.');
  }
});

importRouter.get('/batches', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const batches = await adapter.getImportBatchesForUser(userId);
    return sendSuccess(res, 200, { batches });
  } catch {
    return sendError(res, 500, 'IMPORT_BATCHES_FETCH_ERROR', 'Failed to fetch import history.');
  }
});

importRouter.get('/batches/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const batch = await adapter.getImportBatchForUser(req.params.id, userId);
    if (!batch) {
      return sendError(res, 404, 'IMPORT_BATCH_NOT_FOUND', 'Import batch not found.');
    }
    const transactions = await adapter.getTransactionsByImportBatch(batch.id, userId);
    return sendSuccess(res, 200, { batch, transactions });
  } catch {
    return sendError(res, 500, 'IMPORT_BATCH_FETCH_ERROR', 'Failed to retrieve import batch.');
  }
});

importRouter.post(
  '/batches/:id/rollback',
  idempotencyMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).userId;
      const batchId = req.params.id;
      const adapter = getDatabaseAdapter();
      const nowIso = new Date().toISOString();

      const result = await adapter.rollbackImportBatchAtomic({
        batchId,
        userId,
        auditEvent: {
          id: 'aud-' + crypto.randomBytes(6).toString('hex'),
          userId,
          eventType: 'CSV_IMPORT_ROLLED_BACK',
          description: `Rolled back statement import batch ${batchId}.`,
          timestamp: nowIso,
          ipAddress: req.ip || '127.0.0.1',
          userAgent: (req.headers['user-agent'] as string) || 'Modern Web Client',
        },
      });

      for (const txId of result.deletedTransactionIds) {
        db.transactions.delete(txId);
      }
      if (result.accountId && result.updatedBalance !== undefined) {
        const memAcc = db.accounts.get(result.accountId);
        if (memAcc) {
          memAcc.currentBalance = result.updatedBalance;
          memAcc.availableBalance = result.updatedAvailableBalance ?? result.updatedBalance;
          db.accounts.set(result.accountId, memAcc);
        }
      }

      return sendSuccess(
        res,
        200,
        {
          batch: result.batch,
          deletedCount: result.deletedCount,
          accountId: result.accountId,
          updatedAccountBalance: result.updatedBalance,
        },
        `Rolled back batch ${batchId} and removed ${result.deletedCount} imported transaction(s).`
      );
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg === 'IMPORT_BATCH_NOT_FOUND') {
        return sendError(res, 404, 'IMPORT_BATCH_NOT_FOUND', 'Import batch not found.');
      }
      if (msg === 'BATCH_ALREADY_ROLLED_BACK') {
        return sendError(
          res,
          409,
          'BATCH_ALREADY_ROLLED_BACK',
          'This import batch has already been rolled back.'
        );
      }
      return sendError(res, 500, 'IMPORT_ROLLBACK_ERROR', 'Failed to roll back import batch.');
    }
  }
);

importRouter.get('/batches/:id/export-csv', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const batchId = req.params.id;
    const adapter = getDatabaseAdapter();

    const batch = await adapter.getImportBatchForUser(batchId, userId);
    if (!batch) {
      return sendError(res, 404, 'IMPORT_BATCH_NOT_FOUND', 'Import batch not found.');
    }

    const mode = req.query.mode === 'errors' ? 'errors' : 'transactions';
    let csvBody = '';
    if (mode === 'errors') {
      csvBody = serializeCsv(
        ['RowNumber', 'Reason', 'RawDate', 'RawDescription', 'RawAmount'],
        (batch.errors || []).map((e) => [
          e.rowIndex,
          e.reason,
          e.rawDate || '',
          e.rawDescription || '',
          e.rawAmount || '',
        ])
      );
    } else {
      const txs = await adapter.getTransactionsByImportBatch(batch.id, userId);
      csvBody = serializeCsv(
        [
          'ID',
          'Date',
          'Description',
          'Amount',
          'Type',
          'Category',
          'Merchant',
          'PaymentMethod',
          'LedgerHash',
        ],
        txs.map((t) => [
          t.id,
          t.date,
          t.description,
          t.amount,
          t.type,
          t.category,
          t.merchant,
          t.paymentMethod,
          t.blockchainHash,
        ])
      );
    }

    const safeSlug = batch.id.replace(/[^a-zA-Z0-9_-]/g, '');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="cipherledger-${safeSlug}-${mode}.csv"`
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(csvBody);
  } catch {
    return sendError(res, 500, 'IMPORT_EXPORT_ERROR', 'Failed to export statement batch CSV.');
  }
});
