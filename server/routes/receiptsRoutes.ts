import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../db/index.js';
import { persistentSqlite } from '../database.js';
import { parseReceiptData } from '../ai_ml.js';
import { blockchainAdapter } from '../blockchain.js';
import { authRepository } from '../repositories/authRepository.js';
import {
  createExpiringDownloadToken,
  deletePrivateFileForUser,
  getPrivateFileMetadataForUser,
  readDecryptedPrivateFileForUser,
  storeEncryptedPrivateFile,
} from '../services/privateFileService.js';
import { ReceiptRecord, Transaction, TransactionCategory } from '../types.js';

export const receiptsRouter = Router();

function stripInlineReceiptImage(r: ReceiptRecord): ReceiptRecord {
  const { imageData: _rawBase64, ...safe } = r;
  return {
    ...safe,
    hasAttachment: Boolean(r.privateFileId),
  };
}

receiptsRouter.get('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    let receipts = await adapter.getReceiptsForUser(userId);
    if (receipts.length === 0) {
      receipts = db.getUserReceipts(userId);
    }

    const enhanced = receipts.map((r) => {
      const candidateTx = r.linkedTransactionId ? db.transactions.get(r.linkedTransactionId) : undefined;
      const linkedTx = candidateTx && candidateTx.userId === userId ? candidateTx : undefined;
      return {
        ...stripInlineReceiptImage(r),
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
    });

    const needsReviewCount = receipts.filter((r) => r.processingStatus === 'NEEDS_REVIEW').length;
    const linkedCount = receipts.filter((r) => r.processingStatus === 'LINKED').length;

    return res.json({
      receipts: enhanced,
      summary: {
        totalReceipts: receipts.length,
        needsReviewCount,
        linkedCount,
        unlinkedCount: receipts.length - linkedCount,
      },
    });
  } catch {
    return res.status(500).json({ error: 'Failed to retrieve receipts from vault.' });
  }
});

receiptsRouter.post('/', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const { imageBase64, text, mimeType, manualMerchant, manualAmount, manualCategory } = req.body || {};

    if (!imageBase64 && !text && !manualMerchant) {
      return res.status(400).json({ error: 'Please provide either a receipt image or text to process.' });
    }

    const profile = (await authRepository.findProfileByUserId(userId)) || db.profiles.get(userId);
    const privacy = profile?.privacySettings;
    if ((imageBase64 || text) && privacy?.ocrProcessing === false) {
      return res.status(403).json({
        error: 'Receipt OCR processing is disabled in your privacy consent settings. Re-enable OCR consent or use manual entry.',
        code: 'CONSENT_WITHDRAWN',
      });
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
          return res.status(400).json({
            error: 'Receipt file exceeds the maximum allowed size of 5 MB.',
            code: 'FILE_TOO_LARGE',
          });
        }
        return res.status(400).json({
          error: 'Unsupported or invalid receipt file. Only valid PNG, JPEG, WebP, and PDF files are accepted.',
          code: 'UNSUPPORTED_FILE_TYPE',
        });
      }
    }

    let parsedResult;
    if (imageBase64 || text) {
      parsedResult = await parseReceiptData({ imageBase64, text, mimeType }, { allowExternalAi });
    } else {
      parsedResult = {
        merchant: manualMerchant || 'Merchant Receipt',
        date: new Date().toISOString().split('T')[0],
        totalAmount: Number(manualAmount) || 0,
        taxAmount: 0,
        category: (manualCategory as TransactionCategory) || 'Shopping',
        items: [],
        confidence: 100,
        rawText: 'Manual Receipt Entry',
      };
    }

    const confidence = parsedResult.confidence || 85;
    const status = confidence < 70 ? 'NEEDS_REVIEW' : 'UNLINKED';

    const newReceipt: ReceiptRecord = {
      id: receiptId,
      userId,
      merchant: parsedResult.merchant || 'Unidentified Merchant',
      date: parsedResult.date || new Date().toISOString().split('T')[0],
      amount: Number(parsedResult.totalAmount) || 0,
      tax: Number(parsedResult.taxAmount) || 0,
      items: parsedResult.items || [],
      ocrText: parsedResult.rawText || text || '',
      ocrConfidence: confidence,
      category: (parsedResult.category as TransactionCategory) || 'Shopping',
      processingStatus: status,
      privateFileId,
      hasAttachment: Boolean(privateFileId),
      notes:
        confidence < 70
          ? 'Low OCR confidence detected. Please verify merchant and item totals.'
          : undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const adapter = getDatabaseAdapter();
    await adapter.saveReceipt(newReceipt);
    db.receipts.set(receiptId, newReceipt);

    db.recordAuditEvent({
      userId,
      eventType: 'RECEIPT_STORED',
      description: `Stored receipt for "${newReceipt.merchant}" (${newReceipt.amount}) in encrypted Receipt Vault.`,
    });

    if (adapter.provider === 'sqlite') {
      persistentSqlite.syncFromMemoryDb(db);
    }

    return res.status(201).json({
      message: 'Receipt processed and added to encrypted Vault.',
      receipt: stripInlineReceiptImage(newReceipt),
      needsReview: status === 'NEEDS_REVIEW',
    });
  } catch {
    return res.status(500).json({ error: 'Failed to process receipt. Please try again.' });
  }
});

receiptsRouter.get('/:id', async (req: Request, res: Response) => {
  const userId = (req as any).userId;
  const adapter = getDatabaseAdapter();
  const rcpt = (await adapter.getReceiptForUser(req.params.id, userId)) || db.receipts.get(req.params.id);

  if (!rcpt || rcpt.userId !== userId) {
    return res.status(404).json({ error: 'Receipt not found in vault.' });
  }

  const candidateTx = rcpt.linkedTransactionId ? db.transactions.get(rcpt.linkedTransactionId) : undefined;
  const linkedTx = candidateTx && candidateTx.userId === userId ? candidateTx : undefined;
  return res.json({ receipt: stripInlineReceiptImage(rcpt), linkedTransaction: linkedTx });
});

receiptsRouter.post('/:id/download-token', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const rcpt = (await adapter.getReceiptForUser(req.params.id, userId)) || db.receipts.get(req.params.id);

    if (!rcpt || rcpt.userId !== userId) {
      return res.status(404).json({ error: 'Receipt not found in vault.' });
    }
    if (!rcpt.privateFileId) {
      return res.status(404).json({ error: 'This receipt does not have a stored file attachment.' });
    }

    const meta = await getPrivateFileMetadataForUser(rcpt.privateFileId, userId);
    if (!meta) {
      return res.status(404).json({ error: 'Private receipt attachment not found.' });
    }

    const issued = createExpiringDownloadToken({
      userId,
      resourceId: rcpt.privateFileId,
      purpose: 'PRIVATE_FILE',
      ttlSeconds: 60,
    });

    return res.json({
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
    return res.status(500).json({ error: 'Failed to issue receipt download authorization.' });
  }
});

receiptsRouter.put('/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const rcpt = (await adapter.getReceiptForUser(req.params.id, userId)) || db.receipts.get(req.params.id);

    if (!rcpt || rcpt.userId !== userId) {
      return res.status(404).json({ error: 'Receipt not found in vault.' });
    }

    const { merchant, date, amount, tax, items, category, notes, processingStatus } = req.body;

    if (merchant) rcpt.merchant = merchant.trim();
    if (date) rcpt.date = date;
    if (amount !== undefined) rcpt.amount = Number(amount);
    if (tax !== undefined) rcpt.tax = Number(tax);
    if (items) rcpt.items = items;
    if (category) rcpt.category = category;
    if (notes !== undefined) rcpt.notes = notes;
    if (processingStatus) rcpt.processingStatus = processingStatus;

    rcpt.updatedAt = new Date().toISOString();
    await adapter.saveReceipt(rcpt);
    db.receipts.set(rcpt.id, rcpt);
    if (adapter.provider === 'sqlite') {
      persistentSqlite.syncFromMemoryDb(db);
    }

    return res.json({ message: 'Receipt updated successfully.', receipt: stripInlineReceiptImage(rcpt) });
  } catch {
    return res.status(500).json({ error: 'Failed to update receipt.' });
  }
});

receiptsRouter.post('/:id/link', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const rcpt = (await adapter.getReceiptForUser(req.params.id, userId)) || db.receipts.get(req.params.id);

    if (!rcpt || rcpt.userId !== userId) {
      return res.status(404).json({ error: 'Receipt not found.' });
    }

    const { transactionId, createNewTransaction, accountId, paymentMethod = 'Credit Card' } = req.body;

    let targetTx: Transaction | undefined;

    if (transactionId) {
      targetTx = db.transactions.get(transactionId);
      if (!targetTx || targetTx.userId !== userId) {
        return res.status(404).json({ error: 'Transaction not found to link.' });
      }
      targetTx.receiptId = rcpt.id;
      rcpt.linkedTransactionId = targetTx.id;
      rcpt.processingStatus = 'LINKED';
    } else if (createNewTransaction) {
      let targetAccount = undefined;
      if (accountId) {
        targetAccount = (await adapter.getAccountForUser(String(accountId), userId)) || undefined;
        if (!targetAccount) {
          const memAcc = db.accounts.get(String(accountId));
          if (memAcc && memAcc.userId === userId) {
            targetAccount = memAcc;
          }
        }
        if (!targetAccount) {
          return res.status(403).json({
            error: 'Access Denied: Target financial account not found or does not belong to you.',
            code: 'ACCOUNT_OWNERSHIP_REQUIRED',
          });
        }
      } else {
        const userAccounts = await adapter.getAccountsForUser(userId);
        targetAccount = userAccounts[0] || db.getUserAccounts(userId)[0];
      }

      const txId = 'tx-' + crypto.randomBytes(8).toString('hex');
      const canonicalData = {
        id: txId,
        userId,
        date: rcpt.date,
        amount: rcpt.amount,
        type: 'EXPENSE' as const,
        category: rcpt.category,
        merchant: rcpt.merchant,
      };

      const blockchainHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
      const onChainRecord = blockchainAdapter.recordTransactionHash(txId, blockchainHash);

      const newTx: Transaction = {
        id: txId,
        userId,
        accountId: targetAccount?.id,
        accountName: targetAccount?.name,
        date: rcpt.date,
        description: `${rcpt.merchant} - Receipt Verification`,
        cleanDescription: rcpt.merchant,
        amount: rcpt.amount,
        type: 'EXPENSE',
        category: rcpt.category,
        paymentMethod,
        merchant: rcpt.merchant,
        receiptId: rcpt.id,
        source: 'RECEIPT_SCAN',
        notes: `Auto-generated from Receipt Vault (${rcpt.id})`,
        aiConfidence: rcpt.ocrConfidence,
        aiPredictedCategory: rcpt.category,
        userCorrected: false,
        blockchainHash,
        blockNumber: onChainRecord.blockNumber,
        blockchainVerified: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      db.transactions.set(txId, newTx);
      if (targetAccount) {
        db.updateAccountBalance(targetAccount.id, newTx.amount, false);
      }

      rcpt.linkedTransactionId = txId;
      rcpt.processingStatus = 'LINKED';
      targetTx = newTx;
    }

    rcpt.updatedAt = new Date().toISOString();
    await adapter.saveReceipt(rcpt);

    db.recordAuditEvent({
      userId,
      eventType: 'RECEIPT_LINKED',
      description: `Linked receipt ${rcpt.id} to transaction ${targetTx?.id}.`,
    });

    if (adapter.provider === 'sqlite') {
      persistentSqlite.syncFromMemoryDb(db);
    }

    return res.json({
      message: 'Receipt linked to transaction successfully.',
      receipt: stripInlineReceiptImage(rcpt),
      transaction: targetTx,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to link receipt.' });
  }
});

receiptsRouter.post('/:id/unlink', async (req: Request, res: Response) => {
  const userId = (req as any).userId;
  const adapter = getDatabaseAdapter();
  const rcpt = (await adapter.getReceiptForUser(req.params.id, userId)) || db.receipts.get(req.params.id);

  if (!rcpt || rcpt.userId !== userId) {
    return res.status(404).json({ error: 'Receipt not found.' });
  }

  if (rcpt.linkedTransactionId) {
    const tx = db.transactions.get(rcpt.linkedTransactionId);
    if (tx && tx.userId === userId) tx.receiptId = undefined;
  }

  rcpt.linkedTransactionId = undefined;
  rcpt.processingStatus = 'UNLINKED';
  rcpt.updatedAt = new Date().toISOString();
  await adapter.saveReceipt(rcpt);
  db.receipts.set(rcpt.id, rcpt);

  return res.json({ message: 'Receipt unlinked successfully.', receipt: stripInlineReceiptImage(rcpt) });
});

receiptsRouter.post('/:id/reprocess', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId;
    const adapter = getDatabaseAdapter();
    const rcpt = (await adapter.getReceiptForUser(req.params.id, userId)) || db.receipts.get(req.params.id);

    if (!rcpt || rcpt.userId !== userId) {
      return res.status(404).json({ error: 'Receipt not found.' });
    }

    const profile = (await authRepository.findProfileByUserId(userId)) || db.profiles.get(userId);
    const privacy = profile?.privacySettings;
    if (privacy?.ocrProcessing === false) {
      return res.status(403).json({
        error: 'Receipt OCR processing is disabled in your privacy consent settings.',
        code: 'CONSENT_WITHDRAWN',
      });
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
        imageBase64: decryptedBase64,
        mimeType: decryptedMime,
      },
      { allowExternalAi }
    );

    rcpt.merchant = scanResult.merchant || rcpt.merchant;
    rcpt.date = scanResult.date || rcpt.date;
    rcpt.amount = scanResult.totalAmount || rcpt.amount;
    rcpt.tax = scanResult.taxAmount || rcpt.tax;
    rcpt.items = scanResult.items || rcpt.items;
    rcpt.ocrConfidence = scanResult.confidence || 85;
    rcpt.category = (scanResult.category as TransactionCategory) || rcpt.category;
    rcpt.processingStatus =
      rcpt.ocrConfidence < 70 ? 'NEEDS_REVIEW' : rcpt.linkedTransactionId ? 'LINKED' : 'UNLINKED';
    rcpt.updatedAt = new Date().toISOString();
    await adapter.saveReceipt(rcpt);
    db.receipts.set(rcpt.id, rcpt);

    return res.json({
      message: 'Receipt reprocessed with OCR parser.',
      receipt: stripInlineReceiptImage(rcpt),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to reprocess receipt.' });
  }
});

receiptsRouter.delete('/:id', async (req: Request, res: Response) => {
  const userId = (req as any).userId;
  const adapter = getDatabaseAdapter();
  const rcpt = (await adapter.getReceiptForUser(req.params.id, userId)) || db.receipts.get(req.params.id);

  if (!rcpt || rcpt.userId !== userId) {
    return res.status(404).json({ error: 'Receipt not found.' });
  }

  if (rcpt.linkedTransactionId) {
    const tx = db.transactions.get(rcpt.linkedTransactionId);
    if (tx && tx.userId === userId) tx.receiptId = undefined;
  }

  if (rcpt.privateFileId) {
    await deletePrivateFileForUser(rcpt.privateFileId, userId);
  }

  await adapter.deleteReceipt(req.params.id);
  db.receipts.delete(req.params.id);
  if (adapter.provider === 'sqlite') {
    persistentSqlite.deleteReceipt(req.params.id);
    persistentSqlite.syncFromMemoryDb(db);
  }
  return res.json({ message: 'Receipt and encrypted attachment deleted from Vault.' });
});
