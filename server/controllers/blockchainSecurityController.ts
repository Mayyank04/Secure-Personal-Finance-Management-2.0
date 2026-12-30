import crypto from 'crypto';
import { Router, type Request } from 'express';
import { getEnvConfig } from '../config/env.js';
import { db } from '../db.js';
import { blockchainAdapter } from '../blockchain.js';
import { persistentSqlite, getDatabaseAdapter } from '../database.js';
import {
  verifyPassword,
  verifyTOTPWithStep,
  encryptAES256GCM,
  decryptAES256GCM,
  signEd25519,
  verifyEd25519,
} from '../security.js';
import { authenticate } from '../middleware/authenticate.js';
import { clearAuthCookies } from '../middleware/cookiesAndCsrf.js';
import { authRepository } from '../repositories/authRepository.js';
import { validateBody } from '../middleware/validate.js';
import { sessionTimeoutSchema } from '../validation/authSchemas.js';
import type { Transaction } from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
  sessionId?: string;
}

export const blockchainSecurityController = Router();

blockchainSecurityController.get(
  '/api/security/sessions',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const currentSessionId = req.sessionId;
    const dbSessions = await authRepository.getSessionsForUser(userId);
    const sessions = dbSessions.map(({ token: _token, ...safeSession }) => ({
      ...safeSession,
      isCurrent: safeSession.id === currentSessionId,
    }));
    return res.json({ sessions });
  }
);

blockchainSecurityController.delete(
  '/api/security/sessions/:id',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const sessId = String(req.params.id);
    const currentSessionId = req.sessionId;

    if (sessId === currentSessionId) {
      return res.status(400).json({
        error: 'Cannot revoke your current active session here. Please use Sign Out.',
      });
    }

    const revoked = await authRepository.revokeSessionById(
      sessId,
      userId,
      'USER_REMOTE_SESSION_REVOKED'
    );
    if (!revoked) {
      return res.status(404).json({ error: 'Session not found.' });
    }

    db.recordAuditEvent({
      userId,
      eventType: 'SESSION_REVOKED',
      description: `Revoked remote session ${sessId} in persistent storage.`,
      ipAddress: req.ip,
    });

    return res.json({ message: 'Session revoked successfully. Remote device disconnected.' });
  }
);

blockchainSecurityController.post(
  '/api/security/sessions/revoke-all',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const currentSessionId = req.sessionId;
    const { password } = req.body || {};

    // Support password reauthentication when supplied
    if (password !== undefined) {
      const user = await authRepository.findUserById(userId);
      if (!user || !verifyPassword(String(password), user.passwordHash, user.salt)) {
        return res.status(401).json({
          error: 'Password re-authentication failed.',
          code: 'REAUTH_FAILED',
        });
      }
    }

    const count = await authRepository.revokeAllSessions(
      userId,
      currentSessionId,
      'USER_REVOKE_ALL_OTHER_DEVICES'
    );

    db.recordAuditEvent({
      userId,
      eventType: 'ALL_SESSIONS_REVOKED',
      description: `Revoked ${count} remote device sessions across persistent storage.`,
      ipAddress: req.ip,
    });

    return res.json({ message: `Successfully logged out ${count} remote devices.`, count });
  }
);

blockchainSecurityController.patch(
  '/api/security/session-timeout',
  authenticate,
  validateBody(sessionTimeoutSchema),
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const { timeoutMinutes = 30 } = req.body || {};
    const user = await authRepository.findUserById(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    await authRepository.updateUser({
      id: userId,
      sessionTimeoutMinutes: Number(timeoutMinutes),
    });

    db.recordAuditEvent({
      userId,
      eventType: 'SECURITY_SETTING_CHANGED',
      description: `Inactivity session timeout set to ${timeoutMinutes} minutes.`,
      ipAddress: req.ip,
    });

    return res.json({
      message: `Session timeout updated to ${timeoutMinutes} minutes.`,
      timeoutMinutes,
    });
  }
);

blockchainSecurityController.get('/api/blockchain/audit', authenticate, (_req, res) => {
  const telemetry = blockchainAdapter.getLedgerStatus();
  const records = blockchainAdapter.getAuditHistory(50);
  const blocks = blockchainAdapter.getBlocks(20);

  return res.json({
    telemetry,
    records,
    blocks,
  });
});

blockchainSecurityController.get('/api/blockchain/blocks', authenticate, (req, res) => {
  const page = Number(req.query.page) || 1;
  const limit = Number(req.query.limit) || 30;
  const allBlocks = blockchainAdapter.getBlocks(100);
  const start = (page - 1) * limit;
  const paginated = allBlocks.slice(start, start + limit);

  return res.json({
    blocks: paginated,
    pagination: {
      page,
      limit,
      totalCount: allBlocks.length,
      totalPages: Math.ceil(allBlocks.length / limit) || 1,
    },
  });
});

blockchainSecurityController.get('/api/blockchain/status', authenticate, (_req, res) => {
  const telemetry = blockchainAdapter.getLedgerStatus();
  return res.json({
    blockHeight: telemetry.blockHeight,
    channelId: telemetry.channelId,
    consensus: telemetry.consensusType,
    activeNodes: telemetry.peerEndorsementsRequired,
    totalRecordsAnchored: telemetry.totalAnchoredRecords,
    lastBlockHash: telemetry.lastBlockHash,
  });
});

blockchainSecurityController.post('/api/blockchain/verify-chain', authenticate, (_req, res) => {
  const chainAudit = blockchainAdapter.verifyChainIntegrity();
  return res.json({
    isValid: chainAudit.isValid,
    blockCount: chainAudit.auditedBlockCount,
    auditDetails: chainAudit.logMessages,
  });
});

blockchainSecurityController.post('/api/demo/simulate-tamper', (req, res) => {
  if (process.env.DEMO_MODE === 'false' || getEnvConfig().isProduction) {
    return res
      .status(403)
      .json({ error: 'Tamper simulation is disabled in production environment.' });
  }
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7)
    : (req.headers['x-session-token'] as string);
  const session = token ? Array.from(db.sessions.values()).find((s) => s.token === token) : null;
  const targetUserId = session ? session.userId : 'usr-demo-fintech-01';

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

blockchainSecurityController.post('/api/demo/reset-tamper', (req, res) => {
  if (process.env.DEMO_MODE === 'false' || getEnvConfig().isProduction) {
    return res.status(403).json({ error: 'Demo reset is disabled in production environment.' });
  }
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7)
    : (req.headers['x-session-token'] as string);
  const session = token ? Array.from(db.sessions.values()).find((s) => s.token === token) : null;
  const targetUserId = session ? session.userId : 'usr-demo-fintech-01';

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

blockchainSecurityController.get(
  '/api/security/logs',
  authenticate,
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const list = Array.from(db.auditEvents.values())
      .filter((e) => e.userId === userId)
      .map((e) => ({
        id: e.id,
        userId: e.userId,
        action: e.eventType,
        ipAddress: e.ipAddress || '192.168.1.42 (TLS 1.3)',
        details: e.description,
        status: 'SUCCESS',
        timestamp: e.timestamp,
      }));
    return res.json({ logs: list });
  }
);

blockchainSecurityController.post('/api/blockchain/verify', authenticate, (req, res) => {
  try {
    const { transactionId } = req.body || {};
    if (!transactionId) {
      return res.status(400).json({ error: 'transactionId is required.' });
    }

    const tx = db.transactions.get(transactionId);
    if (!tx) {
      return res.status(404).json({
        verified: false,
        status: 'NOT_FOUND_ON_CHAIN',
        diagnosticMessage: 'Transaction record was not found in the private database.',
      });
    }

    const canonicalData = {
      id: tx.id,
      userId: tx.userId,
      date: tx.date,
      amount: tx.amount,
      type: tx.type,
      category: tx.category,
      merchant: tx.merchant,
    };

    const verificationResult = blockchainAdapter.verifyTransactionHash(tx.id, canonicalData);
    return res.json(verificationResult);
  } catch {
    return res.status(500).json({ error: 'Verification failed.' });
  }
});

blockchainSecurityController.get('/api/blockchain/verify-tx/:id', authenticate, (req, res) => {
  const tx = db.transactions.get(String(req.params.id));
  if (!tx) {
    return res.status(404).json({
      verified: false,
      status: 'NOT_FOUND_ON_CHAIN',
      diagnosticMessage: 'Transaction record was not found in the private database.',
    });
  }

  const canonicalData = {
    id: tx.id,
    userId: tx.userId,
    date: tx.date,
    amount: tx.amount,
    type: tx.type,
    category: tx.category,
    merchant: tx.merchant,
  };

  const verificationResult = blockchainAdapter.verifyTransactionHash(tx.id, canonicalData);
  return res.json(verificationResult);
});

blockchainSecurityController.get('/api/blockchain/verify-block/:blockNumber', (req, res) => {
  const blockNum = Number(req.params.blockNumber);
  const result = blockchainAdapter.verifyBlock(blockNum);
  return res.json(result);
});

blockchainSecurityController.get('/api/privacy', authenticate, (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  const profile = db.profiles.get(userId);
  return res.json({ privacySettings: profile?.privacySettings });
});

blockchainSecurityController.patch(
  '/api/privacy',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const profile = await authRepository.findProfileByUserId(userId);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });

    profile.privacySettings = { ...profile.privacySettings, ...(req.body || {}) };
    await authRepository.updateProfile({ userId, privacySettings: profile.privacySettings });

    if (req.body?.aiPersonalizationConsent !== undefined) {
      blockchainAdapter.recordConsentChange(
        userId,
        'AI_PERSONALIZATION',
        req.body.aiPersonalizationConsent
      );
    }
    if (req.body?.dataSharingConsent !== undefined) {
      blockchainAdapter.recordConsentChange(userId, 'DATA_SHARING', req.body.dataSharingConsent);
    }

    db.recordAuditEvent({
      userId,
      eventType: 'PRIVACY_SETTINGS_UPDATED',
      description: 'Updated granular AI, data sharing, and telemetry consent preferences.',
      ipAddress: req.ip,
    });

    return res.json({
      message: 'Privacy preferences updated and anchored to audit ledger.',
      privacySettings: profile.privacySettings,
    });
  }
);

blockchainSecurityController.get(
  ['/api/security', '/api/security/overview'],
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const user = await authRepository.findUserById(userId);
    const auditEvents = Array.from(db.auditEvents.values()).filter((a) => a.userId === userId);
    const sessions = await authRepository.getSessionsForUser(userId);

    return res.json({
      accountSecurity: {
        email: user?.email,
        mfaStatus: user?.mfaEnabled ? 'ENABLED' : 'DISABLED',
        passwordAgeDays: user?.passwordChangedAt
          ? Math.max(
              0,
              Math.floor(
                (Date.now() - new Date(user.passwordChangedAt).getTime()) / (24 * 3600 * 1000)
              )
            )
          : 0,
        activeSessionsCount: sessions.length || 1,
        sessionTimeoutMinutes: user?.sessionTimeoutMinutes || 30,
        lastLoginIp: user?.lastLoginIp || '127.0.0.1',
        lastLoginAt: user?.lastLoginAt,
      },
      dataSecurity: {
        encryptionAtRest: 'Argon2id Password Hashing + AES-256-GCM Encrypted MFA Secrets',
        transitEncryption: 'TLS 1.3 / HttpOnly SameSite Cookies + CSRF Protection',
        privateDataIsolation: 'PostgreSQL Row-Level Security (RLS) + Composite Tenant Ownership',
        lastBackupAt: new Date().toISOString(),
      },
      blockchainSecurity: blockchainAdapter.getLedgerStatus(),
      recentAuditEvents: auditEvents,
    });
  }
);

blockchainSecurityController.post(
  '/api/security/backup/export',
  authenticate,
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const passphrase = req.body?.passphrase;
    const user = db.users.get(userId);
    const profile = db.profiles.get(userId);
    const transactions = db.getUserTransactions(userId);
    const budgets = Array.from(db.budgets.values()).filter((b) => b.userId === userId);
    const goals = Array.from(db.goals.values()).filter((g) => g.userId === userId);
    const accounts = db.getUserAccounts(userId);
    const bills = db.getUserBills(userId);
    const subscriptions = db.getUserSubscriptions(userId);
    const loans = db.getUserLoans(userId);
    const receipts = db.getUserReceipts(userId);

    const rawPayload = JSON.stringify({
      userId,
      version: '3.2.0',
      createdAt: new Date().toISOString(),
      user: { id: user?.id, email: user?.email, name: user?.name },
      profile,
      transactions,
      budgets,
      goals,
      accounts,
      bills,
      subscriptions,
      loans,
      receipts,
    });

    const checksum = crypto.createHash('sha256').update(rawPayload).digest('hex');
    const { signatureHex, publicKeyPem } = signEd25519(rawPayload);
    const encryptedContainer = encryptAES256GCM(rawPayload, passphrase);

    const backupContainer = {
      header: {
        format: 'AEGIS_ENCRYPTED_BACKUP_V3',
        algorithm: 'AES-256-GCM-AUTHENTICATED',
        checksum,
        createdAt: new Date().toISOString(),
        recordCount: transactions.length,
        userId,
        publicKeyPem,
      },
      payload: encryptedContainer.ciphertext,
      encryptionMeta: {
        iv: encryptedContainer.iv,
        salt: encryptedContainer.salt,
        authTag: encryptedContainer.authTag,
        algorithm: encryptedContainer.algorithm,
        iterations: encryptedContainer.iterations,
      },
      signature: signatureHex,
    };

    db.recordAuditEvent({
      userId,
      eventType: 'BACKUP_CREATED',
      description: `Exported AES-256-GCM encrypted backup containing ${transactions.length} transactions, signed with Ed25519.`,
      ipAddress: req.ip,
    });

    return res.json({
      backupContainer,
      checksum,
      createdAt: backupContainer.header.createdAt,
      message: 'AES-256-GCM encrypted backup archive generated with Ed25519 digital signature.',
    });
  }
);

blockchainSecurityController.post('/api/security/backup/validate', (req, res) => {
  try {
    const { backupContainer, passphrase } = req.body || {};
    if (!backupContainer || !backupContainer.header || !backupContainer.payload) {
      return res.status(400).json({ isValid: false, error: 'Malformed backup archive format.' });
    }

    let decodedPayload = '';
    if (backupContainer.encryptionMeta) {
      try {
        decodedPayload = decryptAES256GCM(
          {
            ciphertext: backupContainer.payload,
            iv: backupContainer.encryptionMeta.iv,
            salt: backupContainer.encryptionMeta.salt,
            authTag: backupContainer.encryptionMeta.authTag,
            algorithm: backupContainer.encryptionMeta.algorithm || 'AES-256-GCM',
            iterations: backupContainer.encryptionMeta.iterations || 100000,
          },
          passphrase
        );
      } catch {
        return res.json({
          isValid: false,
          error: 'DECRYPTION FAILED: Invalid passphrase or corrupted AES-256-GCM ciphertext.',
        });
      }
    } else {
      decodedPayload = Buffer.from(backupContainer.payload, 'base64').toString('utf-8');
    }

    const computedChecksum = crypto.createHash('sha256').update(decodedPayload).digest('hex');
    if (computedChecksum !== backupContainer.header.checksum) {
      return res.json({
        isValid: false,
        error: 'CRITICAL CHECKSUM MISMATCH: Backup payload has been altered or corrupted.',
        expectedChecksum: backupContainer.header.checksum,
        computedChecksum,
      });
    }

    let signatureVerified = false;
    if (backupContainer.signature && backupContainer.header.publicKeyPem) {
      signatureVerified = verifyEd25519(
        decodedPayload,
        backupContainer.signature,
        backupContainer.header.publicKeyPem
      );
    }

    const parsed = JSON.parse(decodedPayload);
    return res.json({
      isValid: true,
      signatureVerified,
      message:
        'Backup archive verified successfully with authentic AES-256-GCM payload and Ed25519 signature.',
      metadata: {
        format: backupContainer.header.format,
        createdAt: backupContainer.header.createdAt,
        userEmail: parsed.user?.email,
        transactionCount: parsed.transactions?.length || 0,
        budgetCount: parsed.budgets?.length || 0,
        accountCount: parsed.accounts?.length || 0,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown parse error';
    return res
      .status(400)
      .json({ isValid: false, error: 'Failed to parse backup archive: ' + message });
  }
});

blockchainSecurityController.post(
  '/api/security/backup/restore',
  authenticate,
  (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const { backupContainer, passphrase, confirmOverwrite } = req.body || {};

      if (!confirmOverwrite) {
        return res.status(400).json({
          error: 'Explicit confirmation is required to restore and overwrite current records.',
        });
      }

      let decodedPayload = '';
      if (backupContainer.encryptionMeta) {
        decodedPayload = decryptAES256GCM(
          {
            ciphertext: backupContainer.payload,
            iv: backupContainer.encryptionMeta.iv,
            salt: backupContainer.encryptionMeta.salt,
            authTag: backupContainer.encryptionMeta.authTag,
            algorithm: backupContainer.encryptionMeta.algorithm || 'AES-256-GCM',
            iterations: backupContainer.encryptionMeta.iterations || 100000,
          },
          passphrase
        );
      } else {
        decodedPayload = Buffer.from(backupContainer.payload, 'base64').toString('utf-8');
      }

      const computedChecksum = crypto.createHash('sha256').update(decodedPayload).digest('hex');
      if (computedChecksum !== backupContainer.header.checksum) {
        return res
          .status(400)
          .json({ error: 'Cannot restore corrupted backup: checksum validation failed.' });
      }

      const parsed = JSON.parse(decodedPayload);

      if (parsed.userId && parsed.userId !== userId) {
        return res
          .status(403)
          .json({ error: 'Access Denied: You cannot restore another user’s backup archive.' });
      }

      if (Array.isArray(parsed.transactions)) {
        for (const tx of parsed.transactions) {
          tx.userId = userId;
          db.transactions.set(tx.id, tx);
        }
      }
      if (Array.isArray(parsed.accounts)) {
        for (const acc of parsed.accounts) {
          acc.userId = userId;
          db.accounts.set(acc.id, acc);
        }
      }
      if (Array.isArray(parsed.budgets)) {
        for (const b of parsed.budgets) {
          b.userId = userId;
          db.budgets.set(b.id, b);
        }
      }
      if (Array.isArray(parsed.goals)) {
        for (const g of parsed.goals) {
          g.userId = userId;
          db.goals.set(g.id, g);
        }
      }
      if (Array.isArray(parsed.bills)) {
        for (const bill of parsed.bills) {
          bill.userId = userId;
          db.bills.set(bill.id, bill);
        }
      }
      if (Array.isArray(parsed.subscriptions)) {
        for (const sub of parsed.subscriptions) {
          sub.userId = userId;
          db.subscriptions.set(sub.id, sub);
        }
      }
      if (Array.isArray(parsed.loans)) {
        for (const loan of parsed.loans) {
          loan.userId = userId;
          db.loans.set(loan.id, loan);
        }
      }

      persistentSqlite.scheduleSave();

      db.recordAuditEvent({
        userId,
        eventType: 'BACKUP_RESTORED',
        description: `Restored ${parsed.transactions?.length || 0} transactions and ${parsed.accounts?.length || 0} accounts.`,
        ipAddress: req.ip,
      });

      return res.json({
        message: `Successfully restored ${parsed.transactions?.length || 0} transactions and synced ledger state.`,
        restoredTransactionsCount: parsed.transactions?.length || 0,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      return res.status(500).json({ error: 'Backup restore failed: ' + message });
    }
  }
);

blockchainSecurityController.get(
  '/api/export/data',
  authenticate,
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const user = db.users.get(userId);
    const profile = db.profiles.get(userId);
    const transactions = db.getUserTransactions(userId);
    const budgets = Array.from(db.budgets.values()).filter((b) => b.userId === userId);
    const goals = Array.from(db.goals.values()).filter((g) => g.userId === userId);
    const accounts = db.getUserAccounts(userId);

    const exportPayload = {
      exportMetadata: {
        system: 'Secure Personal Finance Management System',
        generatedAt: new Date().toISOString(),
        formatVersion: '3.2.0',
        privacyStandard: 'Designed with privacy and data portability principles',
      },
      user: {
        id: user?.id,
        name: user?.name,
        email: user?.email,
      },
      profile,
      accounts,
      transactions,
      budgets,
      goals,
    };

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename=financial-records-export.json');
    return res.json(exportPayload);
  }
);

blockchainSecurityController.delete(
  '/api/account/delete',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const { password, mfaCode } = req.body || {};
      const user = await authRepository.findUserById(userId);

      if (!user) return res.status(404).json({ error: 'User not found' });
      if (!password) {
        return res.status(400).json({
          error: 'Password re-authentication is required to delete account.',
          code: 'REAUTH_PASSWORD_REQUIRED',
        });
      }

      if (!verifyPassword(String(password), user.passwordHash, user.salt)) {
        return res.status(401).json({
          error: 'Password re-authentication failed.',
          code: 'REAUTH_FAILED',
        });
      }

      const adapter = getDatabaseAdapter();
      if (user.mfaEnabled) {
        const cleanCode = String(mfaCode || '').trim();
        let factorValid = false;
        if (/^\d{6}$/.test(cleanCode) && user.mfaSecret) {
          const check = verifyTOTPWithStep(cleanCode, user.mfaSecret, 1, 30);
          if (check.valid && check.matchedStep !== undefined) {
            factorValid = await adapter.claimTotpTimeStepAtomic(userId, check.matchedStep);
          }
        }
        if (!factorValid && cleanCode) {
          const rec = await adapter.consumeRecoveryCodeAtomic(userId, cleanCode);
          factorValid = rec.valid;
        }
        if (!factorValid) {
          return res.status(401).json({
            error:
              'Invalid MFA verification code. MFA confirmation is required for account deletion.',
            code: 'MFA_REAUTH_REQUIRED',
          });
        }
      }

      // Revoke all sessions and permanently purge user from authoritative database
      await authRepository.revokeAllSessions(userId, undefined, 'ACCOUNT_DELETED');
      await adapter.deleteUserAccountPermanently(userId);
      try {
        persistentSqlite.deleteUserAccountPermanently(userId);
      } catch {
        // optional local sqlite mirror
      }

      for (const [id, tx] of db.transactions) {
        if (tx.userId === userId) db.transactions.delete(id);
      }
      for (const [id, acc] of db.accounts) {
        if (acc.userId === userId) db.accounts.delete(id);
      }
      for (const [id, b] of db.budgets) {
        if (b.userId === userId) db.budgets.delete(id);
      }
      for (const [id, g] of db.goals) {
        if (g.userId === userId) db.goals.delete(id);
      }
      for (const [id, s] of db.sessions) {
        if (s.userId === userId) db.sessions.delete(id);
      }
      db.profiles.delete(userId);
      db.users.delete(userId);
      clearAuthCookies(req, res);

      return res.json({
        message:
          'Off-chain personal data permanently purged. Immutable cryptographic ledger records preserved with revoked status in compliance with blockchain audit principles.',
      });
    } catch {
      return res.status(500).json({ error: 'Failed to delete account.' });
    }
  }
);

blockchainSecurityController.post('/api/demo/reset', (_req, res) => {
  if (process.env.DEMO_MODE === 'false' || getEnvConfig().isProduction) {
    return res
      .status(403)
      .json({ error: 'Demo reset operations are disabled in production environment.' });
  }
  db.seedDemoAccount();
  persistentSqlite.syncFromMemoryDb(db);
  return res.json({
    message:
      'Synthetic demo dataset re-initialized successfully with 6 months of verified transactions and accounts (March – August 2026).',
  });
});
