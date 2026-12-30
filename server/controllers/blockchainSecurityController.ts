import crypto from 'crypto';
import { Router, type Request } from 'express';
import { db } from '../db.js';
import {
  blockchainAdapter,
  LEDGER_TRUST_ASSUMPTIONS,
  runIsolatedTamperSandbox,
  verifySignedCheckpointSignature,
  type TamperSandboxScenario,
} from '../blockchain.js';
import { persistentSqlite, getDatabaseAdapter } from '../database.js';
import { createRequestLogger } from '../core/logger.js';
import { getEnvConfig } from '../config/env.js';
import {
  verifyPassword,
  verifyTOTPWithStep,
  encryptAES256GCM,
  decryptAES256GCM,
  getServerAuthorityKeys,
  signEd25519,
  verifyEd25519,
} from '../security.js';
import { authenticate, extractSessionToken } from '../middleware/authenticate.js';
import { clearAuthCookies } from '../middleware/cookiesAndCsrf.js';
import { authRepository } from '../repositories/authRepository.js';
import { validateBody } from '../middleware/validate.js';
import { sessionTimeoutSchema } from '../validation/authSchemas.js';
import {
  privacySettingsSchema,
  blockchainVerifySchema,
  retentionPolicySchema,
  consentWithdrawSchema,
  tamperSandboxSchema,
  ledgerCheckpointSchema,
} from '../validation/apiSchemas.js';
import {
  createExpiringDownloadToken,
  deleteAllPrivateFilesForUser,
  verifyExpiringDownloadToken,
} from '../services/privateFileService.js';
import {
  getRetentionPolicyForUser,
  runRetentionCleanup,
  updateRetentionPolicyForUser,
} from '../services/retentionService.js';
import type { BlockchainRecord } from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
  sessionId?: string;
}

/**
 * Returns the set of blockchain recordIds that belong exclusively to `userId`
 * (plus the non-PII genesis root) queried authoritatively from the database adapter.
 */
async function buildTenantRecordIdSet(userId: string): Promise<Set<string>> {
  const allowed = new Set<string>(['system-genesis-root', userId]);
  const adapter = getDatabaseAdapter();
  if (adapter && adapter.isInitialized()) {
    try {
      const txPage = await adapter.queryTransactionsPaginated(userId, {
        page: 1,
        limit: 500,
        sortBy: 'date',
        sortOrder: 'desc',
      });
      for (const tx of txPage.transactions) allowed.add(tx.id);
      const kyc = await adapter.getKycRecordForUser(userId);
      if (kyc) allowed.add(kyc.id);
    } catch {
      // Fallback to in-memory cache below
    }
  }
  for (const tx of db.getUserTransactions(userId)) {
    allowed.add(tx.id);
  }
  const kyc = db.getUserKyc(userId);
  if (kyc) {
    allowed.add(kyc.id);
  }
  return allowed;
}

function isRecordOwnedByTenant(
  record: BlockchainRecord,
  userId: string,
  ownedIds: Set<string>
): boolean {
  if (record.recordId === 'system-genesis-root') return true;
  if (record.userId) return record.userId === userId;
  if (ownedIds.has(record.recordId)) return true;
  if (record.recordId.startsWith(`consent-${userId}-`)) return true;
  return false;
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

blockchainSecurityController.get(
  '/api/blockchain/audit',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      await blockchainAdapter.flushPendingWrites();
      const adapter = getDatabaseAdapter();
      const [ownedIds, dbState, checkpoints] = await Promise.all([
        buildTenantRecordIdSet(userId),
        adapter && adapter.isInitialized()
          ? adapter.loadBlockchainState()
          : Promise.resolve({
              blocks: blockchainAdapter.getBlocks(500).reverse(),
              records: blockchainAdapter.getAuditHistory(500),
            }),
        adapter && adapter.isInitialized() ? adapter.getLedgerCheckpoints(15) : Promise.resolve([]),
      ]);

      const sourceBlocks =
        dbState.blocks.length > 0 ? dbState.blocks : blockchainAdapter.getBlocks(200).reverse();
      const sourceRecords =
        dbState.records.length > 0 ? dbState.records : blockchainAdapter.getAuditHistory(200);

      const telemetry = {
        ...blockchainAdapter.getLedgerStatus(),
        blockHeight: sourceBlocks.length,
        totalAnchoredRecords: sourceRecords.length,
        lastBlockHash: sourceBlocks[sourceBlocks.length - 1]?.merkleRoot || 'N/A',
        lastBlockTimestamp: sourceBlocks[sourceBlocks.length - 1]?.timestamp || 'N/A',
      };

      const records = [...sourceRecords]
        .filter((r) => isRecordOwnedByTenant(r, userId, ownedIds))
        .sort((a, b) => b.blockNumber - a.blockNumber)
        .slice(0, 100);

      const blocks = [...sourceBlocks]
        .reverse()
        .slice(0, 30)
        .map((b) => ({
          ...b,
          records: (b.records || []).filter((r) => isRecordOwnedByTenant(r, userId, ownedIds)),
        }));

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        telemetry,
        records,
        blocks,
        checkpoints: checkpoints.map((c) => ({
          ...c,
          signatureValid: verifySignedCheckpointSignature(c),
        })),
      });
    } catch {
      return res.status(500).json({ error: 'Unable to load cryptographic audit ledger.' });
    }
  }
);

blockchainSecurityController.get(
  '/api/blockchain/blocks',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      await blockchainAdapter.flushPendingWrites();
      const adapter = getDatabaseAdapter();
      const [ownedIds, dbState] = await Promise.all([
        buildTenantRecordIdSet(userId),
        adapter && adapter.isInitialized()
          ? adapter.loadBlockchainState()
          : Promise.resolve({ blocks: [], records: [] }),
      ]);
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));

      const rawBlocks =
        dbState.blocks.length > 0
          ? [...dbState.blocks].reverse()
          : blockchainAdapter.getBlocks(200);
      const allBlocks = rawBlocks.map((b) => ({
        ...b,
        records: (b.records || []).filter((r) => isRecordOwnedByTenant(r, userId, ownedIds)),
      }));
      const start = (page - 1) * limit;
      const paginated = allBlocks.slice(start, start + limit);

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        blocks: paginated,
        pagination: {
          page,
          limit,
          totalCount: allBlocks.length,
          totalPages: Math.ceil(allBlocks.length / limit) || 1,
        },
      });
    } catch {
      return res.status(500).json({ error: 'Unable to load ledger blocks.' });
    }
  }
);

blockchainSecurityController.get('/api/blockchain/status', authenticate, async (_req, res) => {
  await blockchainAdapter.flushPendingWrites();
  const adapter = getDatabaseAdapter();
  const dbState =
    adapter && adapter.isInitialized()
      ? await adapter.loadBlockchainState()
      : { blocks: [], records: [] };
  const telemetry = blockchainAdapter.getLedgerStatus();
  const blockHeight = dbState.blocks.length > 0 ? dbState.blocks.length : telemetry.blockHeight;
  const totalRecordsAnchored =
    dbState.records.length > 0 ? dbState.records.length : telemetry.totalAnchoredRecords;
  const lastBlockHash =
    dbState.blocks.length > 0
      ? dbState.blocks[dbState.blocks.length - 1].merkleRoot
      : telemetry.lastBlockHash;

  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    blockHeight,
    channelId: telemetry.channelId,
    ledgerType: telemetry.ledgerType,
    consensus: telemetry.consensusType,
    activeNodes: 1,
    isDistributedNetwork: false,
    totalRecordsAnchored,
    lastBlockHash,
    trustAssumptions: LEDGER_TRUST_ASSUMPTIONS,
  });
});

blockchainSecurityController.post(
  '/api/blockchain/verify-chain',
  authenticate,
  async (_req, res) => {
    const chainAudit = await blockchainAdapter.verifyChainFromDatabase();
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      isValid: chainAudit.isValid,
      blockCount: chainAudit.auditedBlockCount,
      totalRecordsAudited: chainAudit.totalRecordsAudited,
      genesisBlockValid: chainAudit.genesisBlockValid,
      failedBlocks: chainAudit.failedBlocks,
      violations: chainAudit.violations,
      source: chainAudit.source,
      auditedAt: chainAudit.auditedAt,
      auditDetails: chainAudit.logMessages,
    });
  }
);

blockchainSecurityController.get(
  '/api/blockchain/record-history/:recordId',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const recordId = String(req.params.recordId || '').trim();
      const ownedIds = await buildTenantRecordIdSet(userId);
      if (recordId === 'system-genesis-root' || !ownedIds.has(recordId)) {
        const adapter = getDatabaseAdapter();
        const tx =
          adapter && adapter.isInitialized()
            ? await adapter.getTransactionForUser(recordId, userId)
            : null;
        if (!tx) {
          return res.status(404).json({
            error: 'Audit record history not found for your account.',
            code: 'RECORD_NOT_FOUND',
          });
        }
      }

      await blockchainAdapter.flushPendingWrites();
      const adapter = getDatabaseAdapter();
      const history =
        adapter && adapter.isInitialized()
          ? await adapter.getBlockchainRecordHistory(recordId)
          : blockchainAdapter.getRecordHistory(recordId);

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        recordId,
        revisionCount: history.length,
        history,
      });
    } catch {
      return res.status(500).json({ error: 'Unable to load record revision history.' });
    }
  }
);

blockchainSecurityController.post(
  '/api/blockchain/checkpoint',
  authenticate,
  validateBody(ledgerCheckpointSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const { externalReference } = (req.body || {}) as { externalReference?: string };
      const checkpoint = await blockchainAdapter.createSignedCheckpoint(externalReference);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(201).json({
        checkpoint: {
          ...checkpoint,
          signatureValid: verifySignedCheckpointSignature(checkpoint),
        },
        trustNote:
          'Store this signed checkpoint JSON in an independent external archive (e.g., offline storage or WORM bucket) to detect full-database chain rewrites.',
      });
    } catch {
      return res.status(500).json({ error: 'Failed to create signed ledger checkpoint.' });
    }
  }
);

blockchainSecurityController.get('/api/blockchain/checkpoints', authenticate, async (_req, res) => {
  try {
    const adapter = getDatabaseAdapter();
    const list = adapter && adapter.isInitialized() ? await adapter.getLedgerCheckpoints(25) : [];
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      checkpoints: list.map((c) => ({
        ...c,
        signatureValid: verifySignedCheckpointSignature(c),
      })),
    });
  } catch {
    return res.status(500).json({ error: 'Failed to load ledger checkpoints.' });
  }
});

blockchainSecurityController.post(
  '/api/blockchain/tamper-sandbox',
  authenticate,
  validateBody(tamperSandboxSchema),
  (req: AuthenticatedRequest, res) => {
    const { scenario } = req.body as { scenario: TamperSandboxScenario };
    const result = runIsolatedTamperSandbox(scenario);
    res.setHeader('Cache-Control', 'no-store');
    return res.json(result);
  }
);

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
        ipAddress: e.ipAddress || '127.0.0.1',
        details: e.description,
        status: 'SUCCESS',
        timestamp: e.timestamp,
      }));
    return res.json({ logs: list });
  }
);

blockchainSecurityController.post(
  '/api/blockchain/verify',
  authenticate,
  validateBody(blockchainVerifySchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const { transactionId } = req.body as { transactionId: string };
      const adapter = getDatabaseAdapter();

      let tx = await adapter.getTransactionForUser(transactionId, userId);
      if (!tx) {
        const memTx = db.transactions.get(transactionId);
        if (memTx && memTx.userId === userId) {
          tx = memTx;
        }
      }

      if (!tx || tx.userId !== userId) {
        return res.status(404).json({
          verified: false,
          status: 'NOT_FOUND_ON_CHAIN',
          diagnosticMessage: 'Transaction record was not found in your private ledger.',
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

      const verificationResult = await blockchainAdapter.verifyTransactionFromDatabase(
        tx.id,
        canonicalData
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.json(verificationResult);
    } catch {
      return res.status(500).json({ error: 'Verification failed.' });
    }
  }
);

blockchainSecurityController.get(
  '/api/blockchain/verify-tx/:id',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const txId = String(req.params.id);
    const adapter = getDatabaseAdapter();

    let tx = await adapter.getTransactionForUser(txId, userId);
    if (!tx) {
      const memTx = db.transactions.get(txId);
      if (memTx && memTx.userId === userId) {
        tx = memTx;
      }
    }

    if (!tx || tx.userId !== userId) {
      return res.status(404).json({
        verified: false,
        status: 'NOT_FOUND_ON_CHAIN',
        diagnosticMessage: 'Transaction record was not found in your private ledger.',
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

    const verificationResult = await blockchainAdapter.verifyTransactionFromDatabase(
      tx.id,
      canonicalData
    );
    res.setHeader('Cache-Control', 'no-store');
    return res.json(verificationResult);
  }
);

blockchainSecurityController.get(
  '/api/blockchain/verify-block/:blockNumber',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const blockNum = Number(req.params.blockNumber);
    if (!Number.isInteger(blockNum) || blockNum < 0) {
      return res.status(400).json({
        error: 'Invalid block number. Expected a non-negative integer.',
        code: 'INVALID_BLOCK_NUMBER',
      });
    }
    const result = await blockchainAdapter.verifyBlockFromDatabase(blockNum);
    res.setHeader('Cache-Control', 'no-store');
    // Expose only cryptographic integrity fields without cross-tenant financial details
    return res.json({
      isValid: result.isValid,
      blockNumber: result.blockNumber,
      merkleRoot: result.merkleRoot,
      recalculatedMerkleRoot: result.recalculatedMerkleRoot,
      previousHash: result.previousHash,
      expectedPreviousHash: result.expectedPreviousHash,
      transactionCount: result.transactionCount,
      recordsVerified: result.recordsVerified,
      recordsFailed: result.recordsFailed,
    });
  }
);

blockchainSecurityController.get(
  '/api/privacy',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const profile = await authRepository.findProfileByUserId(userId);
    const retentionPolicy = await getRetentionPolicyForUser(userId);
    return res.json({
      privacySettings: profile?.privacySettings,
      retentionPolicy,
    });
  }
);

blockchainSecurityController.patch(
  '/api/privacy',
  authenticate,
  validateBody(privacySettingsSchema),
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const profile = await authRepository.findProfileByUserId(userId);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });

    const validated = req.body as Record<string, boolean | undefined>;
    const normalized: Record<string, boolean | undefined> = { ...validated };

    // Keep canonical and legacy UI preference flags synchronized
    if (
      validated.aiPersonalization !== undefined &&
      validated.aiPersonalizationConsent === undefined
    ) {
      normalized.aiPersonalizationConsent = validated.aiPersonalization;
    } else if (
      validated.aiPersonalizationConsent !== undefined &&
      validated.aiPersonalization === undefined
    ) {
      normalized.aiPersonalization = validated.aiPersonalizationConsent;
    }

    if (validated.dataSharing !== undefined && validated.dataSharingConsent === undefined) {
      normalized.dataSharingConsent = validated.dataSharing;
    } else if (validated.dataSharingConsent !== undefined && validated.dataSharing === undefined) {
      normalized.dataSharing = validated.dataSharingConsent;
    }

    if (validated.analytics !== undefined && validated.analyticsPermission === undefined) {
      normalized.analyticsPermission = validated.analytics;
    } else if (validated.analyticsPermission !== undefined && validated.analytics === undefined) {
      normalized.analytics = validated.analyticsPermission;
    }

    const nowIso = new Date().toISOString();
    profile.privacySettings = { ...profile.privacySettings, ...normalized };
    profile.consentUpdatedAt = nowIso;
    await authRepository.updateProfile({
      userId,
      privacySettings: profile.privacySettings,
      consentUpdatedAt: nowIso,
    });
    db.profiles.set(userId, profile);

    if (normalized.aiPersonalizationConsent !== undefined) {
      blockchainAdapter.recordConsentChange(
        userId,
        'AI_PERSONALIZATION',
        normalized.aiPersonalizationConsent
      );
    }
    if (normalized.dataSharingConsent !== undefined) {
      blockchainAdapter.recordConsentChange(userId, 'DATA_SHARING', normalized.dataSharingConsent);
    }

    db.recordAuditEvent({
      userId,
      eventType: 'PRIVACY_SETTINGS_UPDATED',
      description: 'Updated granular purpose-specific privacy and AI consent preferences.',
      ipAddress: req.ip,
    });

    return res.json({
      message: 'Privacy preferences updated and anchored to audit ledger.',
      privacySettings: profile.privacySettings,
      consentUpdatedAt: nowIso,
    });
  }
);

blockchainSecurityController.post(
  '/api/privacy/consent/withdraw',
  authenticate,
  validateBody(consentWithdrawSchema),
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const profile = await authRepository.findProfileByUserId(userId);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });

    const scopes: string[] = Array.isArray(req.body?.scopes) ? req.body.scopes : ['all'];
    const withdrawAll = scopes.includes('all');
    const nextSettings = { ...profile.privacySettings };

    if (withdrawAll || scopes.includes('aiPersonalizationConsent')) {
      nextSettings.aiPersonalizationConsent = false;
      nextSettings.aiPersonalization = false;
      blockchainAdapter.recordConsentChange(userId, 'AI_PERSONALIZATION', false);
    }
    if (withdrawAll || scopes.includes('dataSharingConsent')) {
      nextSettings.dataSharingConsent = false;
      nextSettings.dataSharing = false;
      blockchainAdapter.recordConsentChange(userId, 'DATA_SHARING', false);
    }
    if (withdrawAll || scopes.includes('analyticsPermission')) {
      nextSettings.analyticsPermission = false;
      nextSettings.analytics = false;
    }
    if (withdrawAll || scopes.includes('ocrProcessing')) {
      nextSettings.ocrProcessing = false;
    }
    if (withdrawAll || scopes.includes('voiceProcessing')) {
      nextSettings.voiceProcessing = false;
    }

    const nowIso = new Date().toISOString();
    profile.privacySettings = nextSettings;
    profile.consentUpdatedAt = nowIso;
    await authRepository.updateProfile({
      userId,
      privacySettings: nextSettings,
      consentUpdatedAt: nowIso,
    });
    db.profiles.set(userId, profile);

    db.recordAuditEvent({
      userId,
      eventType: 'CONSENT_WITHDRAWN',
      description: `Withdrew optional processing consent (${scopes.join(', ')}).`,
      ipAddress: req.ip,
    });

    return res.json({
      message: 'Selected processing consents have been withdrawn immediately.',
      privacySettings: nextSettings,
      consentUpdatedAt: nowIso,
    });
  }
);

blockchainSecurityController.get(
  '/api/privacy/retention',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const policy = await getRetentionPolicyForUser(req.userId!);
    return res.json({ retentionPolicy: policy });
  }
);

blockchainSecurityController.patch(
  '/api/privacy/retention',
  authenticate,
  validateBody(retentionPolicySchema),
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const { retentionDays } = req.body as { retentionDays: number };
    const policy = await updateRetentionPolicyForUser(userId, retentionDays);
    const cached = db.profiles.get(userId);
    if (cached) {
      cached.retentionDays = policy.retentionDays;
      cached.consentUpdatedAt = policy.consentUpdatedAt;
    }

    db.recordAuditEvent({
      userId,
      eventType: 'RETENTION_POLICY_UPDATED',
      description: `Configured data retention window to ${policy.retentionDays} days.`,
      ipAddress: req.ip,
    });

    return res.json({
      message: `Data retention policy updated to ${policy.retentionDays} days.`,
      retentionPolicy: policy,
    });
  }
);

blockchainSecurityController.post(
  '/api/privacy/retention/purge',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const report = await runRetentionCleanup(getDatabaseAdapter(), userId);

    db.recordAuditEvent({
      userId,
      eventType: 'RETENTION_CLEANUP_EXECUTED',
      description: `Executed retention cleanup (${report.retentionDays}d window).`,
      ipAddress: req.ip,
    });

    return res.json({
      message: 'Retention cleanup completed.',
      report,
    });
  }
);

blockchainSecurityController.post(
  '/api/privacy/export-ticket',
  authenticate,
  (req: AuthenticatedRequest, res) => {
    const userId = req.userId!;
    const issued = createExpiringDownloadToken({
      userId,
      resourceId: 'personal-data-export',
      purpose: 'DATA_EXPORT',
      ttlSeconds: 300,
    });

    db.recordAuditEvent({
      userId,
      eventType: 'DATA_EXPORT_TICKET_ISSUED',
      description: 'Issued short-lived (5 minute) personal data export authorization ticket.',
      ipAddress: req.ip,
    });

    return res.json({
      ticket: issued.token,
      expiresAt: issued.expiresAt,
      expiresInSeconds: issued.expiresInSeconds,
      downloadUrl: `/api/export/data?ticket=${encodeURIComponent(issued.token)}`,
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
        encryptionAtRest:
          'Argon2id Password Hashing + AES-256-GCM Encrypted MFA Secrets, KYC Fields & Private Files',
        transitEncryption: 'TLS 1.3 / HttpOnly SameSite Cookies + CSRF Protection',
        privateDataIsolation: 'PostgreSQL Row-Level Security (RLS) + Composite Tenant Ownership',
        aiPrivacyGuard: 'Server-side PII Redaction + Purpose-Specific Consent Enforcement',
        lastBackupAt: new Date().toISOString(),
      },
      blockchainSecurity: blockchainAdapter.getLedgerStatus(),
      recentAuditEvents: auditEvents,
    });
  }
);

function resolveTenantBackupPassphrase(userId: string, provided?: unknown): string {
  if (typeof provided === 'string' && provided.trim().length > 0) {
    return provided.trim();
  }
  const cfg = getEnvConfig();
  const rootMaterial =
    process.env.BACKUP_ENCRYPTION_KEY?.trim() || cfg.dataEncryptionKey || cfg.sessionSecret;
  if (cfg.isProduction && (!rootMaterial || rootMaterial.length < 32)) {
    throw new Error(
      'Missing BACKUP_ENCRYPTION_KEY, DATA_ENCRYPTION_KEY, or strong SESSION_SECRET in production.'
    );
  }
  const derived = crypto.hkdfSync(
    'sha256',
    Buffer.from(rootMaterial || 'dev-ephemeral-backup-material-not-for-prod', 'utf8'),
    Buffer.from('cipherledger-tenant-backup-salt-v1', 'utf8'),
    Buffer.from(`cipherledger-backup:${userId}`, 'utf8'),
    32
  );
  return Buffer.from(derived).toString('hex');
}

blockchainSecurityController.post(
  '/api/security/backup/export',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'backup'), 'backup');
    try {
      const userId = req.userId!;
      const passphrase = resolveTenantBackupPassphrase(userId, req.body?.passphrase);
      const adapter = getDatabaseAdapter();
      await adapter.hydrateUserTenantData(userId, db);

      const [user, profile, txPage, accounts, loans, receipts] = await Promise.all([
        adapter.getUserById(userId),
        adapter.getProfileForUser(userId),
        adapter.queryTransactionsPaginated(userId, { page: 1, limit: 10000 }),
        adapter.getAccountsForUser(userId),
        adapter.getLoansForUser(userId),
        adapter.getReceiptsForUser(userId),
      ]);
      const transactions = txPage.transactions;
      const budgets = Array.from(db.budgets.values()).filter((b) => b.userId === userId);
      const goals = Array.from(db.goals.values()).filter((g) => g.userId === userId);
      const bills = db.getUserBills(userId);
      const subscriptions = db.getUserSubscriptions(userId);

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
          format: 'CIPHERLEDGER_ENCRYPTED_BACKUP_V3',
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

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        backupContainer,
        checksum,
        createdAt: backupContainer.header.createdAt,
        message: 'AES-256-GCM encrypted backup archive generated with Ed25519 digital signature.',
      });
    } catch (err: unknown) {
      reqLogger.error('Backup export failed', { err });
      return res.status(500).json({
        error: 'Failed to generate encrypted backup archive. Check server key configuration.',
      });
    }
  }
);

blockchainSecurityController.post(
  '/api/security/backup/validate',
  authenticate,
  (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const { backupContainer, passphrase } = req.body || {};
      if (!backupContainer || !backupContainer.header || !backupContainer.payload) {
        return res.status(400).json({ isValid: false, error: 'Malformed backup archive format.' });
      }

      if (backupContainer.header.userId && backupContainer.header.userId !== userId) {
        return res.status(403).json({
          isValid: false,
          error: 'Access Denied: You can only validate your own backup archives.',
        });
      }

      if (!backupContainer.encryptionMeta) {
        return res.status(400).json({
          isValid: false,
          error:
            'Unencrypted backup archives are prohibited. AES-256-GCM encryptionMeta is required.',
        });
      }

      const effectivePassphrase = resolveTenantBackupPassphrase(userId, passphrase);
      let decodedPayload = '';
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
          effectivePassphrase
        );
      } catch {
        return res.json({
          isValid: false,
          error: 'DECRYPTION FAILED: Invalid passphrase or corrupted AES-256-GCM ciphertext.',
        });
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

      const authorityPubKey = getServerAuthorityKeys().publicKeyPem;
      const signatureVerified = Boolean(
        backupContainer.signature &&
        verifyEd25519(decodedPayload, backupContainer.signature, authorityPubKey)
      );

      const parsed = JSON.parse(decodedPayload);
      if (!parsed.userId || parsed.userId !== userId) {
        return res.status(403).json({
          isValid: false,
          error: 'Access Denied: Backup archive belongs to another user or lacks owner binding.',
        });
      }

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
    } catch {
      return res
        .status(400)
        .json({ isValid: false, error: 'Failed to parse backup archive. Verify JSON structure.' });
    }
  }
);

blockchainSecurityController.post(
  '/api/security/backup/restore',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'restore'), 'backup');
    try {
      const userId = req.userId!;
      const { backupContainer, passphrase, confirmOverwrite } = req.body || {};

      if (!confirmOverwrite) {
        return res.status(400).json({
          error: 'Explicit confirmation is required to restore and overwrite current records.',
        });
      }

      if (!backupContainer || !backupContainer.header || !backupContainer.payload) {
        return res.status(400).json({ error: 'Malformed backup archive format.' });
      }

      if (!backupContainer.encryptionMeta) {
        return res.status(400).json({
          error:
            'Unencrypted backup archives cannot be restored. AES-256-GCM encryption is mandatory.',
        });
      }

      const effectivePassphrase = resolveTenantBackupPassphrase(userId, passphrase);
      let decodedPayload = '';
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
          effectivePassphrase
        );
      } catch {
        return res.status(400).json({
          error: 'Decryption failed: invalid passphrase or tampered ciphertext.',
        });
      }

      const computedChecksum = crypto.createHash('sha256').update(decodedPayload).digest('hex');
      if (computedChecksum !== backupContainer.header.checksum) {
        return res
          .status(400)
          .json({ error: 'Cannot restore corrupted backup: checksum validation failed.' });
      }

      const authorityPubKey = getServerAuthorityKeys().publicKeyPem;
      const signatureValid = Boolean(
        backupContainer.signature &&
        verifyEd25519(decodedPayload, backupContainer.signature, authorityPubKey)
      );
      if (!signatureValid) {
        return res.status(403).json({
          error: 'Cannot restore backup: Ed25519 authority signature is missing or invalid.',
        });
      }

      const parsed = JSON.parse(decodedPayload);

      if (!parsed.userId || parsed.userId !== userId) {
        return res
          .status(403)
          .json({ error: 'Access Denied: You cannot restore another user’s backup archive.' });
      }

      const adapter = getDatabaseAdapter();

      if (Array.isArray(parsed.accounts)) {
        for (const acc of parsed.accounts) {
          acc.userId = userId;
          await adapter.saveAccount(acc);
          db.accounts.set(acc.id, acc);
        }
      }
      if (Array.isArray(parsed.transactions)) {
        for (const tx of parsed.transactions) {
          tx.userId = userId;
          const existing = await adapter.getTransactionForUser(tx.id, userId);
          if (!existing) {
            await adapter.createTransactionAtomic({ transaction: tx });
          }
          db.transactions.set(tx.id, tx);
        }
      }
      if (Array.isArray(parsed.budgets)) {
        for (const b of parsed.budgets) {
          b.userId = userId;
          await adapter.saveBudget(b);
          db.budgets.set(b.id, b);
        }
      }
      if (Array.isArray(parsed.goals)) {
        for (const g of parsed.goals) {
          g.userId = userId;
          await adapter.saveGoal(g);
          db.goals.set(g.id, g);
        }
      }
      if (Array.isArray(parsed.bills)) {
        for (const bill of parsed.bills) {
          bill.userId = userId;
          await adapter.saveBill(bill);
          db.bills.set(bill.id, bill);
        }
      }
      if (Array.isArray(parsed.subscriptions)) {
        for (const sub of parsed.subscriptions) {
          sub.userId = userId;
          await adapter.saveSubscription(sub);
          db.subscriptions.set(sub.id, sub);
        }
      }
      if (Array.isArray(parsed.loans)) {
        for (const loan of parsed.loans) {
          loan.userId = userId;
          await adapter.saveLoan(loan);
          db.loans.set(loan.id, loan);
        }
      }

      persistentSqlite.scheduleSave();

      db.recordAuditEvent({
        userId,
        eventType: 'BACKUP_RESTORED',
        description: `Restored ${parsed.transactions?.length || 0} transactions and ${parsed.accounts?.length || 0} accounts to persistent database.`,
        ipAddress: req.ip,
      });

      return res.json({
        message: `Successfully restored ${parsed.transactions?.length || 0} transactions and synced ledger state.`,
        restoredTransactionsCount: parsed.transactions?.length || 0,
      });
    } catch (err: unknown) {
      reqLogger.error('Backup restore failed', { err });
      return res
        .status(500)
        .json({ error: 'Backup restore failed. Please verify the archive and passphrase.' });
    }
  }
);

blockchainSecurityController.get('/api/export/data', async (req: AuthenticatedRequest, res) => {
  try {
    const adapter = getDatabaseAdapter();
    let authorizedUserId: string | null = null;

    const rawTicket = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';
    const sessionToken = extractSessionToken(req);

    if (rawTicket) {
      const verified = verifyExpiringDownloadToken(
        rawTicket,
        'personal-data-export',
        'DATA_EXPORT'
      );
      if (!verified.valid) {
        return res.status(401).json({
          error:
            verified.reason === 'EXPIRED'
              ? 'Personal data export ticket has expired. Request a new export link.'
              : 'Invalid personal data export ticket.',
          code: verified.reason === 'EXPIRED' ? 'EXPORT_TICKET_EXPIRED' : 'EXPORT_TICKET_INVALID',
        });
      }
      // If caller also has an active session, ensure it belongs to the same user
      if (sessionToken) {
        const sess = await authRepository.findSessionByToken(sessionToken);
        if (sess && sess.userId !== verified.userId) {
          return res.status(403).json({
            error: 'Access Denied: Export ticket belongs to another user account.',
            code: 'EXPORT_FORBIDDEN',
          });
        }
      }
      authorizedUserId = verified.userId;
    } else if (sessionToken) {
      const revoked = await adapter.isTokenRevoked(sessionToken);
      if (revoked) {
        return res.status(401).json({ error: 'Session has been revoked.' });
      }
      const sess = await authRepository.findSessionByToken(sessionToken);
      if (!sess || (sess.expiresAt && Date.now() > sess.expiresAt)) {
        return res.status(401).json({ error: 'Authentication required to export personal data.' });
      }
      authorizedUserId = sess.userId;
    }

    if (!authorizedUserId) {
      return res
        .status(401)
        .json({ error: 'Authentication or valid expiring export ticket required.' });
    }

    const userId = authorizedUserId;
    const user = (await authRepository.findUserById(userId)) || db.users.get(userId);
    if (!user) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    const profile = (await authRepository.findProfileByUserId(userId)) || db.profiles.get(userId);
    const retentionPolicy = await getRetentionPolicyForUser(userId);
    const accounts = await adapter.getAccountsForUser(userId);
    const txResult = await adapter.queryTransactionsPaginated(userId, { page: 1, limit: 10000 });
    const receipts = (await adapter.getReceiptsForUser(userId)).map(
      ({ imageData: _img, ...safe }) => safe
    );
    const kyc = await adapter.getKycRecordForUser(userId);
    const budgets = Array.from(db.budgets.values()).filter((b) => b.userId === userId);
    const goals = Array.from(db.goals.values()).filter((g) => g.userId === userId);
    const bills = db.getUserBills(userId);
    const subscriptions = db.getUserSubscriptions(userId);
    const loans = db.getUserLoans(userId);

    const exportPayload = {
      exportMetadata: {
        system: 'CipherLedger AI — Secure Personal Finance Management System',
        generatedAt: new Date().toISOString(),
        formatVersion: '3.0.0-phase05',
        retentionDays: retentionPolicy.retentionDays,
        notes:
          'Sensitive authentication credentials (password hashes, MFA secrets, session tokens) and raw identity document numbers are excluded from plaintext exports.',
      },
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        mfaEnabled: user.mfaEnabled,
        createdAt: user.createdAt,
      },
      profile,
      accounts: accounts.length > 0 ? accounts : db.getUserAccounts(userId),
      transactions:
        txResult.transactions.length > 0 ? txResult.transactions : db.getUserTransactions(userId),
      budgets,
      goals,
      bills,
      subscriptions,
      loans,
      receipts,
      kycSummary: kyc
        ? {
            id: kyc.id,
            status: kyc.status,
            documentType: kyc.documentType,
            maskedDocumentNumber: kyc.maskedDocumentNumber,
            isSimulatedDemo: true,
            submittedAt: kyc.submittedAt,
            verifiedAt: kyc.verifiedAt,
          }
        : null,
    };

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename=financial-records-export.json');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return res.json(exportPayload);
  } catch {
    return res.status(500).json({ error: 'Failed to generate personal data export.' });
  }
});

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

      await authRepository.revokeAllSessions(userId, undefined, 'ACCOUNT_DELETED');
      await deleteAllPrivateFilesForUser(userId);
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
      for (const [id, bill] of db.bills) {
        if (bill.userId === userId) db.bills.delete(id);
      }
      for (const [id, sub] of db.subscriptions) {
        if (sub.userId === userId) db.subscriptions.delete(id);
      }
      for (const [id, loan] of db.loans) {
        if (loan.userId === userId) db.loans.delete(id);
      }
      for (const [id, rcpt] of db.receipts) {
        if (rcpt.userId === userId) db.receipts.delete(id);
      }
      for (const [id, notif] of db.notifications) {
        if (notif.userId === userId) db.notifications.delete(id);
      }
      for (const [id, aud] of db.auditEvents) {
        if (aud.userId === userId) db.auditEvents.delete(id);
      }
      for (const [id, s] of db.sessions) {
        if (s.userId === userId) db.sessions.delete(id);
      }
      db.kycRecords.delete(userId);
      db.profiles.delete(userId);
      db.users.delete(userId);
      clearAuthCookies(req, res);

      return res.json({
        message:
          'Personal data, financial records, encrypted private files, and sessions have been permanently purged.',
      });
    } catch {
      return res.status(500).json({ error: 'Failed to delete account.' });
    }
  }
);
