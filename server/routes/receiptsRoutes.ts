import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { parseReceiptData } from '../ai_ml.js';
import { blockchainAdapter } from '../blockchain.js';
import { authRepository } from '../repositories/authRepository.js';
import { roundMoney } from '../core/money.js';
import { isValidIsoDate, parseNonNegativeAmount, sendError, sendSuccess } from '../apiResponse.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import {
  createExpiringDownloadToken,
  deletePrivateFileForUser,
  getPrivateFileMetadataForUser,
  readDecryptedPrivateFileForUser,
  storeEncryptedPrivateFile,
} from '../services/privateFileService.js';
import { PaymentMethod, ReceiptRecord, Transaction, TransactionCategory } from '../types.js';

export const receiptsRouter = Router();

function stripInlineReceiptImage(r: ReceiptRecord): ReceiptRecord {
  const { imageData: _rawBase64, ...safe } = r;
  return {
    ...safe,
    hasAttachment: Boolean(r.privateFileId),
  };
}

function clampConfidence(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 0;
  // Normalize accidental 0..1 floats cleanly to 0..100 integer scale
  const pct = num > 0 && num <= 1 ? num * 100 : num;
  return Math.round(Math.min(100, Math.max(0, pct)));
}

receiptsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const receipts = await adapter.getReceiptsForUser(userId);

    const enhanced = await Promise.all(
      receipts.map(async (r) => {
        const linkedTx = r.linkedTransactionId
          ? await adapter.getTransactionForUser(r.linkedTransactionId, userId)
          : null;
        return {
          ...stripInlineReceiptImage(r),
          ocrConfidence: clampConfidence(r.ocrConfidence),
          linkedTransaction: linkedTx
            ? {
                id: linkedTx.id,
                date: linkedTx.date,
                amount: linkedTx.amount,
                description: linkedTx.description,
                category: linkedTx.category,
              }
            : undefined,
        };
      })
    );

    const needsReviewCount = enhanced.filter((r) => r.processingStatus === 'NEEDS_REVIEW').length;
    const linkedCount = enhanced.filter((r) => r.processingStatus === 'LINKED').length;

    return sendSuccess(res, 200, {
      receipts: enhanced,
      summary: {
        totalReceipts: enhanced.length,
        needsReviewCount,
        linkedCount,
        unlinkedCount: enhanced.length - linkedCount,
      },
    });
  } catch {
    return sendError(res, 500, 'RECEIPTS_FETCH_ERROR', 'Failed to retrieve receipts from vault.');
  }
});

receiptsRouter.post('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const {
      imageBase64,
      text,
      mimeType,
      manualMerchant,
      manualAmount,
      manualTax,
      manualDate,
      manualCurrency,
      manualCategory,
      extractedMerchant,
      extractedDate,
      extractedAmount,
      extractedTax,
      extractedCurrency,
      extractedCategory,
      extractedPaymentMethod,
      extractedConfidence,
      extractedItems,
    } = req.body || {};

    const hasLocalExtraction =
      extractedMerchant !== undefined ||
      extractedAmount !== undefined ||
      extractedConfidence !== undefined;

    if (!imageBase64 && !text && !manualMerchant && !hasLocalExtraction) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Provide a receipt image, OCR text, or manual receipt details to store in the Vault.'
      );
    }

    const profile = (await authRepository.findProfileByUserId(userId)) || db.profiles.get(userId);
    const privacy = profile?.privacySettings;
    if ((imageBase64 || text) && privacy?.ocrProcessing === false) {
      return sendError(
        res,
        403,
        'CONSENT_WITHDRAWN',
        'Receipt OCR processing is disabled in your privacy consent settings. Re-enable OCR consent or use manual entry.'
      );
    }

    const allowExternalAi =
      privacy?.aiPersonalizationConsent !== false && privacy?.aiPersonalization !== false;

    const receiptId = 'rcpt-' + crypto.randomBytes(6).toString('hex');

    let privateFileId: string | undefined;
    if (typeof imageBase64 === 'string' && imageBase64.trim().length > 0) {
      try {
        const stored = await storeEncryptedPrivateFile({
          userId,
          resourceType: 'RECEIPT',
          resourceId: receiptId,
          dataUriOrBase64: imageBase64.trim(),
          mimeType,
        });
        privateFileId = stored.id;
      } catch (uploadErr: any) {
        const code = uploadErr?.message || 'INVALID_UPLOAD';
        if (code === 'FILE_TOO_LARGE') {
          return sendError(
            res,
            400,
            'FILE_TOO_LARGE',
            'Receipt file exceeds the maximum allowed size of 5 MB.'
          );
        }
        return sendError(
          res,
          400,
          'UNSUPPORTED_FILE_TYPE',
          'Unsupported or invalid receipt file. Only valid PNG, JPEG, WebP, and PDF files are accepted.'
        );
      }
    }

    const todayIso = new Date().toISOString().split('T')[0];
    const preferredCurrency = (profile?.preferredCurrency || 'USD').toUpperCase();

    let merchant = 'Unidentified Receipt';
    let date = todayIso;
    let totalAmount = 0;
    let taxAmount = 0;
    let currency = preferredCurrency;
    let category: TransactionCategory = 'Shopping';
    let paymentMethod: PaymentMethod | undefined = 'Credit Card';
    let items: any[] = [];
    let confidence = 15;
    let rawText = typeof text === 'string' ? text : '';
    let warnings: string[] = [];

    if (hasLocalExtraction) {
      // Client-side Tesseract.js local OCR submission
      merchant =
        typeof extractedMerchant === 'string' && extractedMerchant.trim()
          ? extractedMerchant.trim().slice(0, 120)
          : 'Unidentified Receipt';
      date =
        typeof extractedDate === 'string' && isValidIsoDate(extractedDate)
          ? extractedDate
          : todayIso;
      totalAmount = Math.max(0, roundMoney(Number(extractedAmount) || 0, 'Receipt amount'));
      taxAmount = Math.max(0, roundMoney(Number(extractedTax) || 0, 'Receipt tax'));
      currency =
        typeof extractedCurrency === 'string' && /^[A-Z]{3}$/i.test(extractedCurrency.trim())
          ? extractedCurrency.trim().toUpperCase()
          : preferredCurrency;
      category = (extractedCategory as TransactionCategory) || 'Shopping';
      paymentMethod = (extractedPaymentMethod as PaymentMethod) || 'Credit Card';
      items = Array.isArray(extractedItems) ? extractedItems.slice(0, 50) : [];
      confidence = clampConfidence(extractedConfidence ?? (totalAmount > 0 ? 75 : 25));
      if (confidence < 70 || totalAmount <= 0 || merchant === 'Unidentified Receipt') {
        warnings.push(
          'Low OCR confidence or missing fields. Confirm details manually before linking.'
        );
      }
    } else if (manualMerchant) {
      const parsedAmt = parseNonNegativeAmount(manualAmount ?? 0, 'Receipt amount');
      if (parsedAmt.error) return sendError(res, 400, 'VALIDATION_ERROR', parsedAmt.error);
      const parsedTax = parseNonNegativeAmount(manualTax ?? 0, 'Tax amount');
      if (parsedTax.error) return sendError(res, 400, 'VALIDATION_ERROR', parsedTax.error);

      merchant = String(manualMerchant).trim().slice(0, 120);
      date = typeof manualDate === 'string' && isValidIsoDate(manualDate) ? manualDate : todayIso;
      totalAmount = parsedAmt.value;
      taxAmount = parsedTax.value;
      currency =
        typeof manualCurrency === 'string' && /^[A-Z]{3}$/i.test(manualCurrency.trim())
          ? manualCurrency.trim().toUpperCase()
          : preferredCurrency;
      category = (manualCategory as TransactionCategory) || 'Shopping';
      confidence = 100;
      rawText = rawText || 'Manual Receipt Entry';
    } else {
      const parsedResult = await parseReceiptData(
        { imageBase64: allowExternalAi ? imageBase64 : undefined, text, mimeType },
        { allowExternalAi }
      );
      merchant = parsedResult.merchant || 'Unidentified Receipt';
      date = isValidIsoDate(parsedResult.date) ? parsedResult.date : todayIso;
      totalAmount = Math.max(
        0,
        roundMoney(Number(parsedResult.totalAmount) || 0, 'Receipt amount')
      );
      taxAmount = Math.max(0, roundMoney(Number(parsedResult.taxAmount) || 0, 'Receipt tax'));
      currency = parsedResult.currency || preferredCurrency;
      category = (parsedResult.category as TransactionCategory) || 'Shopping';
      paymentMethod = (parsedResult.paymentMethod as PaymentMethod) || 'Credit Card';
      items = parsedResult.items || [];
      confidence = clampConfidence(parsedResult.confidence);
      rawText = parsedResult.rawText || rawText;
      warnings = parsedResult.warnings || [];
    }

    const needsReview = confidence < 70 || totalAmount <= 0 || merchant === 'Unidentified Receipt';
    const status = needsReview ? 'NEEDS_REVIEW' : 'UNLINKED';
    const nowIso = new Date().toISOString();

    const newReceipt: ReceiptRecord = {
      id: receiptId,
      userId,
      merchant,
      date,
      amount: totalAmount,
      tax: taxAmount,
      currency,
      items,
      ocrText: rawText,
      rawText,
      ocrConfidence: confidence,
      category,
      paymentMethod,
      processingStatus: status,
      privateFileId,
      hasAttachment: Boolean(privateFileId),
      notes: needsReview
        ? warnings[0] ||
          'Low OCR confidence detected. Verify merchant, date, and amount before creating a transaction.'
        : undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const adapter = getDatabaseAdapter();
    await adapter.saveReceipt(newReceipt);
    db.receipts.set(receiptId, newReceipt);

    db.recordAuditEvent({
      userId,
      eventType: 'RECEIPT_STORED',
      description: `Stored receipt for "${newReceipt.merchant}" (${newReceipt.currency} ${newReceipt.amount.toFixed(2)}, ${confidence}% confidence) in encrypted Receipt Vault.`,
    });

    return sendSuccess(
      res,
      201,
      {
        receipt: stripInlineReceiptImage(newReceipt),
        needsReview,
        warnings,
      },
      'Receipt stored in encrypted Vault. Explicit confirmation is required to record a transaction.'
    );
  } catch {
    return sendError(res, 500, 'RECEIPT_PROCESS_ERROR', 'Failed to process receipt.');
  }
});

receiptsRouter.get('/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const rcpt = await adapter.getReceiptForUser(req.params.id, userId);

    if (!rcpt || rcpt.userId !== userId) {
      return sendError(res, 404, 'RECEIPT_NOT_FOUND', 'Receipt not found in vault.');
    }

    const linkedTx = rcpt.linkedTransactionId
      ? await adapter.getTransactionForUser(rcpt.linkedTransactionId, userId)
      : null;

    return sendSuccess(res, 200, {
      receipt: {
        ...stripInlineReceiptImage(rcpt),
        ocrConfidence: clampConfidence(rcpt.ocrConfidence),
      },
      linkedTransaction: linkedTx || undefined,
    });
  } catch {
    return sendError(res, 500, 'RECEIPT_FETCH_ERROR', 'Failed to retrieve receipt.');
  }
});

receiptsRouter.post('/:id/download-token', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const rcpt = await adapter.getReceiptForUser(req.params.id, userId);

    if (!rcpt || rcpt.userId !== userId) {
      return sendError(res, 404, 'RECEIPT_NOT_FOUND', 'Receipt not found in vault.');
    }
    if (!rcpt.privateFileId) {
      return sendError(
        res,
        404,
        'ATTACHMENT_NOT_FOUND',
        'This receipt does not have a stored file attachment.'
      );
    }

    const meta = await getPrivateFileMetadataForUser(rcpt.privateFileId, userId);
    if (!meta) {
      return sendError(res, 404, 'ATTACHMENT_NOT_FOUND', 'Private receipt attachment not found.');
    }

    const issued = createExpiringDownloadToken({
      userId,
      resourceId: rcpt.privateFileId,
      purpose: 'PRIVATE_FILE',
      ttlSeconds: 60,
    });

    return sendSuccess(res, 200, {
      receiptId: rcpt.id,
      fileId: rcpt.privateFileId,
      mimeType: meta.mimeType,
      sizeBytes: meta.sizeBytes,
      token: issued.token,
      expiresAt: issued.expiresAt,
      expiresInSeconds: issued.expiresInSeconds,
      downloadUrl: `/api/files/${encodeURIComponent(rcpt.privateFileId)}/download?token=${encodeURIComponent(issued.token)}`,
    });
  } catch {
    return sendError(
      res,
      500,
      'DOWNLOAD_TOKEN_ERROR',
      'Failed to issue receipt download authorization.'
    );
  }
});

receiptsRouter.put('/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const rcpt = await adapter.getReceiptForUser(req.params.id, userId);

    if (!rcpt || rcpt.userId !== userId) {
      return sendError(res, 404, 'RECEIPT_NOT_FOUND', 'Receipt not found in vault.');
    }

    const {
      merchant,
      date,
      amount,
      tax,
      currency,
      items,
      category,
      paymentMethod,
      notes,
      processingStatus,
    } = req.body || {};

    if (merchant !== undefined) {
      if (typeof merchant !== 'string' || !merchant.trim()) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Merchant name cannot be empty.');
      }
      rcpt.merchant = merchant.trim().slice(0, 120);
    }

    if (date !== undefined) {
      if (!isValidIsoDate(String(date))) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Date must be in YYYY-MM-DD format.');
      }
      rcpt.date = String(date);
    }

    if (amount !== undefined) {
      const parsed = parseNonNegativeAmount(amount, 'Receipt amount');
      if (parsed.error) return sendError(res, 400, 'VALIDATION_ERROR', parsed.error);
      rcpt.amount = parsed.value;
    }

    if (tax !== undefined) {
      const parsed = parseNonNegativeAmount(tax, 'Tax amount');
      if (parsed.error) return sendError(res, 400, 'VALIDATION_ERROR', parsed.error);
      rcpt.tax = parsed.value;
    }

    if (
      currency !== undefined &&
      typeof currency === 'string' &&
      /^[A-Z]{3}$/i.test(currency.trim())
    ) {
      rcpt.currency = currency.trim().toUpperCase();
    }

    if (Array.isArray(items)) rcpt.items = items.slice(0, 50);
    if (category) rcpt.category = category;
    if (paymentMethod) rcpt.paymentMethod = paymentMethod;
    if (notes !== undefined) rcpt.notes = notes;

    if (processingStatus && ['UNLINKED', 'LINKED', 'NEEDS_REVIEW'].includes(processingStatus)) {
      rcpt.processingStatus = processingStatus;
    } else if (
      rcpt.processingStatus === 'NEEDS_REVIEW' &&
      rcpt.amount > 0 &&
      rcpt.merchant !== 'Unidentified Receipt'
    ) {
      // User explicitly edited & saved corrections
      rcpt.processingStatus = rcpt.linkedTransactionId ? 'LINKED' : 'UNLINKED';
    }

    rcpt.updatedAt = new Date().toISOString();
    await adapter.saveReceipt(rcpt);
    db.receipts.set(rcpt.id, rcpt);

    return sendSuccess(
      res,
      200,
      { receipt: stripInlineReceiptImage(rcpt) },
      'Receipt updated successfully.'
    );
  } catch {
    return sendError(res, 500, 'RECEIPT_UPDATE_ERROR', 'Failed to update receipt.');
  }
});

receiptsRouter.post('/:id/link', idempotencyMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const rcpt = await adapter.getReceiptForUser(req.params.id, userId);

    if (!rcpt || rcpt.userId !== userId) {
      return sendError(res, 404, 'RECEIPT_NOT_FOUND', 'Receipt not found.');
    }

    const {
      transactionId,
      createNewTransaction,
      accountId,
      paymentMethod = rcpt.paymentMethod || 'Credit Card',
      confirmedReview = false,
    } = req.body || {};

    if (!transactionId && !createNewTransaction) {
      return sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Specify either an existing transactionId or createNewTransaction: true.'
      );
    }

    if (rcpt.processingStatus === 'NEEDS_REVIEW' && !confirmedReview) {
      return sendError(
        res,
        400,
        'REVIEW_CONFIRMATION_REQUIRED',
        'This receipt has low OCR confidence and requires explicit user review confirmation before creating or linking a financial transaction.'
      );
    }

    let targetTx: Transaction | undefined;
    let updatedAccountBalance: number | undefined;
    const nowIso = new Date().toISOString();

    if (transactionId) {
      const existingTx = await adapter.getTransactionForUser(String(transactionId), userId);
      if (!existingTx) {
        return sendError(res, 404, 'TRANSACTION_NOT_FOUND', 'Transaction not found to link.');
      }

      if (adapter.provider === 'postgresql') {
        await adapter.execute(
          `UPDATE transactions SET receipt_id = $1, updated_at = $2 WHERE id = $3 AND user_id = $4;`,
          [rcpt.id, nowIso, existingTx.id, userId]
        );
      } else {
        await adapter.execute(
          `UPDATE transactions SET receipt_id = ?, updated_at = ? WHERE id = ? AND user_id = ?;`,
          [rcpt.id, nowIso, existingTx.id, userId]
        );
      }
      existingTx.receiptId = rcpt.id;
      db.transactions.set(existingTx.id, existingTx);
      rcpt.linkedTransactionId = existingTx.id;
      rcpt.processingStatus = 'LINKED';
      targetTx = existingTx;
    } else if (createNewTransaction) {
      if (!Number.isFinite(rcpt.amount) || rcpt.amount <= 0) {
        return sendError(
          res,
          400,
          'INVALID_RECEIPT_AMOUNT',
          'Cannot create a ledger transaction with a zero amount. Edit the receipt total first.'
        );
      }
      if (!isValidIsoDate(rcpt.date)) {
        return sendError(
          res,
          400,
          'INVALID_RECEIPT_DATE',
          'Receipt date must be a valid YYYY-MM-DD date before creating a transaction.'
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
            'Access Denied: Target financial account not found or does not belong to you.'
          );
        }
        if (targetAccount.status === 'CLOSED') {
          return sendError(
            res,
            409,
            'ACCOUNT_ARCHIVED',
            'Cannot charge an archived or closed financial account.'
          );
        }
      } else {
        const userAccounts = await adapter.getAccountsForUser(userId);
        targetAccount = userAccounts.find((a) => a.status !== 'CLOSED');
      }

      const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
      const amount = roundMoney(rcpt.amount, 'Receipt transaction amount');
      const canonicalData = {
        id: txId,
        userId,
        date: rcpt.date,
        amount,
        type: 'EXPENSE' as const,
        category: rcpt.category,
        merchant: rcpt.merchant,
      };

      const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
      const { record: onChainRecord } = await blockchainAdapter.appendRecordAtomic({
        eventType: 'TRANSACTION_RECORDED',
        recordId: txId,
        sha256Hash: blockchainHash,
        userId,
      });

      const newTx: Transaction = {
        id: txId,
        userId,
        accountId: targetAccount?.id,
        accountName: targetAccount?.name,
        date: rcpt.date,
        description: `${rcpt.merchant} (Verified Receipt)`,
        cleanDescription: rcpt.merchant,
        amount,
        type: 'EXPENSE',
        category: rcpt.category,
        paymentMethod: paymentMethod as PaymentMethod,
        merchant: rcpt.merchant,
        receiptId: rcpt.id,
        source: 'RECEIPT_SCAN',
        notes: `Confirmed from Receipt Vault (${rcpt.id})${Number(rcpt.tax || 0) > 0 ? ` · Tax: ${Number(rcpt.tax || 0).toFixed(2)}` : ''}`,
        aiConfidence: clampConfidence(rcpt.ocrConfidence),
        aiPredictedCategory: rcpt.category,
        userCorrected: Boolean(confirmedReview),
        blockchainHash,
        blockNumber: onChainRecord.blockNumber,
        blockchainVerified: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const atomicRes = await adapter.createTransactionAtomic({
        transaction: newTx,
        account: targetAccount,
        auditEvent: {
          id: 'aud-' + crypto.randomBytes(6).toString('hex'),
          userId,
          eventType: 'RECEIPT_LINKED',
          description: `Confirmed and created expense (${amount.toFixed(2)}) from receipt "${rcpt.merchant}" (${rcpt.id}).`,
          timestamp: nowIso,
          ipAddress: req.ip || '127.0.0.1',
          userAgent: (req.headers['user-agent'] as string) || 'Modern Web Client',
          blockchainTxId: blockchainHash,
        },
        ledgerRecord: onChainRecord,
      });

      db.transactions.set(txId, newTx);
      if (targetAccount && atomicRes.updatedBalance !== undefined) {
        updatedAccountBalance = atomicRes.updatedBalance;
        targetAccount.currentBalance = atomicRes.updatedBalance;
        targetAccount.availableBalance =
          atomicRes.updatedAvailableBalance ?? atomicRes.updatedBalance;
        db.accounts.set(targetAccount.id, targetAccount);
      }

      rcpt.linkedTransactionId = txId;
      rcpt.processingStatus = 'LINKED';
      targetTx = newTx;
    }

    rcpt.updatedAt = nowIso;
    await adapter.saveReceipt(rcpt);
    db.receipts.set(rcpt.id, rcpt);

    if (transactionId) {
      db.recordAuditEvent({
        userId,
        eventType: 'RECEIPT_LINKED',
        description: `Linked receipt ${rcpt.id} to existing transaction ${targetTx?.id}.`,
      });
    }

    return sendSuccess(
      res,
      200,
      {
        receipt: stripInlineReceiptImage(rcpt),
        transaction: targetTx,
        updatedAccountBalance,
      },
      'Receipt linked to transaction successfully.'
    );
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg === 'ACCOUNT_ARCHIVED') {
      return sendError(res, 409, 'ACCOUNT_ARCHIVED', 'Cannot debit an archived account.');
    }
    return sendError(res, 500, 'RECEIPT_LINK_ERROR', 'Failed to link receipt.');
  }
});

receiptsRouter.post('/:id/unlink', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const rcpt = await adapter.getReceiptForUser(req.params.id, userId);

    if (!rcpt || rcpt.userId !== userId) {
      return sendError(res, 404, 'RECEIPT_NOT_FOUND', 'Receipt not found.');
    }

    const nowIso = new Date().toISOString();
    if (rcpt.linkedTransactionId) {
      if (adapter.provider === 'postgresql') {
        await adapter.execute(
          `UPDATE transactions SET receipt_id = NULL, updated_at = $1 WHERE id = $2 AND user_id = $3;`,
          [nowIso, rcpt.linkedTransactionId, userId]
        );
      } else {
        await adapter.execute(
          `UPDATE transactions SET receipt_id = NULL, updated_at = ? WHERE id = ? AND user_id = ?;`,
          [nowIso, rcpt.linkedTransactionId, userId]
        );
      }
      const tx = db.transactions.get(rcpt.linkedTransactionId);
      if (tx && tx.userId === userId) tx.receiptId = undefined;
    }

    rcpt.linkedTransactionId = undefined;
    rcpt.processingStatus =
      clampConfidence(rcpt.ocrConfidence) < 70 || rcpt.amount <= 0 ? 'NEEDS_REVIEW' : 'UNLINKED';
    rcpt.updatedAt = nowIso;
    await adapter.saveReceipt(rcpt);
    db.receipts.set(rcpt.id, rcpt);

    return sendSuccess(
      res,
      200,
      { receipt: stripInlineReceiptImage(rcpt) },
      'Receipt unlinked successfully.'
    );
  } catch {
    return sendError(res, 500, 'RECEIPT_UNLINK_ERROR', 'Failed to unlink receipt.');
  }
});

receiptsRouter.post('/:id/reprocess', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const rcpt = await adapter.getReceiptForUser(req.params.id, userId);

    if (!rcpt || rcpt.userId !== userId) {
      return sendError(res, 404, 'RECEIPT_NOT_FOUND', 'Receipt not found.');
    }

    const profile = (await authRepository.findProfileByUserId(userId)) || db.profiles.get(userId);
    const privacy = profile?.privacySettings;
    if (privacy?.ocrProcessing === false) {
      return sendError(
        res,
        403,
        'CONSENT_WITHDRAWN',
        'Receipt OCR processing is disabled in your privacy consent settings.'
      );
    }
    const allowExternalAi =
      privacy?.aiPersonalizationConsent !== false && privacy?.aiPersonalization !== false;

    let decryptedBase64: string | undefined;
    let decryptedMime: string | undefined;
    if (rcpt.privateFileId) {
      const stored = await readDecryptedPrivateFileForUser(rcpt.privateFileId, userId);
      if (stored) {
        decryptedBase64 = stored.buffer.toString('base64');
        decryptedMime = stored.mimeType;
      }
    }

    const scanResult = await parseReceiptData(
      {
        text: rcpt.ocrText,
        imageBase64: allowExternalAi ? decryptedBase64 : undefined,
        mimeType: decryptedMime,
      },
      { allowExternalAi }
    );

    if (scanResult.merchant && scanResult.merchant !== 'Unidentified Receipt') {
      rcpt.merchant = scanResult.merchant;
    }
    if (isValidIsoDate(scanResult.date)) rcpt.date = scanResult.date;
    if (scanResult.totalAmount > 0) rcpt.amount = scanResult.totalAmount;
    if (scanResult.taxAmount >= 0) rcpt.tax = scanResult.taxAmount;
    if (scanResult.currency) rcpt.currency = scanResult.currency;
    if (scanResult.items.length > 0) rcpt.items = scanResult.items;
    rcpt.ocrConfidence = clampConfidence(scanResult.confidence);
    rcpt.category = (scanResult.category as TransactionCategory) || rcpt.category;
    rcpt.processingStatus =
      rcpt.ocrConfidence < 70 || rcpt.amount <= 0
        ? 'NEEDS_REVIEW'
        : rcpt.linkedTransactionId
          ? 'LINKED'
          : 'UNLINKED';
    rcpt.updatedAt = new Date().toISOString();
    await adapter.saveReceipt(rcpt);
    db.receipts.set(rcpt.id, rcpt);

    return sendSuccess(
      res,
      200,
      { receipt: stripInlineReceiptImage(rcpt), warnings: scanResult.warnings },
      'Receipt reprocessed with OCR parser.'
    );
  } catch {
    return sendError(res, 500, 'RECEIPT_REPROCESS_ERROR', 'Failed to reprocess receipt.');
  }
});

receiptsRouter.delete('/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const rcpt = await adapter.getReceiptForUser(req.params.id, userId);

    if (!rcpt || rcpt.userId !== userId) {
      return sendError(res, 404, 'RECEIPT_NOT_FOUND', 'Receipt not found.');
    }

    const nowIso = new Date().toISOString();
    if (adapter.provider === 'postgresql') {
      await adapter.execute(
        `UPDATE transactions SET receipt_id = NULL, updated_at = $1 WHERE user_id = $2 AND receipt_id = $3;`,
        [nowIso, userId, rcpt.id]
      );
    } else {
      await adapter.execute(
        `UPDATE transactions SET receipt_id = NULL, updated_at = ? WHERE user_id = ? AND receipt_id = ?;`,
        [nowIso, userId, rcpt.id]
      );
    }

    if (rcpt.linkedTransactionId) {
      const tx = db.transactions.get(rcpt.linkedTransactionId);
      if (tx && tx.userId === userId) tx.receiptId = undefined;
    }

    if (rcpt.privateFileId) {
      await deletePrivateFileForUser(rcpt.privateFileId, userId);
    }

    await adapter.deleteReceipt(req.params.id, userId);
    db.receipts.delete(req.params.id);

    db.recordAuditEvent({
      userId,
      eventType: 'RECEIPT_DELETED',
      description: `Deleted receipt "${rcpt.merchant}" (${rcpt.id}) and encrypted attachment from Receipt Vault.`,
    });

    return sendSuccess(
      res,
      200,
      { id: rcpt.id },
      'Receipt and encrypted attachment permanently deleted from Vault.'
    );
  } catch {
    return sendError(res, 500, 'RECEIPT_DELETE_ERROR', 'Failed to delete receipt.');
  }
});
