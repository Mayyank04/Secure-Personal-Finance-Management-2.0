import { describe, it, expect } from 'vitest';
import {
  calculateTransactionHash,
  canonicalSerialize,
  computeBlockMerkleRoot,
  formatExactMonetaryAmount,
  isValidSha256Hex,
} from '../../server/canonicalHash.js';
import {
  EXPECTED_GENESIS_HASH,
  GENESIS_PREVIOUS_HASH,
  runIsolatedTamperSandbox,
  signCheckpointPayload,
  verifyChainBlocks,
  verifySignedCheckpointSignature,
  verifySingleBlock,
} from '../../server/blockchain.js';
import type { BlockchainBlock, BlockchainRecord, LedgerCheckpoint } from '../../server/types.js';

function buildValidFourBlockChain(): BlockchainBlock[] {
  const rec0: BlockchainRecord = {
    id: 'r0',
    blockNumber: 0,
    channelId: 'local-audit-chain',
    eventType: 'SECURITY_EVENT',
    recordId: 'system-genesis-root',
    sha256Hash: EXPECTED_GENESIS_HASH,
    mspId: 'CipherLedgerLocalAudit',
    timestamp: '2026-06-01T00:00:00.000Z',
    verificationStatus: 'VERIFIED',
    txId: 'tx-0',
    revisionNumber: 1,
    recordIndex: 0,
  };
  const b0: BlockchainBlock = {
    blockNumber: 0,
    channelId: 'local-audit-chain',
    previousHash: GENESIS_PREVIOUS_HASH,
    merkleRoot: EXPECTED_GENESIS_HASH,
    timestamp: rec0.timestamp,
    transactionCount: 1,
    endorsements: ['local-sha256-chain-anchor'],
    records: [rec0],
  };

  const h1 = calculateTransactionHash({
    id: 'tx-1',
    userId: 'u1',
    date: '2026-08-01',
    amount: '100.50',
    type: 'EXPENSE',
    category: 'Food',
    merchant: 'Cafe',
  }).sha256Hash;
  const rec1: BlockchainRecord = {
    id: 'r1',
    blockNumber: 1,
    channelId: 'local-audit-chain',
    eventType: 'TRANSACTION_RECORDED',
    recordId: 'tx-1',
    sha256Hash: h1,
    mspId: 'CipherLedgerLocalAudit',
    timestamp: '2026-08-01T01:00:00.000Z',
    verificationStatus: 'VERIFIED',
    txId: 'tx-1',
    revisionNumber: 1,
    recordIndex: 0,
  };
  const b1: BlockchainBlock = {
    blockNumber: 1,
    channelId: 'local-audit-chain',
    previousHash: b0.merkleRoot,
    merkleRoot: computeBlockMerkleRoot(b0.merkleRoot, [rec1]),
    timestamp: rec1.timestamp,
    transactionCount: 1,
    endorsements: ['local-sha256-chain-anchor'],
    records: [rec1],
  };

  const h2a = calculateTransactionHash({
    id: 'tx-2',
    userId: 'u1',
    date: '2026-08-02',
    amount: '55.25',
    type: 'EXPENSE',
    category: 'Groceries',
    merchant: 'Mart',
  }).sha256Hash;
  const h2b = calculateTransactionHash({
    id: 'tx-3',
    userId: 'u1',
    date: '2026-08-02',
    amount: '19.75',
    type: 'EXPENSE',
    category: 'Transport',
    merchant: 'Metro',
  }).sha256Hash;
  const rec2a: BlockchainRecord = {
    id: 'r2a',
    blockNumber: 2,
    channelId: 'local-audit-chain',
    eventType: 'TRANSACTION_RECORDED',
    recordId: 'tx-2',
    sha256Hash: h2a,
    mspId: 'CipherLedgerLocalAudit',
    timestamp: '2026-08-02T01:00:00.000Z',
    verificationStatus: 'VERIFIED',
    txId: 'tx-2a',
    revisionNumber: 1,
    recordIndex: 0,
  };
  const rec2b: BlockchainRecord = {
    id: 'r2b',
    blockNumber: 2,
    channelId: 'local-audit-chain',
    eventType: 'TRANSACTION_RECORDED',
    recordId: 'tx-3',
    sha256Hash: h2b,
    mspId: 'CipherLedgerLocalAudit',
    timestamp: '2026-08-02T02:00:00.000Z',
    verificationStatus: 'VERIFIED',
    txId: 'tx-2b',
    revisionNumber: 1,
    recordIndex: 1,
  };
  const b2: BlockchainBlock = {
    blockNumber: 2,
    channelId: 'local-audit-chain',
    previousHash: b1.merkleRoot,
    merkleRoot: computeBlockMerkleRoot(b1.merkleRoot, [rec2a, rec2b]),
    timestamp: rec2b.timestamp,
    transactionCount: 2,
    endorsements: ['local-sha256-chain-anchor'],
    records: [rec2a, rec2b],
  };

  const h1Rev2 = calculateTransactionHash({
    id: 'tx-1',
    userId: 'u1',
    date: '2026-08-01',
    amount: '100.50',
    type: 'EXPENSE',
    category: 'Entertainment',
    merchant: 'Cafe',
  }).sha256Hash;
  const rec3: BlockchainRecord = {
    id: 'r3',
    blockNumber: 3,
    channelId: 'local-audit-chain',
    eventType: 'TRANSACTION_CORRECTED',
    recordId: 'tx-1',
    sha256Hash: h1Rev2,
    mspId: 'CipherLedgerLocalAudit',
    timestamp: '2026-08-03T01:00:00.000Z',
    verificationStatus: 'VERIFIED',
    txId: 'tx-3',
    revisionNumber: 2,
    previousRecordHash: rec1.sha256Hash,
    supersedesRecordId: rec1.id,
    correctionReason: 'Category update',
    recordIndex: 0,
  };
  const b3: BlockchainBlock = {
    blockNumber: 3,
    channelId: 'local-audit-chain',
    previousHash: b2.merkleRoot,
    merkleRoot: computeBlockMerkleRoot(b2.merkleRoot, [rec3]),
    timestamp: rec3.timestamp,
    transactionCount: 1,
    endorsements: ['local-sha256-chain-anchor'],
    records: [rec3],
  };

  return [b0, b1, b2, b3];
}

describe('Phase 19 — Deterministic Canonical Serialization & Cryptographic Audit Chain Unit Tests', () => {
  it('formats monetary amounts exactly using BigInt decimal scaling without IEEE-754 drift', () => {
    expect(formatExactMonetaryAmount('1.005')).toBe('1.01');
    expect(formatExactMonetaryAmount(0.1 + 0.2)).toBe('0.30');
    expect(formatExactMonetaryAmount(-0)).toBe('0.00');
    expect(formatExactMonetaryAmount('-0.00')).toBe('0.00');
    expect(formatExactMonetaryAmount('1234567890123456.78')).toBe('1234567890123456.78');
    expect(() => formatExactMonetaryAmount(Number.NaN)).toThrow();
    expect(() => formatExactMonetaryAmount('abc')).toThrow();
  });

  it('produces identical canonical serialization regardless of object key insertion order or Unicode composition', () => {
    const a = canonicalSerialize({ b: 2, a: { z: 'caf\u00e9', m: -0 }, undef: undefined });
    const b = canonicalSerialize({ a: { m: 0, z: 'cafe\u0301' }, b: 2 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"m":0,"z":"café"},"b":2}');

    const hash1 = calculateTransactionHash({
      id: 'tx-99',
      userId: 'usr-1',
      date: '2026-08-15',
      amount: '49.90',
      type: 'expense',
      category: 'Food',
      merchant: '  Caf\u00e9 Mocha ',
    });
    const hash2 = calculateTransactionHash({
      merchant: 'cafe\u0301 mocha',
      category: 'Food',
      type: 'EXPENSE',
      amount: 49.9,
      date: '2026-08-15',
      userId: 'usr-1',
      id: 'tx-99',
    });
    expect(hash1.canonicalPayload).toBe(hash2.canonicalPayload);
    expect(hash1.sha256Hash).toBe(hash2.sha256Hash);
    expect(isValidSha256Hex(hash1.sha256Hash)).toBe(true);
  });

  it('detects missing blocks, out-of-order blocks, reordered records, modified data, invalid hashes, and broken revision lineage', () => {
    const validChain = buildValidFourBlockChain();
    const ok = verifyChainBlocks(validChain);
    expect(ok.isValid).toBe(true);
    expect(ok.failedBlocks).toEqual([]);
    expect(ok.violations).toEqual([]);
    expect(verifySingleBlock(validChain, 2).isValid).toBe(true);

    // 1. Missing block gap (delete Block #2)
    const missingBlock = [validChain[0], validChain[1], validChain[3]];
    const missingAudit = verifyChainBlocks(missingBlock);
    expect(missingAudit.isValid).toBe(false);
    expect(missingAudit.failedBlocks).toContain(3);
    expect(missingAudit.violations.some((v) => v.includes('Missing block gap'))).toBe(true);

    // 2. Reordered records inside Block #2
    const reorderedChain = validChain.map((b) =>
      b.blockNumber === 2 ? { ...b, records: [b.records[1], b.records[0]] } : b
    );
    const reorderAudit = verifyChainBlocks(reorderedChain);
    expect(reorderAudit.isValid).toBe(false);
    expect(reorderAudit.failedBlocks).toContain(2);
    expect(reorderAudit.violations.some((v) => v.includes('Reordered records'))).toBe(true);
    expect(verifySingleBlock(reorderedChain, 2).isValid).toBe(false);

    // 3. Invalid SHA-256 hash format
    const badHashChain = validChain.map((b) =>
      b.blockNumber === 1
        ? { ...b, records: [{ ...b.records[0], sha256Hash: 'not-hex-digest' }] }
        : b
    );
    const badHashAudit = verifyChainBlocks(badHashChain);
    expect(badHashAudit.isValid).toBe(false);
    expect(badHashAudit.failedBlocks).toContain(1);
    expect(badHashAudit.violations.some((v) => v.includes('invalid SHA-256'))).toBe(true);

    // 4. Modified Merkle header
    const tamperedHeader = validChain.map((b) =>
      b.blockNumber === 1 ? { ...b, merkleRoot: 'f'.repeat(64) } : b
    );
    const headerAudit = verifyChainBlocks(tamperedHeader);
    expect(headerAudit.isValid).toBe(false);
    expect(headerAudit.failedBlocks).toEqual(expect.arrayContaining([1, 2]));

    // 5. Broken append-only revision lineage (previousRecordHash mismatch)
    const brokenLineage = validChain.map((b) =>
      b.blockNumber === 3
        ? {
            ...b,
            records: [{ ...b.records[0], previousRecordHash: 'a'.repeat(64) }],
          }
        : b
    );
    const lineageAudit = verifyChainBlocks(brokenLineage);
    expect(lineageAudit.isValid).toBe(false);
    expect(lineageAudit.violations.some((v) => v.includes('Broken revision lineage'))).toBe(true);
  });

  it('executes all 4 isolated tamper sandbox scenarios without mutating real records and verifies checkpoint signatures', () => {
    for (const scenario of [
      'MODIFIED_AMOUNT',
      'MISSING_BLOCK',
      'REORDERED_RECORDS',
      'INVALID_HASH',
    ] as const) {
      const res = runIsolatedTamperSandbox(scenario);
      expect(res.isolatedSandbox).toBe(true);
      expect(res.realUserDataModified).toBe(false);
      expect(res.baselineValid).toBe(true);
      expect(res.tamperedValid).toBe(false);
      expect(res.detectedViolations.length).toBeGreaterThan(0);
    }

    const payload = {
      id: 'chk-test-1',
      blockNumber: 42,
      merkleRoot: 'b'.repeat(64),
      chainLength: 43,
      anchorType: 'LOCAL_HMAC_CHECKPOINT' as const,
      createdAt: '2026-08-15T10:00:00.000Z',
    };
    const sig = signCheckpointPayload(payload);
    const cp: LedgerCheckpoint = {
      ...payload,
      signatureAlgorithm: 'HMAC-SHA256',
      signature: sig,
    };
    expect(verifySignedCheckpointSignature(cp)).toBe(true);
    expect(verifySignedCheckpointSignature({ ...cp, merkleRoot: 'c'.repeat(64) })).toBe(false);
    expect(verifySignedCheckpointSignature({ ...cp, signature: '0'.repeat(64) })).toBe(false);
  });
});
