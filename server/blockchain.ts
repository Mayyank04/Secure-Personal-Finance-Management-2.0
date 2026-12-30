import crypto from 'crypto';
import type { BlockchainBlock, BlockchainRecord, LedgerCheckpoint } from './types.js';
import {
  calculateTransactionHash,
  canonicalSerialize,
  computeBlockMerkleRoot,
  createCanonicalTransactionPayload,
  isValidSha256Hex,
  type CanonicalTransactionInput,
} from './canonicalHash.js';
import { getDatabaseAdapter } from './db/index.js';
import { getEnvConfig } from './config/env.js';

export const GENESIS_PREVIOUS_HASH =
  '0000000000000000000000000000000000000000000000000000000000000000';
export const GENESIS_SEED_STRING = 'GENESIS_BLOCK_INITIALIZATION_ROOT_AEGIS_V4';
export const EXPECTED_GENESIS_HASH = crypto
  .createHash('sha256')
  .update(GENESIS_SEED_STRING, 'utf8')
  .digest('hex');

export interface VerificationResult {
  verified: boolean;
  recordId: string;
  recalculatedHash: string;
  blockchainHash: string;
  blockNumber: number;
  channelId: string;
  mspId: string;
  timestamp: string;
  status: 'VERIFIED' | 'MISMATCH_DETECTED' | 'NOT_FOUND_ON_CHAIN';
  diagnosticMessage: string;
  canonicalPayload?: string;
  revisionCount?: number;
  latestRevisionNumber?: number;
  revisionHistory?: Array<{
    id: string;
    blockNumber: number;
    eventType: BlockchainRecord['eventType'];
    revisionNumber: number;
    sha256Hash: string;
    previousRecordHash?: string;
    supersedesRecordId?: string;
    correctionReason?: string;
    timestamp: string;
  }>;
  tamperDetails?: {
    isTampered: boolean;
    differencesFound?: string[];
  };
}

export interface BlockVerificationResult {
  isValid: boolean;
  blockNumber: number;
  merkleRoot: string;
  recalculatedMerkleRoot: string;
  previousHash: string;
  expectedPreviousHash: string;
  transactionCount: number;
  recordsVerified: number;
  recordsFailed: number;
  details: string[];
}

export interface ChainVerificationResult {
  isValid: boolean;
  auditedBlockCount: number;
  totalRecordsAudited: number;
  genesisBlockValid: boolean;
  failedBlocks: number[];
  violations: string[];
  logMessages: string[];
  source: 'DATABASE' | 'IN_MEMORY';
  auditedAt: string;
}

export type TamperSandboxScenario =
  | 'MODIFIED_AMOUNT'
  | 'MISSING_BLOCK'
  | 'REORDERED_RECORDS'
  | 'INVALID_HASH';

export interface TamperSandboxResult {
  isolatedSandbox: true;
  realUserDataModified: false;
  scenario: TamperSandboxScenario;
  title: string;
  summary: string;
  baselineValid: boolean;
  tamperedValid: boolean;
  detectedViolations: string[];
  failedBlocks: number[];
  sampleBefore: Record<string, unknown>;
  sampleAfter: Record<string, unknown>;
  executedAt: string;
}

export const LEDGER_TRUST_ASSUMPTIONS: readonly string[] = [
  'This application maintains a local, append-only SHA-256 hash chain persisted in PostgreSQL (or local SQLite in non-production dev/test mode). It is NOT a decentralized blockchain network and does not execute multi-party Byzantine/Raft consensus.',
  'What it protects against: accidental database corruption, uncoordinated off-chain record edits, missing/reordered audit blocks, and silent history deletion within application workflows.',
  'What it CANNOT prevent alone: a privileged attacker with unrestricted write access to the database (and server signing key) can rewrite the entire local hash chain from Genesis #0.',
  'Mitigation: generate and archive signed ledger checkpoints to an independent append-only external store (e.g., WORM object storage, offline archive, or external timestamping authority) and cross-check future chain tips against externally stored checkpoints.',
];

function deriveCheckpointSigningKey(): Buffer {
  const cfg = getEnvConfig();
  const baseSecret =
    cfg.mfaEncryptionKey || cfg.sessionSecret || 'cipherledger-local-dev-checkpoint-key';
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(baseSecret, 'utf8'),
      Buffer.from('cipherledger-ledger-checkpoint-salt-v1', 'utf8'),
      Buffer.from('checkpoint-hmac-v1', 'utf8'),
      32
    )
  );
}

export function signCheckpointPayload(payload: {
  id: string;
  blockNumber: number;
  merkleRoot: string;
  chainLength: number;
  anchorType: LedgerCheckpoint['anchorType'];
  createdAt: string;
}): string {
  const canonical = canonicalSerialize(payload);
  return crypto
    .createHmac('sha256', deriveCheckpointSigningKey())
    .update(canonical, 'utf8')
    .digest('hex');
}

export function verifySignedCheckpointSignature(checkpoint: LedgerCheckpoint): boolean {
  if (!isValidSha256Hex(checkpoint.signature) || !isValidSha256Hex(checkpoint.merkleRoot)) {
    return false;
  }
  const expected = signCheckpointPayload({
    id: checkpoint.id,
    blockNumber: checkpoint.blockNumber,
    merkleRoot: checkpoint.merkleRoot,
    chainLength: checkpoint.chainLength,
    anchorType: checkpoint.anchorType,
    createdAt: checkpoint.createdAt,
  });
  const a = Buffer.from(checkpoint.signature, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Pure structural & cryptographic verifier over an ordered block array.
 * Detects:
 * - Missing or corrupted genesis block (#0)
 * - Missing blocks (gaps in block_number sequence) or out-of-order blocks
 * - Malformed / non-SHA-256 hashes
 * - Broken parent previousHash links
 * - Mismatched transactionCount vs. records length or empty blocks
 * - Reordered records inside a block (recordIndex sequence + order-sensitive Merkle digest)
 * - Modified record payloads/hashes or tampered block headers
 * - Broken append-only correction lineage (revisionNumber / previousRecordHash / supersedesRecordId)
 */
export function verifyChainBlocks(
  blocks: ReadonlyArray<BlockchainBlock>,
  source: 'DATABASE' | 'IN_MEMORY' = 'IN_MEMORY'
): ChainVerificationResult {
  const logs: string[] = [];
  const violations: string[] = [];
  const failedSet = new Set<number>();
  let isValid = true;

  if (!blocks || blocks.length === 0) {
    return {
      isValid: false,
      auditedBlockCount: 0,
      totalRecordsAudited: 0,
      genesisBlockValid: false,
      failedBlocks: [0],
      violations: ['Ledger contains zero blocks; Genesis Block #0 is missing.'],
      logMessages: ['CRITICAL: Ledger is empty; Genesis Block #0 is missing.'],
      source,
      auditedAt: new Date().toISOString(),
    };
  }

  const totalRecordsAudited = blocks.reduce((acc, b) => acc + (b.records?.length || 0), 0);

  // 1. Validate Genesis Block #0
  const genesis = blocks[0];
  let genesisValid = true;
  if (genesis.blockNumber !== 0) {
    genesisValid = false;
    violations.push(`Expected Genesis Block #0 at index 0, found Block #${genesis.blockNumber}.`);
  }
  if (genesis.previousHash !== GENESIS_PREVIOUS_HASH) {
    genesisValid = false;
    violations.push('Genesis Block #0 previousHash does not equal the 64-zero canonical root.');
  }
  if (!isValidSha256Hex(genesis.merkleRoot) || genesis.merkleRoot !== EXPECTED_GENESIS_HASH) {
    genesisValid = false;
    violations.push('Genesis Block #0 merkleRoot does not match expected genesis SHA-256 digest.');
  }
  if (!genesis.records || genesis.records.length !== 1) {
    genesisValid = false;
    violations.push('Genesis Block #0 must contain exactly 1 genesis anchor record.');
  } else if (genesis.records[0].sha256Hash !== EXPECTED_GENESIS_HASH) {
    genesisValid = false;
    violations.push('Genesis Block #0 record digest does not match expected genesis hash.');
  }

  if (!genesisValid) {
    isValid = false;
    failedSet.add(genesis.blockNumber ?? 0);
    logs.push('CRITICAL: Genesis Block #0 integrity check FAILED.');
  } else {
    logs.push('Genesis Block #0 root and anchor verified [OK]');
  }

  // Track append-only revision lineage across blocks
  const latestByRecordId = new Map<string, BlockchainRecord>();
  const seenRecordIds = new Set<string>();
  for (const r of genesis.records || []) {
    latestByRecordId.set(r.recordId, r);
    seenRecordIds.add(r.id);
  }

  // 2. Validate every subsequent block in strict sequence
  for (let i = 1; i < blocks.length; i++) {
    const prevBlock = blocks[i - 1];
    const currBlock = blocks[i];
    let blockOk = true;
    const expectedBlockNum = prevBlock.blockNumber + 1;

    if (currBlock.blockNumber !== expectedBlockNum) {
      blockOk = false;
      const msg =
        currBlock.blockNumber > expectedBlockNum
          ? `Missing block gap detected before Block #${currBlock.blockNumber} (expected Block #${expectedBlockNum}).`
          : `Out-of-order or duplicate Block #${currBlock.blockNumber} after Block #${prevBlock.blockNumber}.`;
      violations.push(msg);
      logs.push(`CRITICAL: ${msg}`);
    }

    if (!isValidSha256Hex(currBlock.previousHash)) {
      blockOk = false;
      violations.push(
        `Block #${currBlock.blockNumber} has malformed previousHash (not a valid 64-hex SHA-256 digest).`
      );
    } else if (currBlock.previousHash !== prevBlock.merkleRoot) {
      blockOk = false;
      const msg = `Broken chain link at Block #${currBlock.blockNumber}: previousHash (${currBlock.previousHash.slice(0, 12)}...) !== Block #${prevBlock.blockNumber} merkleRoot (${prevBlock.merkleRoot.slice(0, 12)}...).`;
      violations.push(msg);
      logs.push(`CRITICAL: ${msg}`);
    }

    const recs = currBlock.records || [];
    if (recs.length === 0) {
      blockOk = false;
      violations.push(`Block #${currBlock.blockNumber} contains zero records.`);
    }
    if (currBlock.transactionCount !== recs.length) {
      blockOk = false;
      violations.push(
        `Block #${currBlock.blockNumber} transactionCount (${currBlock.transactionCount}) does not match actual record count (${recs.length}).`
      );
    }

    // Validate each record's hash format, intra-block index ordering, and revision lineage
    for (let rIdx = 0; rIdx < recs.length; rIdx++) {
      const rec = recs[rIdx];
      if (!isValidSha256Hex(rec.sha256Hash)) {
        blockOk = false;
        violations.push(
          `Block #${currBlock.blockNumber} record ${rec.id} has invalid SHA-256 hash format.`
        );
      }
      if (rec.blockNumber !== currBlock.blockNumber) {
        blockOk = false;
        violations.push(
          `Block #${currBlock.blockNumber} contains record ${rec.id} stamped for Block #${rec.blockNumber}.`
        );
      }
      if (rec.recordIndex !== undefined && rec.recordIndex !== rIdx) {
        blockOk = false;
        violations.push(
          `Reordered records detected in Block #${currBlock.blockNumber}: record ${rec.id} has recordIndex=${rec.recordIndex} at position ${rIdx}.`
        );
      }

      const prevRevision = latestByRecordId.get(rec.recordId);
      const revNum = rec.revisionNumber ?? 1;
      if (prevRevision && revNum > 1) {
        if (rec.previousRecordHash && rec.previousRecordHash !== prevRevision.sha256Hash) {
          blockOk = false;
          violations.push(
            `Broken revision lineage on ${rec.recordId} (Block #${currBlock.blockNumber}): previousRecordHash does not match revision #${prevRevision.revisionNumber ?? 1}.`
          );
        }
        if (rec.supersedesRecordId && !seenRecordIds.has(rec.supersedesRecordId)) {
          blockOk = false;
          violations.push(
            `Broken revision pointer on ${rec.recordId} (Block #${currBlock.blockNumber}): supersedesRecordId ${rec.supersedesRecordId} not found in prior blocks.`
          );
        }
      }
      latestByRecordId.set(rec.recordId, rec);
      seenRecordIds.add(rec.id);
    }

    if (!isValidSha256Hex(currBlock.merkleRoot)) {
      blockOk = false;
      violations.push(
        `Block #${currBlock.blockNumber} has malformed merkleRoot (not a valid 64-hex SHA-256 digest).`
      );
    } else {
      const computedRoot = computeBlockMerkleRoot(prevBlock.merkleRoot, recs);
      if (computedRoot !== currBlock.merkleRoot) {
        blockOk = false;
        const msg = `Merkle digest mismatch at Block #${currBlock.blockNumber}: stored (${currBlock.merkleRoot.slice(0, 12)}...) !== recomputed (${computedRoot.slice(0, 12)}...).`;
        violations.push(msg);
        logs.push(`CRITICAL: ${msg}`);
      }
    }

    if (!blockOk) {
      isValid = false;
      failedSet.add(currBlock.blockNumber);
    } else {
      logs.push(
        `Block #${currBlock.blockNumber}: parent link, record order (${recs.length}), and SHA-256 digest verified [OK]`
      );
    }
  }

  return {
    isValid,
    auditedBlockCount: blocks.length,
    totalRecordsAudited,
    genesisBlockValid: genesisValid,
    failedBlocks: Array.from(failedSet).sort((a, b) => a - b),
    violations,
    logMessages: logs.slice(-15),
    source,
    auditedAt: new Date().toISOString(),
  };
}

export function verifySingleBlock(
  blocks: ReadonlyArray<BlockchainBlock>,
  blockNumber: number
): BlockVerificationResult {
  const blockIndex = blocks.findIndex((b) => b.blockNumber === blockNumber);
  if (blockIndex === -1) {
    return {
      isValid: false,
      blockNumber,
      merkleRoot: 'N/A',
      recalculatedMerkleRoot: 'N/A',
      previousHash: 'N/A',
      expectedPreviousHash: 'N/A',
      transactionCount: 0,
      recordsVerified: 0,
      recordsFailed: 0,
      details: [`Block #${blockNumber} does not exist in the audit ledger.`],
    };
  }

  const block = blocks[blockIndex];
  const details: string[] = [];
  let isValid = true;

  let expectedPreviousHash = GENESIS_PREVIOUS_HASH;
  if (blockIndex > 0) {
    const parent = blocks[blockIndex - 1];
    expectedPreviousHash = parent.merkleRoot;
    if (block.blockNumber !== parent.blockNumber + 1) {
      isValid = false;
      details.push(
        `Block sequence gap detected: preceding block is #${parent.blockNumber}, expected #${block.blockNumber - 1}.`
      );
    }
  } else if (block.blockNumber !== 0) {
    isValid = false;
    details.push(`First block in chain is #${block.blockNumber}, expected Genesis Block #0.`);
  }

  if (!isValidSha256Hex(block.previousHash) || block.previousHash !== expectedPreviousHash) {
    isValid = false;
    details.push(
      `Previous hash mismatch: stored (${String(block.previousHash).slice(0, 12)}...) !== parent root (${expectedPreviousHash.slice(0, 12)}...).`
    );
  } else {
    details.push(
      `Parent link verified against ${blockIndex > 0 ? `Block #${blocks[blockIndex - 1].blockNumber}` : 'Genesis zero-root'}.`
    );
  }

  const recs = block.records || [];
  if (block.transactionCount !== recs.length) {
    isValid = false;
    details.push(
      `Record count mismatch: header claims ${block.transactionCount}, actual records=${recs.length}.`
    );
  }

  for (let i = 0; i < recs.length; i++) {
    if (!isValidSha256Hex(recs[i].sha256Hash)) {
      isValid = false;
      details.push(`Record #${i} (${recs[i].id}) has invalid SHA-256 hex digest.`);
    }
    if (recs[i].recordIndex !== undefined && recs[i].recordIndex !== i) {
      isValid = false;
      details.push(
        `Record order mismatch at index ${i}: record ${recs[i].id} stamped with recordIndex=${recs[i].recordIndex}.`
      );
    }
  }

  const computedMerkleRoot =
    blockIndex === 0 && block.blockNumber === 0
      ? EXPECTED_GENESIS_HASH
      : computeBlockMerkleRoot(expectedPreviousHash, recs);

  if (!isValidSha256Hex(block.merkleRoot) || computedMerkleRoot !== block.merkleRoot) {
    isValid = false;
    details.push(
      `Block digest mismatch: stored (${String(block.merkleRoot).slice(0, 12)}...) !== recomputed (${computedMerkleRoot.slice(0, 12)}...).`
    );
  } else {
    details.push(`Order-sensitive SHA-256 block digest verified: ${block.merkleRoot.slice(0, 16)}...`);
  }

  return {
    isValid,
    blockNumber,
    merkleRoot: block.merkleRoot,
    recalculatedMerkleRoot: computedMerkleRoot,
    previousHash: block.previousHash,
    expectedPreviousHash,
    transactionCount: recs.length,
    recordsVerified: isValid ? recs.length : 0,
    recordsFailed: isValid ? 0 : recs.length,
    details,
  };
}

/**
 * Pure, strictly isolated tamper demonstration lab.
 * Runs live SHA-256 canonical hashing & chain verification on synthetic in-memory records.
 * NEVER reads, mutates, or touches any real user transaction, account, or database block.
 */
export function runIsolatedTamperSandbox(scenario: TamperSandboxScenario): TamperSandboxResult {
  const executedAt = new Date().toISOString();
  const syntheticUserId = 'usr-isolated-sandbox-demo';
  const tx1: CanonicalTransactionInput = {
    id: 'tx-sandbox-001',
    userId: syntheticUserId,
    date: '2026-08-10',
    amount: '125.50',
    type: 'EXPENSE',
    category: 'Groceries',
    merchant: 'Sandbox Market',
  };
  const tx2: CanonicalTransactionInput = {
    id: 'tx-sandbox-002',
    userId: syntheticUserId,
    date: '2026-08-11',
    amount: '84.00',
    type: 'EXPENSE',
    category: 'Utilities',
    merchant: 'Sandbox Power Co',
  };
  const tx3: CanonicalTransactionInput = {
    id: 'tx-sandbox-003',
    userId: syntheticUserId,
    date: '2026-08-12',
    amount: '42.25',
    type: 'EXPENSE',
    category: 'Transport',
    merchant: 'Sandbox Rail',
  };

  const h1 = calculateTransactionHash(tx1);
  const h2 = calculateTransactionHash(tx2);
  const h3 = calculateTransactionHash(tx3);

  const genesisRec: BlockchainRecord = {
    id: 'sandbox-rec-0',
    blockNumber: 0,
    channelId: 'local-audit-chain-sandbox',
    eventType: 'SECURITY_EVENT',
    recordId: 'system-genesis-root',
    sha256Hash: EXPECTED_GENESIS_HASH,
    mspId: 'LocalAuditAuthority',
    timestamp: '2026-08-01T00:00:00.000Z',
    verificationStatus: 'VERIFIED',
    txId: 'sandbox-genesis',
    revisionNumber: 1,
    recordIndex: 0,
  };
  const b0: BlockchainBlock = {
    blockNumber: 0,
    channelId: 'local-audit-chain-sandbox',
    previousHash: GENESIS_PREVIOUS_HASH,
    merkleRoot: EXPECTED_GENESIS_HASH,
    timestamp: genesisRec.timestamp,
    transactionCount: 1,
    endorsements: ['local-sha256-anchor'],
    records: [genesisRec],
  };

  const rec1: BlockchainRecord = {
    id: 'sandbox-rec-1',
    blockNumber: 1,
    channelId: 'local-audit-chain-sandbox',
    eventType: 'TRANSACTION_RECORDED',
    recordId: tx1.id,
    sha256Hash: h1.sha256Hash,
    mspId: 'LocalAuditAuthority',
    timestamp: '2026-08-10T12:00:00.000Z',
    verificationStatus: 'VERIFIED',
    txId: 'sandbox-tx-1',
    revisionNumber: 1,
    recordIndex: 0,
  };
  const b1: BlockchainBlock = {
    blockNumber: 1,
    channelId: 'local-audit-chain-sandbox',
    previousHash: b0.merkleRoot,
    merkleRoot: computeBlockMerkleRoot(b0.merkleRoot, [rec1]),
    timestamp: rec1.timestamp,
    transactionCount: 1,
    endorsements: ['local-sha256-anchor'],
    records: [rec1],
  };

  const rec2a: BlockchainRecord = {
    id: 'sandbox-rec-2a',
    blockNumber: 2,
    channelId: 'local-audit-chain-sandbox',
    eventType: 'TRANSACTION_RECORDED',
    recordId: tx2.id,
    sha256Hash: h2.sha256Hash,
    mspId: 'LocalAuditAuthority',
    timestamp: '2026-08-11T12:00:00.000Z',
    verificationStatus: 'VERIFIED',
    txId: 'sandbox-tx-2a',
    revisionNumber: 1,
    recordIndex: 0,
  };
  const rec2b: BlockchainRecord = {
    id: 'sandbox-rec-2b',
    blockNumber: 2,
    channelId: 'local-audit-chain-sandbox',
    eventType: 'TRANSACTION_RECORDED',
    recordId: tx3.id,
    sha256Hash: h3.sha256Hash,
    mspId: 'LocalAuditAuthority',
    timestamp: '2026-08-12T12:00:00.000Z',
    verificationStatus: 'VERIFIED',
    txId: 'sandbox-tx-2b',
    revisionNumber: 1,
    recordIndex: 1,
  };
  const b2: BlockchainBlock = {
    blockNumber: 2,
    channelId: 'local-audit-chain-sandbox',
    previousHash: b1.merkleRoot,
    merkleRoot: computeBlockMerkleRoot(b1.merkleRoot, [rec2a, rec2b]),
    timestamp: rec2b.timestamp,
    transactionCount: 2,
    endorsements: ['local-sha256-anchor'],
    records: [rec2a, rec2b],
  };

  const rec3: BlockchainRecord = {
    id: 'sandbox-rec-3',
    blockNumber: 3,
    channelId: 'local-audit-chain-sandbox',
    eventType: 'TRANSACTION_CORRECTED',
    recordId: tx1.id,
    sha256Hash: calculateTransactionHash({ ...tx1, category: 'Food' }).sha256Hash,
    mspId: 'LocalAuditAuthority',
    timestamp: '2026-08-13T12:00:00.000Z',
    verificationStatus: 'VERIFIED',
    txId: 'sandbox-tx-3',
    revisionNumber: 2,
    previousRecordHash: rec1.sha256Hash,
    supersedesRecordId: rec1.id,
    correctionReason: 'Synthetic category reclassification',
    recordIndex: 0,
  };
  const b3: BlockchainBlock = {
    blockNumber: 3,
    channelId: 'local-audit-chain-sandbox',
    previousHash: b2.merkleRoot,
    merkleRoot: computeBlockMerkleRoot(b2.merkleRoot, [rec3]),
    timestamp: rec3.timestamp,
    transactionCount: 1,
    endorsements: ['local-sha256-anchor'],
    records: [rec3],
  };

  const baselineChain = [b0, b1, b2, b3];
  const baselineCheck = verifyChainBlocks(baselineChain, 'IN_MEMORY');

  if (scenario === 'MODIFIED_AMOUNT') {
    const mutatedTx = { ...tx1, amount: '925.50' };
    const mutatedHash = calculateTransactionHash(mutatedTx);
    return {
      isolatedSandbox: true,
      realUserDataModified: false,
      scenario,
      title: 'Off-Chain Amount Mutation Detection',
      summary:
        'Altering a synthetic transaction amount from 125.50 to 925.50 without an append-only correction record immediately breaks SHA-256 verification against Block #1.',
      baselineValid: baselineCheck.isValid,
      tamperedValid: mutatedHash.sha256Hash === rec1.sha256Hash,
      detectedViolations: [
        `Canonical SHA-256 digest mismatch for ${tx1.id}: recomputed ${mutatedHash.sha256Hash.slice(0, 16)}... !== anchored ${rec1.sha256Hash.slice(0, 16)}...`,
      ],
      failedBlocks: [1],
      sampleBefore: {
        recordId: tx1.id,
        amount: tx1.amount,
        canonicalPayload: h1.canonicalPayload,
        anchoredSha256: rec1.sha256Hash,
      },
      sampleAfter: {
        recordId: mutatedTx.id,
        amount: mutatedTx.amount,
        canonicalPayload: mutatedHash.canonicalPayload,
        recomputedSha256: mutatedHash.sha256Hash,
      },
      executedAt,
    };
  }

  if (scenario === 'MISSING_BLOCK') {
    const brokenChain = [b0, b1, b3]; // Deleted Block #2
    const audit = verifyChainBlocks(brokenChain, 'IN_MEMORY');
    return {
      isolatedSandbox: true,
      realUserDataModified: false,
      scenario,
      title: 'Deleted / Missing Block Gap Detection',
      summary:
        'Removing Block #2 from a 4-block synthetic chain triggers both a sequence-gap error and a parent previousHash link failure at Block #3.',
      baselineValid: baselineCheck.isValid,
      tamperedValid: audit.isValid,
      detectedViolations: audit.violations,
      failedBlocks: audit.failedBlocks,
      sampleBefore: { blockNumbers: [0, 1, 2, 3], valid: baselineCheck.isValid },
      sampleAfter: { blockNumbers: [0, 1, 3], valid: audit.isValid },
      executedAt,
    };
  }

  if (scenario === 'REORDERED_RECORDS') {
    const reorderedBlock2: BlockchainBlock = {
      ...b2,
      records: [rec2b, rec2a], // Swapped intra-block order!
    };
    const brokenChain = [b0, b1, reorderedBlock2, b3];
    const audit = verifyChainBlocks(brokenChain, 'IN_MEMORY');
    return {
      isolatedSandbox: true,
      realUserDataModified: false,
      scenario,
      title: 'Intra-Block Record Reordering Detection',
      summary:
        'Swapping the order of two records inside Block #2 violates both recordIndex monotonicity and the order-sensitive SHA-256 block digest.',
      baselineValid: baselineCheck.isValid,
      tamperedValid: audit.isValid,
      detectedViolations: audit.violations,
      failedBlocks: audit.failedBlocks,
      sampleBefore: { blockNumber: 2, recordOrder: [rec2a.id, rec2b.id], merkleRoot: b2.merkleRoot },
      sampleAfter: {
        blockNumber: 2,
        recordOrder: [rec2b.id, rec2a.id],
        recomputedMerkleRoot: computeBlockMerkleRoot(b1.merkleRoot, [rec2b, rec2a]),
      },
      executedAt,
    };
  }

  // INVALID_HASH
  const corruptedBlock1: BlockchainBlock = {
    ...b1,
    records: [{ ...rec1, sha256Hash: 'not-a-valid-sha256-digest-xyz' }],
  };
  const brokenChain = [b0, corruptedBlock1, b2, b3];
  const audit = verifyChainBlocks(brokenChain, 'IN_MEMORY');
  return {
    isolatedSandbox: true,
    realUserDataModified: false,
    scenario: 'INVALID_HASH',
    title: 'Malformed / Corrupted Hash Detection',
    summary:
      'Replacing a stored record digest with a malformed hash string fails strict 64-hex SHA-256 validation and breaks Block #1 root verification.',
    baselineValid: baselineCheck.isValid,
    tamperedValid: audit.isValid,
    detectedViolations: audit.violations,
    failedBlocks: audit.failedBlocks,
    sampleBefore: { blockNumber: 1, recordHash: rec1.sha256Hash },
    sampleAfter: { blockNumber: 1, recordHash: 'not-a-valid-sha256-digest-xyz' },
    executedAt,
  };
}

export class BlockchainAdapter {
  private channelId: string = 'local-audit-chain';
  private orgMspId: string = 'CipherLedgerLocalAudit';
  private chaincodeId: string = 'canonical-sha256-ledger-v3';
  private blocks: BlockchainBlock[] = [];
  private recordHistory: Map<string, BlockchainRecord[]> = new Map();
  private persistQueue: Promise<void> = Promise.resolve();

  constructor() {
    this.initGenesisBlock();
  }

  private createGenesisBlock(): BlockchainBlock {
    const genesisRecord: BlockchainRecord = {
      id: 'tx-genesis-0000',
      blockNumber: 0,
      channelId: this.channelId,
      eventType: 'SECURITY_EVENT',
      recordId: 'system-genesis-root',
      sha256Hash: EXPECTED_GENESIS_HASH,
      mspId: this.orgMspId,
      timestamp: new Date('2026-06-01T00:00:00Z').toISOString(),
      verificationStatus: 'VERIFIED',
      txId: 'audit-tx-genesis-00000000',
      revisionNumber: 1,
      recordIndex: 0,
    };

    return {
      blockNumber: 0,
      channelId: this.channelId,
      previousHash: GENESIS_PREVIOUS_HASH,
      merkleRoot: EXPECTED_GENESIS_HASH,
      timestamp: genesisRecord.timestamp,
      transactionCount: 1,
      endorsements: ['local-sha256-chain-anchor'],
      records: [genesisRecord],
    };
  }

  private initGenesisBlock() {
    const genesisBlock = this.createGenesisBlock();
    this.blocks = [genesisBlock];
    this.recordHistory.clear();
    this.recordHistory.set(genesisBlock.records[0].recordId, [genesisBlock.records[0]]);
  }

  public getGenesisBlock(): BlockchainBlock {
    return this.blocks[0] || this.createGenesisBlock();
  }

  public computeCanonicalTransactionHash(data: CanonicalTransactionInput): string {
    return calculateTransactionHash(data).sha256Hash;
  }

  public getCanonicalPayloadString(data: CanonicalTransactionInput): string {
    return createCanonicalTransactionPayload(data);
  }

  public computeConsentHash(
    userId: string,
    consentType: string,
    status: boolean,
    timestamp: string
  ): string {
    const payload = canonicalSerialize({
      consentType: consentType.trim().toUpperCase(),
      status: Boolean(status),
      timestamp: String(timestamp).trim(),
      userId: String(userId).trim(),
    });
    return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
  }

  public registerUserIdentity(userId: string): BlockchainRecord {
    const hash = crypto
      .createHash('sha256')
      .update(`USER_IDENTITY_REGISTERED:${userId}`, 'utf8')
      .digest('hex');
    return this.commitRecord({
      eventType: 'USER_IDENTITY_REGISTERED',
      recordId: userId,
      sha256Hash: hash,
      userId,
    });
  }

  public recordTransactionHash(
    recordId: string,
    canonicalHash: string,
    options?: {
      userId?: string;
      correctionReason?: string;
      eventType?: 'TRANSACTION_RECORDED' | 'TRANSACTION_CORRECTED' | 'TRANSACTION_REVERSED';
    }
  ): BlockchainRecord {
    const prior = this.getRecordById(recordId);
    const eventType =
      options?.eventType || (prior ? 'TRANSACTION_CORRECTED' : 'TRANSACTION_RECORDED');
    return this.commitRecord({
      eventType,
      recordId,
      sha256Hash: canonicalHash,
      userId: options?.userId,
      correctionReason:
        options?.correctionReason ||
        (prior ? 'Append-only transaction update anchor' : undefined),
    });
  }

  public recordTransactionCorrection(
    recordId: string,
    newCanonicalHash: string,
    options: {
      userId?: string;
      correctionReason: string;
      eventType?: 'TRANSACTION_CORRECTED' | 'TRANSACTION_REVERSED';
    }
  ): BlockchainRecord {
    return this.recordTransactionHash(recordId, newCanonicalHash, {
      userId: options.userId,
      correctionReason: options.correctionReason,
      eventType: options.eventType || 'TRANSACTION_CORRECTED',
    });
  }

  public recordAuditEvent(
    recordId: string,
    eventHash: string,
    userId?: string
  ): BlockchainRecord {
    return this.commitRecord({
      eventType: 'SECURITY_EVENT',
      recordId,
      sha256Hash: eventHash,
      userId,
    });
  }

  public recordConsentChange(
    userId: string,
    consentType: string,
    granted: boolean
  ): BlockchainRecord {
    const timestamp = new Date().toISOString();
    const hash = this.computeConsentHash(userId, consentType, granted, timestamp);
    return this.commitRecord({
      eventType: granted ? 'CONSENT_GRANTED' : 'CONSENT_REVOKED',
      recordId: `consent-${userId}-${consentType}`,
      sha256Hash: hash,
      userId,
    });
  }

  /**
   * Race-free atomic database append serialized via PostgreSQL advisory lock.
   * Guarantees strictly monotonic block numbers and valid parent hashes under concurrent load.
   */
  public async appendRecordAtomic(payload: {
    eventType: BlockchainRecord['eventType'];
    recordId: string;
    sha256Hash: string;
    userId?: string;
    correctionReason?: string;
  }): Promise<{ block: BlockchainBlock; record: BlockchainRecord }> {
    if (!isValidSha256Hex(payload.sha256Hash)) {
      throw new Error('Cannot anchor invalid SHA-256 hash on audit ledger.');
    }

    const adapter = getDatabaseAdapter();
    if (!adapter || !adapter.isInitialized()) {
      const rec = this.commitRecord(payload);
      const blk = this.getBlockByNumber(rec.blockNumber)!;
      return { block: blk, record: rec };
    }

    await this.flushPendingWrites();

    const timestamp = new Date().toISOString();
    const { block, record } = await adapter.appendLedgerBlockAtomic({
      genesisBlock: this.getGenesisBlock(),
      channelId: this.channelId,
      mspId: this.orgMspId,
      endorsements: ['local-sha256-chain-anchor'],
      record: {
        id: 'rec-' + crypto.randomBytes(6).toString('hex'),
        channelId: this.channelId,
        eventType: payload.eventType,
        recordId: payload.recordId,
        sha256Hash: payload.sha256Hash,
        mspId: this.orgMspId,
        timestamp,
        verificationStatus: 'VERIFIED',
        txId: 'audit-tx-' + crypto.randomBytes(12).toString('hex'),
        userId: payload.userId,
        correctionReason: payload.correctionReason,
      },
    });

    // Synchronize in-memory cache cleanly with authoritative DB tip
    if (!this.blocks.some((b) => b.blockNumber === block.blockNumber)) {
      this.blocks.push(block);
      this.blocks.sort((a, b) => a.blockNumber - b.blockNumber);
    }
    const existingHist = this.recordHistory.get(record.recordId) || [];
    if (!existingHist.some((r) => r.id === record.id)) {
      existingHist.push(record);
      existingHist.sort(
        (a, b) =>
          (a.revisionNumber ?? 1) - (b.revisionNumber ?? 1) || a.blockNumber - b.blockNumber
      );
      this.recordHistory.set(record.recordId, existingHist);
    }

    return { block, record };
  }

  public async flushPendingWrites(): Promise<void> {
    try {
      await this.persistQueue;
    } catch {
      // Queue errors are isolated per write
    }
  }

  public verifyTransactionHash(
    recordId: string,
    currentOffchainData: CanonicalTransactionInput,
    overrideHistory?: ReadonlyArray<BlockchainRecord>
  ): VerificationResult {
    const { sha256Hash: recalculatedHash, canonicalPayload } =
      calculateTransactionHash(currentOffchainData);
    const history = overrideHistory
      ? [...overrideHistory]
      : this.recordHistory.get(recordId) || [];
    const onChainRecord = history.length > 0 ? history[history.length - 1] : undefined;

    if (!onChainRecord) {
      return {
        verified: false,
        recordId,
        recalculatedHash,
        blockchainHash: 'NOT_FOUND_ON_LEDGER',
        blockNumber: -1,
        channelId: this.channelId,
        mspId: this.orgMspId,
        timestamp: new Date().toISOString(),
        status: 'NOT_FOUND_ON_CHAIN',
        diagnosticMessage: 'Record was not found in the local cryptographic audit chain.',
        canonicalPayload,
        revisionCount: 0,
        revisionHistory: [],
      };
    }

    const isMatch =
      isValidSha256Hex(onChainRecord.sha256Hash) && recalculatedHash === onChainRecord.sha256Hash;

    return {
      verified: isMatch,
      recordId,
      recalculatedHash,
      blockchainHash: onChainRecord.sha256Hash,
      blockNumber: onChainRecord.blockNumber,
      channelId: onChainRecord.channelId,
      mspId: onChainRecord.mspId,
      timestamp: onChainRecord.timestamp,
      status: isMatch ? 'VERIFIED' : 'MISMATCH_DETECTED',
      canonicalPayload,
      revisionCount: history.length,
      latestRevisionNumber: onChainRecord.revisionNumber ?? history.length,
      revisionHistory: history.map((h) => ({
        id: h.id,
        blockNumber: h.blockNumber,
        eventType: h.eventType,
        revisionNumber: h.revisionNumber ?? 1,
        sha256Hash: h.sha256Hash,
        previousRecordHash: h.previousRecordHash,
        supersedesRecordId: h.supersedesRecordId,
        correctionReason: h.correctionReason,
        timestamp: h.timestamp,
      })),
      tamperDetails: {
        isTampered: !isMatch,
        differencesFound: !isMatch
          ? [
              `Recalculated SHA-256 Digest: ${recalculatedHash}`,
              `Anchored Block #${onChainRecord.blockNumber} (Rev ${onChainRecord.revisionNumber ?? 1}) Digest: ${onChainRecord.sha256Hash}`,
              'Mismatch indicates stored transaction fields (amount, category, merchant, date, or type) diverged from the anchored canonical hash.',
            ]
          : undefined,
      },
      diagnosticMessage: isMatch
        ? `Cryptographic match confirmed against Block #${onChainRecord.blockNumber} (revision ${onChainRecord.revisionNumber ?? 1} of ${history.length}).`
        : 'AUDIT MISMATCH DETECTED: Recomputed canonical SHA-256 digest does not match the latest anchored audit record.',
    };
  }

  public async verifyTransactionFromDatabase(
    recordId: string,
    currentOffchainData: CanonicalTransactionInput
  ): Promise<VerificationResult> {
    await this.flushPendingWrites();
    const adapter = getDatabaseAdapter();
    if (adapter && adapter.isInitialized()) {
      const dbHistory = await adapter.getBlockchainRecordHistory(recordId);
      if (dbHistory.length > 0) {
        return this.verifyTransactionHash(recordId, currentOffchainData, dbHistory);
      }
    }
    return this.verifyTransactionHash(recordId, currentOffchainData);
  }

  public verifyBlock(blockNumber: number): BlockVerificationResult {
    return verifySingleBlock(this.blocks, blockNumber);
  }

  public async verifyBlockFromDatabase(blockNumber: number): Promise<BlockVerificationResult> {
    await this.flushPendingWrites();
    const adapter = getDatabaseAdapter();
    if (adapter && adapter.isInitialized()) {
      const state = await adapter.loadBlockchainState();
      if (state.blocks.length > 0) {
        return verifySingleBlock(state.blocks, blockNumber);
      }
    }
    return verifySingleBlock(this.blocks, blockNumber);
  }

  private commitRecord(payload: {
    eventType: BlockchainRecord['eventType'];
    recordId: string;
    sha256Hash: string;
    userId?: string;
    correctionReason?: string;
  }): BlockchainRecord {
    const previousBlock = this.blocks[this.blocks.length - 1];
    const newBlockNumber = previousBlock.blockNumber + 1;
    const timestamp = new Date().toISOString();
    const txId = 'audit-tx-' + crypto.randomBytes(12).toString('hex');

    const priorHistory = this.recordHistory.get(payload.recordId) || [];
    const priorLatest =
      priorHistory.length > 0 ? priorHistory[priorHistory.length - 1] : undefined;
    const revisionNumber = priorLatest ? (priorLatest.revisionNumber ?? priorHistory.length) + 1 : 1;

    const newRecord: BlockchainRecord = {
      id: 'rec-' + crypto.randomBytes(6).toString('hex'),
      blockNumber: newBlockNumber,
      channelId: this.channelId,
      eventType: payload.eventType,
      recordId: payload.recordId,
      sha256Hash: payload.sha256Hash,
      mspId: this.orgMspId,
      timestamp,
      verificationStatus: 'VERIFIED',
      txId,
      userId: payload.userId,
      revisionNumber,
      previousRecordHash: priorLatest?.sha256Hash,
      supersedesRecordId: priorLatest?.id,
      correctionReason: payload.correctionReason,
      recordIndex: 0,
    };

    const merkleRoot = computeBlockMerkleRoot(previousBlock.merkleRoot, [newRecord]);

    const newBlock: BlockchainBlock = {
      blockNumber: newBlockNumber,
      channelId: this.channelId,
      previousHash: previousBlock.merkleRoot,
      merkleRoot,
      timestamp,
      transactionCount: 1,
      endorsements: ['local-sha256-chain-anchor'],
      records: [newRecord],
    };

    this.blocks.push(newBlock);
    this.recordHistory.set(payload.recordId, [...priorHistory, newRecord]);

    // Persist authoritatively via database-serialized appendLedgerBlockAtomic so serverless
    // cold starts or unsynced in-memory caches NEVER create block gaps or broken parent hashes.
    const genesisBlock = this.getGenesisBlock();
    const recordSnapshot = {
      id: newRecord.id,
      channelId: newRecord.channelId,
      eventType: newRecord.eventType,
      recordId: newRecord.recordId,
      sha256Hash: newRecord.sha256Hash,
      mspId: newRecord.mspId,
      timestamp: newRecord.timestamp,
      verificationStatus: newRecord.verificationStatus,
      txId: newRecord.txId,
      userId: newRecord.userId,
      correctionReason: newRecord.correctionReason,
    };
    this.persistQueue = this.persistQueue
      .then(async () => {
        const adapter = getDatabaseAdapter();
        if (adapter && adapter.isInitialized()) {
          await adapter.appendLedgerBlockAtomic({
            genesisBlock,
            channelId: this.channelId,
            mspId: this.orgMspId,
            endorsements: ['local-sha256-chain-anchor'],
            record: recordSnapshot,
          });
        }
      })
      .catch(() => {});

    return newRecord;
  }

  public getLedgerStatus() {
    const allRecordsCount = Array.from(this.recordHistory.values()).reduce(
      (sum, list) => sum + list.length,
      0
    );
    return {
      channelId: this.channelId,
      ledgerType: 'LOCAL_APPEND_ONLY_HASH_CHAIN',
      network: 'Local Append-Only SHA-256 Audit Chain (PostgreSQL-Backed)',
      consensusType: 'Local Serialized Atomic Commit (Non-Distributed)',
      mspId: this.orgMspId,
      chaincodeId: this.chaincodeId,
      blockHeight: this.blocks.length,
      totalAnchoredRecords: allRecordsCount,
      uniqueEntitiesAnchored: this.recordHistory.size,
      lastBlockHash: this.blocks[this.blocks.length - 1]?.merkleRoot || 'N/A',
      lastBlockTimestamp: this.blocks[this.blocks.length - 1]?.timestamp || 'N/A',
      privacyModel: 'Private Tenant Database + Canonical SHA-256 Hash Anchors (Zero PII in Hashes)',
      adapterStatus: 'LOCAL_HASH_CHAIN_ACTIVE',
      peerEndorsementsRequired: 1,
      isDistributedNetwork: false,
      isSimulation: true,
      simulationNotice:
        'Local append-only SHA-256 hash chain stored in your database. Not a decentralized blockchain network.',
      trustAssumptions: LEDGER_TRUST_ASSUMPTIONS,
    };
  }

  public getAuditHistory(limit: number = 50): BlockchainRecord[] {
    const all: BlockchainRecord[] = [];
    for (const list of this.recordHistory.values()) {
      all.push(...list);
    }
    return all
      .sort(
        (a, b) =>
          b.blockNumber - a.blockNumber ||
          new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
      )
      .slice(0, limit);
  }

  public getBlocks(limit: number = 50): BlockchainBlock[] {
    return [...this.blocks].reverse().slice(0, limit);
  }

  public getBlockByNumber(blockNumber: number): BlockchainBlock | undefined {
    return this.blocks.find((b) => b.blockNumber === blockNumber);
  }

  public getRecordById(recordId: string): BlockchainRecord | undefined {
    const hist = this.recordHistory.get(recordId);
    return hist && hist.length > 0 ? hist[hist.length - 1] : undefined;
  }

  public getRecordHistory(recordId: string): BlockchainRecord[] {
    return [...(this.recordHistory.get(recordId) || [])];
  }

  public verifyChainIntegrity(): ChainVerificationResult {
    return verifyChainBlocks(this.blocks, 'IN_MEMORY');
  }

  public async verifyChainFromDatabase(): Promise<ChainVerificationResult> {
    await this.flushPendingWrites();
    const adapter = getDatabaseAdapter();
    if (adapter && adapter.isInitialized()) {
      const state = await adapter.loadBlockchainState();
      if (state.blocks.length > 0) {
        return verifyChainBlocks(state.blocks, 'DATABASE');
      }
    }
    return verifyChainBlocks(this.blocks, 'IN_MEMORY');
  }

  public async createSignedCheckpoint(externalReference?: string): Promise<LedgerCheckpoint> {
    await this.flushPendingWrites();
    const adapter = getDatabaseAdapter();
    let tipBlock = this.blocks[this.blocks.length - 1];
    let chainLength = this.blocks.length;

    if (adapter && adapter.isInitialized()) {
      const state = await adapter.loadBlockchainState();
      if (state.blocks.length > 0) {
        tipBlock = state.blocks[state.blocks.length - 1];
        chainLength = state.blocks.length;
      }
    }

    const id = 'chk-' + crypto.randomBytes(8).toString('hex');
    const createdAt = new Date().toISOString();
    const anchorType: LedgerCheckpoint['anchorType'] = externalReference
      ? 'EXTERNAL_ANCHOR'
      : 'LOCAL_HMAC_CHECKPOINT';
    const signature = signCheckpointPayload({
      id,
      blockNumber: tipBlock.blockNumber,
      merkleRoot: tipBlock.merkleRoot,
      chainLength,
      anchorType,
      createdAt,
    });

    const checkpoint: LedgerCheckpoint = {
      id,
      blockNumber: tipBlock.blockNumber,
      merkleRoot: tipBlock.merkleRoot,
      chainLength,
      signatureAlgorithm: 'HMAC-SHA256',
      signature,
      anchorType,
      externalReference: externalReference?.trim() || undefined,
      createdAt,
    };

    if (adapter && adapter.isInitialized()) {
      await adapter.saveLedgerCheckpoint(checkpoint);
    }

    return checkpoint;
  }

  public resetLedger() {
    this.initGenesisBlock();
    this.persistQueue = this.persistQueue
      .then(async () => {
        const adapter = getDatabaseAdapter();
        if (adapter && adapter.isInitialized() && this.blocks[0]) {
          await adapter.withTransaction(async (tx) => {
            await tx.saveBlockchainBlock(this.blocks[0]);
            if (this.blocks[0].records[0]) {
              await tx.saveBlockchainRecord(this.blocks[0].records[0]);
            }
          });
        }
      })
      .catch(() => {});
  }

  public async persistAllBlocks(): Promise<void> {
    await this.flushPendingWrites();
    try {
      const adapter = getDatabaseAdapter();
      if (!adapter || !adapter.isInitialized()) return;
      await adapter.withTransaction(async (tx) => {
        for (const block of this.blocks) {
          await tx.saveBlockchainBlock(block);
          for (const rec of block.records || []) {
            await tx.saveBlockchainRecord(rec);
          }
        }
      });
    } catch (err) {
      console.warn('[BlockchainAdapter] Error persisting all blocks:', err);
    }
  }

  public async loadFromDatabase(): Promise<void> {
    await this.flushPendingWrites();
    try {
      const adapter = getDatabaseAdapter();
      if (!adapter || !adapter.isInitialized()) return;
      const state = await adapter.loadBlockchainState();
      if (state.blocks.length > 0) {
        this.blocks = state.blocks;
        this.recordHistory.clear();
        for (const r of state.records) {
          const list = this.recordHistory.get(r.recordId) || [];
          list.push(r);
          this.recordHistory.set(r.recordId, list);
        }
        for (const [key, list] of this.recordHistory.entries()) {
          list.sort(
            (a, b) =>
              (a.revisionNumber ?? 1) - (b.revisionNumber ?? 1) || a.blockNumber - b.blockNumber
          );
          this.recordHistory.set(key, list);
        }
        console.log(
          `[BlockchainAdapter] Restored ledger from database: ${this.blocks.length} blocks, ${state.records.length} records.`
        );
      } else {
        await this.persistAllBlocks();
      }
    } catch (err) {
      console.warn('[BlockchainAdapter] Could not load state from DB:', err);
    }
  }
}

export const blockchainAdapter = new BlockchainAdapter();
