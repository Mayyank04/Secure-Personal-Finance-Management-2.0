import crypto from 'crypto';
import { Router, type Request } from 'express';
import { getEnvConfig } from '../config/env.js';
import { db } from '../db.js';
import { blockchainAdapter } from '../blockchain.js';
import { persistentSqlite } from '../database.js';
import { authenticate } from '../middleware/authenticate.js';
import type { Transaction } from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
  sessionId?: string;
}

/**
 * Isolated development/demo controller for off-chain tamper simulation and sandbox reset.
 * NEVER mounted in production unless explicit DEMO_MODE=true is configured, and ALWAYS
 * requires authentication scoped strictly to the authenticated caller's own records.
 */
export const demoController = Router();

demoController.use((_req, res, next) => {
  const cfg = getEnvConfig();
  if (process.env.DEMO_MODE === 'false' || (cfg.isProduction && !cfg.demoMode)) {
    return res.status(404).json({
      success: false,
      error: {
        code: 'API_ROUTE_NOT_FOUND',
        message: 'Demo endpoints are disabled in production environments.',
      },
      message: 'Demo endpoints are disabled in production environments.',
    });
  }
  next();
});

demoController.use(authenticate);

demoController.post('/simulate-tamper', (req: AuthenticatedRequest, res) => {
  const targetUserId = req.userId!;

  let txs = db.getUserTransactions(targetUserId);
  if (txs.length === 0) {
    const canonicalData = {
      id: 'tx-tamper-target-' + crypto.randomBytes(4).toString('hex'),
      userId: targetUserId,
      date: new Date().toISOString().split('T')[0],
      amount: 4500,
      type: 'EXPENSE' as const,
      category: 'Other' as const,
      merchant: 'Audit Target Merchant',
    };
    const canonicalHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
    const blockRecord = blockchainAdapter.recordTransactionHash(canonicalData.id, canonicalHash);

    const newTx: Transaction = {
      id: canonicalData.id,
      userId: targetUserId,
      source: 'MANUAL',
      date: canonicalData.date,
      description: 'Tamper Integrity Baseline Audit Transaction',
      cleanDescription: 'Tamper Integrity Baseline Audit Transaction',
      amount: canonicalData.amount,
      type: 'EXPENSE',
      category: 'Other',
      paymentMethod: 'UPI / Instant Transfer',
      merchant: canonicalData.merchant,
      aiConfidence: 95,
      blockchainHash: blockRecord.sha256Hash,
      blockNumber: blockRecord.blockNumber,
      blockchainVerified: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    db.transactions.set(newTx.id, newTx);
    txs = [newTx];
  }

  const target = txs[0];
  db.tamperTransactionForDemo(target.id, target.amount * 3);
  db.recordAuditEvent({
    userId: targetUserId,
    eventType: 'DEMO_TAMPER_SIMULATED',
    description: `Simulated off-chain tamper on transaction ${target.id}.`,
  });
  return res.json({
    message: `Simulated unauthorized tamper on transaction ${target.id} (Altered amount to ${target.amount * 3})`,
    tamperedTransactionId: target.id,
  });
});

demoController.post('/reset-tamper', (req: AuthenticatedRequest, res) => {
  const targetUserId = req.userId!;

  if (targetUserId === 'usr-demo-fintech-01') {
    db.seedDemoAccount();
  } else {
    const userTxs = db.getUserTransactions(targetUserId);
    for (const tx of userTxs) {
      const canonicalData = {
        id: tx.id,
        userId: tx.userId,
        date: tx.date,
        amount: tx.amount,
        type: tx.type,
        category: tx.category,
        merchant: tx.merchant,
      };
      const canonicalHash = blockchainAdapter.computeCanonicalTransactionHash(canonicalData);
      const blockRecord = blockchainAdapter.recordTransactionHash(tx.id, canonicalHash);
      tx.blockchainHash = blockRecord.sha256Hash;
      tx.blockNumber = blockRecord.blockNumber;
      tx.blockchainVerified = true;
    }
  }
  persistentSqlite.syncFromMemoryDb(db);
  return res.json({ message: 'Database reset to verified cryptographic state.' });
});

demoController.post('/reset', (req: AuthenticatedRequest, res) => {
  if (req.userId !== 'usr-demo-fintech-01') {
    return res.status(403).json({
      error: 'Demo dataset reset is restricted to the isolated demo sandbox account.',
      code: 'DEMO_ACCOUNT_ONLY',
    });
  }
  db.seedDemoAccount();
  persistentSqlite.syncFromMemoryDb(db);
  return res.json({
    message:
      'Synthetic demo dataset re-initialized successfully with 6 months of verified transactions and accounts (March – August 2026).',
  });
});
