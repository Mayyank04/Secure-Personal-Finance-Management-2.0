import React, { useState, useEffect, useCallback } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FileSearch,
  GitBranch,
  History,
  Info,
  Key,
  Layers,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  BlockchainBlock,
  BlockchainRecord,
  BlockchainStatus,
  LedgerCheckpoint,
  TamperSandboxResult,
  Transaction,
  VerificationResult,
} from '../../types';
import { api } from '../../lib/api';
import { formatCurrency, formatDate, truncateHash } from '../../lib/utils';
import { useAuth } from '../../context/AuthContext';
import { MetricCardsGridSkeleton, TableSkeleton } from '../common/Skeleton';
import {
  Button,
  EmptyState,
  ErrorState,
  FinancialCard,
  MetricStatCard,
  StatusBadge,
  TextInput,
} from '../ui';

type AuditTab = 'explorer' | 'verify-record' | 'sandbox' | 'trust';
type SandboxScenario = 'MODIFIED_AMOUNT' | 'MISSING_BLOCK' | 'REORDERED_RECORDS' | 'INVALID_HASH';

const SANDBOX_SCENARIOS: Array<{
  id: SandboxScenario;
  label: string;
  description: string;
}> = [
  {
    id: 'MODIFIED_AMOUNT',
    label: 'Modified Amount',
    description: 'Alters a synthetic transaction amount off-chain without appending a correction.',
  },
  {
    id: 'MISSING_BLOCK',
    label: 'Missing Block Gap',
    description: 'Deletes Block #2 from a 4-block chain to test sequence-gap & parent-link checks.',
  },
  {
    id: 'REORDERED_RECORDS',
    label: 'Reordered Records',
    description: 'Swaps intra-block record order to test order-sensitive Merkle digest failure.',
  },
  {
    id: 'INVALID_HASH',
    label: 'Corrupted SHA-256 Digest',
    description: 'Replaces a stored SHA-256 hash with malformed hex to verify strict digest rules.',
  },
];

export const BlockchainAuditView: React.FC = () => {
  const { currency } = useAuth();
  const [activeTab, setActiveTab] = useState<AuditTab>('explorer');

  const [blocks, setBlocks] = useState<BlockchainBlock[]>([]);
  const [records, setRecords] = useState<BlockchainRecord[]>([]);
  const [status, setStatus] = useState<BlockchainStatus | null>(null);
  const [checkpoints, setCheckpoints] = useState<LedgerCheckpoint[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedBlock, setSelectedBlock] = useState<BlockchainBlock | null>(null);

  const [isAuditing, setIsAuditing] = useState<boolean>(false);
  const [auditResult, setAuditResult] = useState<{
    isValid: boolean;
    blockCount: number;
    totalRecordsAudited?: number;
    failedBlocks?: number[];
    violations?: string[];
    source?: string;
    auditDetails: string[];
  } | null>(null);

  const [isVerifyingBlock, setIsVerifyingBlock] = useState<boolean>(false);
  const [blockVerificationResult, setBlockVerificationResult] = useState<{
    isValid: boolean;
    blockNumber: number;
    merkleRoot: string;
    recalculatedMerkleRoot: string;
    previousHash: string;
    expectedPreviousHash: string;
    transactionCount: number;
    recordsVerified: number;
    recordsFailed: number;
    details?: string[];
  } | null>(null);

  // Individual record verification & append-only revision history
  const [selectedTxId, setSelectedTxId] = useState<string>('');
  const [isVerifyingTx, setIsVerifyingTx] = useState<boolean>(false);
  const [txVerification, setTxVerification] = useState<VerificationResult | null>(null);
  const [historyModalData, setHistoryModalData] = useState<{
    recordId: string;
    history: BlockchainRecord[];
  } | null>(null);

  // Isolated Tamper Sandbox
  const [selectedScenario, setSelectedScenario] = useState<SandboxScenario>('MODIFIED_AMOUNT');
  const [isRunningSandbox, setIsRunningSandbox] = useState<boolean>(false);
  const [sandboxResult, setSandboxResult] = useState<TamperSandboxResult | null>(null);

  // Signed Checkpoint Creation
  const [externalRef, setExternalRef] = useState<string>('');
  const [isCreatingCheckpoint, setIsCreatingCheckpoint] = useState<boolean>(false);
  const [checkpointNotice, setCheckpointNotice] = useState<string | null>(null);

  const loadLedgerData = useCallback(async () => {
    try {
      setIsLoading(true);
      setLoadError(null);
      const [auditRes, statRes, txRes] = await Promise.all([
        api.getBlockchainAudit(),
        api.getBlockchainStatus(),
        api
          .getTransactions({ page: '1', limit: '50', sortBy: 'date', sortOrder: 'desc' })
          .catch(() => ({
            transactions: [] as Transaction[],
          })),
      ]);

      const fetchedBlocks = auditRes?.blocks || [];
      setBlocks(fetchedBlocks);
      setRecords(auditRes?.records || []);
      setCheckpoints(auditRes?.checkpoints || []);
      setStatus(statRes || null);
      setTransactions(txRes.transactions || []);
      if (fetchedBlocks.length > 0) {
        setSelectedBlock((prev) =>
          prev
            ? fetchedBlocks.find((b) => b.blockNumber === prev.blockNumber) || fetchedBlocks[0]
            : fetchedBlocks[0]
        );
      }
      if (txRes.transactions && txRes.transactions.length > 0) {
        setSelectedTxId((prev) => prev || txRes.transactions[0].id);
      }
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load cryptographic audit chain.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLedgerData();
  }, [loadLedgerData]);

  const handleRunFullChainAudit = async () => {
    try {
      setIsAuditing(true);
      const res = await api.auditBlockchain();
      setAuditResult(res);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Chain audit failed.');
    } finally {
      setIsAuditing(false);
    }
  };

  const handleVerifyBlock = async (blockNum: number) => {
    try {
      setIsVerifyingBlock(true);
      const res = await api.verifyBlock(blockNum);
      setBlockVerificationResult(res);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Block verification failed.');
    } finally {
      setIsVerifyingBlock(false);
    }
  };

  const handleVerifySelectedTx = async (txIdOverride?: string) => {
    const targetId = txIdOverride || selectedTxId;
    if (!targetId) return;
    try {
      setIsVerifyingTx(true);
      const res = await api.verifyTransaction(targetId);
      setTxVerification(res);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Transaction verification failed.');
    } finally {
      setIsVerifyingTx(false);
    }
  };

  const handleInspectRecordHistory = async (recordId: string) => {
    try {
      const res = await api.getBlockchainRecordHistory(recordId);
      setHistoryModalData({ recordId: res.recordId, history: res.history });
    } catch {
      // ignore if genesis
    }
  };

  const handleRunSandbox = async (scenario: SandboxScenario = selectedScenario) => {
    try {
      setSelectedScenario(scenario);
      setIsRunningSandbox(true);
      const res = await api.runTamperSandbox(scenario);
      setSandboxResult(res);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Tamper sandbox execution failed.');
    } finally {
      setIsRunningSandbox(false);
    }
  };

  const handleCreateCheckpoint = async () => {
    try {
      setIsCreatingCheckpoint(true);
      setCheckpointNotice(null);
      const res = await api.createLedgerCheckpoint(externalRef.trim() || undefined);
      setCheckpoints((prev) => [res.checkpoint, ...prev]);
      setExternalRef('');
      setCheckpointNotice(
        `Signed checkpoint ${res.checkpoint.id} anchored at Block #${res.checkpoint.blockNumber}. Export JSON for external archiving.`
      );
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Failed to create signed checkpoint.');
    } finally {
      setIsCreatingCheckpoint(false);
    }
  };

  const handleDownloadCheckpoint = (cp: LedgerCheckpoint) => {
    const blob = new Blob([JSON.stringify(cp, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cipherledger-checkpoint-block-${cp.blockNumber}-${cp.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredBlocks = blocks.filter((b) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      String(b.blockNumber).includes(q) ||
      (b.merkleRoot && b.merkleRoot.toLowerCase().includes(q)) ||
      (b.records || []).some(
        (r) => r.recordId.toLowerCase().includes(q) || r.sha256Hash.toLowerCase().includes(q)
      )
    );
  });

  if (isLoading) {
    return (
      <div className="space-y-6 pb-12">
        <div className="h-7 w-72 rounded bg-[var(--cl-surface-2)] animate-pulse" />
        <MetricCardsGridSkeleton count={4} />
        <TableSkeleton rows={6} />
      </div>
    );
  }

  if (loadError) {
    return (
      <ErrorState
        title="Unable to load cryptographic audit ledger"
        description={loadError}
        onRetry={loadLedgerData}
      />
    );
  }

  const correctionCount = records.filter(
    (r) => (r.revisionNumber ?? 1) > 1 || r.eventType === 'TRANSACTION_CORRECTED'
  ).length;

  return (
    <div className="space-y-6 pb-12" data-testid="blockchain-audit-view">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold text-[var(--cl-text)] tracking-tight">
              Cryptographic Audit Chain
            </h1>
            <StatusBadge tone="positive">LOCAL SHA-256 · APPEND-ONLY</StatusBadge>
          </div>
          <p className="text-xs text-[var(--cl-text-secondary)] mt-1">
            Database-backed SHA-256 hash chain with exact monetary canonicalization, append-only correction lineage, and signed checkpoints.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="primary"
            size="sm"
            isLoading={isAuditing}
            leftIcon={<ShieldCheck className="w-3.5 h-3.5" />}
            onClick={handleRunFullChainAudit}
            data-testid="verify-full-chain-btn"
          >
            {isAuditing ? 'Auditing DB Chain...' : 'Verify Full Chain'}
          </Button>
          <Button
            variant="secondary"
            size="icon"
            aria-label="Refresh ledger state"
            onClick={loadLedgerData}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <MetricStatCard
          label="Chain Height"
          formattedValue={`#${status?.blockHeight ?? blocks.length}`}
          accent="primary"
          icon={<Layers className="w-4 h-4" />}
          helperText="Strictly sequential local blocks"
        />
        <MetricStatCard
          label="Your Anchored Records"
          formattedValue={String(records.length)}
          accent="ai"
          icon={<GitBranch className="w-4 h-4" />}
          helperText={
            correctionCount > 0
              ? `${correctionCount} append-only correction revision${correctionCount === 1 ? '' : 's'}`
              : 'Zero PII stored in digests'
          }
        />
        <MetricStatCard
          label="Chain Integrity"
          formattedValue={
            auditResult ? (auditResult.isValid ? 'Verified' : 'Violation') : 'Ready to Audit'
          }
          accent={
            auditResult ? (auditResult.isValid ? 'primary' : 'expense') : 'neutral'
          }
          icon={<ShieldCheck className="w-4 h-4" />}
          helperText={
            auditResult
              ? `${auditResult.blockCount} blocks checked (${auditResult.source || 'DATABASE'})`
              : 'Run live DB verification'
          }
        />
        <MetricStatCard
          label="Signed Checkpoints"
          formattedValue={String(checkpoints.length)}
          accent="neutral"
          icon={<Key className="w-4 h-4" />}
          helperText="HMAC-SHA256 exportable snapshots"
        />
      </div>

      {/* Full Chain Audit Banner */}
      {auditResult && (
        <div
          role="status"
          data-testid="full-chain-audit-result"
          className={`p-5 rounded-[var(--cl-radius-lg)] border space-y-3 ${
            auditResult.isValid
              ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary-border)]'
              : 'bg-[var(--cl-expense-subtle)] border-[var(--cl-expense-border)]'
          }`}
        >
          <div className="flex items-start gap-3">
            {auditResult.isValid ? (
              <CheckCircle2 className="w-5 h-5 text-[var(--cl-primary)] shrink-0 mt-0.5" />
            ) : (
              <XCircle className="w-5 h-5 text-[var(--cl-expense)] shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[var(--cl-text)]">
                {auditResult.isValid
                  ? `Full Database Audit Passed (${auditResult.blockCount} blocks verified)`
                  : `Integrity Violations Detected (${auditResult.failedBlocks?.length || 0} affected blocks)`}
              </h2>
              <p className="text-xs text-[var(--cl-text-secondary)] mt-0.5">
                Verified Genesis Block #0, sequential block numbering, parent hash links, intra-block record order, SHA-256 hex formatting, and append-only revision lineage directly against persisted storage.
              </p>
            </div>
          </div>

          <div className="pt-3 border-t border-[var(--cl-border)] space-y-1 font-mono text-[11px] text-[var(--cl-text-secondary)] max-h-40 overflow-y-auto">
            {(auditResult.violations && auditResult.violations.length > 0
              ? auditResult.violations
              : auditResult.auditDetails
            ).map((line, idx) => (
              <div key={idx} className="flex items-start gap-2">
                <span className="text-[var(--cl-text-muted)]">•</span>
                <span className="break-all">{line}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div
        role="tablist"
        aria-label="Cryptographic Audit Sections"
        className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-border)]"
      >
        {(
          [
            { id: 'explorer', label: 'Block Explorer', icon: Layers },
            { id: 'verify-record', label: 'Verify Transaction', icon: FileSearch },
            { id: 'sandbox', label: 'Isolated Tamper Lab', icon: ShieldAlert },
            { id: 'trust', label: 'Trust Model & Checkpoints', icon: Lock },
          ] as Array<{ id: AuditTab; label: string; icon: React.ElementType }>
        ).map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-testid={`audit-tab-${tab.id}`}
              onClick={() => {
                setActiveTab(tab.id);
                if (tab.id === 'sandbox' && !sandboxResult) {
                  handleRunSandbox('MODIFIED_AMOUNT');
                }
                if (tab.id === 'verify-record' && selectedTxId && !txVerification) {
                  handleVerifySelectedTx(selectedTxId);
                }
              }}
              className={`px-3.5 py-2 rounded-[var(--cl-radius-md)] text-xs font-semibold transition-colors cursor-pointer flex items-center gap-2 ${
                isActive
                  ? 'bg-[var(--cl-primary)] text-[var(--cl-primary-fg)]'
                  : 'text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: BLOCK EXPLORER */}
      {activeTab === 'explorer' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <FinancialCard
            title={`Persisted Blocks (${filteredBlocks.length})`}
            subtitle="Strictly ordered local SHA-256 chain"
            className="lg:col-span-1 space-y-4"
          >
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--cl-text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <TextInput
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by block #, record ID, or hash..."
                className="pl-8 text-xs"
              />
            </div>

            <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1">
              {filteredBlocks.map((blk) => {
                const isSelected = selectedBlock?.blockNumber === blk.blockNumber;
                return (
                  <button
                    key={blk.blockNumber}
                    type="button"
                    onClick={() => {
                      setSelectedBlock(blk);
                      setBlockVerificationResult(null);
                    }}
                    className={`w-full text-left p-3.5 rounded-[var(--cl-radius-md)] border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary-border)]'
                        : 'bg-[var(--cl-bg-elevated)] border-[var(--cl-border)] hover:border-[var(--cl-border-strong)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-[var(--cl-text)]">
                          Block #{blk.blockNumber}
                        </span>
                        {blk.blockNumber === 0 && <StatusBadge tone="info">GENESIS</StatusBadge>}
                      </div>
                      <span className="text-[11px] font-mono text-[var(--cl-text-muted)]">
                        {blk.transactionCount} rec
                      </span>
                    </div>
                    <p className="mt-1.5 font-mono text-[11px] text-[var(--cl-text-secondary)] truncate">
                      Root: {truncateHash(blk.merkleRoot, 10, 8)}
                    </p>
                    <p className="mt-1 font-mono text-[10px] text-[var(--cl-text-muted)]">
                      {formatDate(blk.timestamp)}
                    </p>
                  </button>
                );
              })}
            </div>
          </FinancialCard>

          <FinancialCard className="lg:col-span-2 space-y-5">
            {selectedBlock ? (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[var(--cl-border)]">
                  <div>
                    <span className="text-[11px] font-mono uppercase text-[var(--cl-primary)] font-semibold">
                      Block Dossier
                    </span>
                    <h2 className="text-lg font-bold font-mono text-[var(--cl-text)]">
                      Block #{selectedBlock.blockNumber}
                    </h2>
                  </div>

                  <Button
                    variant="secondary"
                    size="sm"
                    isLoading={isVerifyingBlock}
                    leftIcon={<CheckCircle2 className="w-3.5 h-3.5" />}
                    onClick={() => handleVerifyBlock(selectedBlock.blockNumber)}
                    data-testid="verify-single-block-btn"
                  >
                    Verify Block #{selectedBlock.blockNumber}
                  </Button>
                </div>

                {blockVerificationResult && (
                  <div
                    role="status"
                    data-testid="single-block-verification-result"
                    className={`p-4 rounded-[var(--cl-radius-md)] border text-xs font-mono space-y-1.5 ${
                      blockVerificationResult.isValid
                        ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary-border)] text-[var(--cl-text)]'
                        : 'bg-[var(--cl-expense-subtle)] border-[var(--cl-expense-border)] text-[var(--cl-text)]'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold">
                      {blockVerificationResult.isValid ? (
                        <CheckCircle2 className="w-4 h-4 text-[var(--cl-primary)]" />
                      ) : (
                        <XCircle className="w-4 h-4 text-[var(--cl-expense)]" />
                      )}
                      <span>
                        Block #{blockVerificationResult.blockNumber}:{' '}
                        {blockVerificationResult.isValid ? 'VALID' : 'INTEGRITY FAILED'}
                      </span>
                    </div>
                    {blockVerificationResult.details && blockVerificationResult.details.length > 0 ? (
                      blockVerificationResult.details.map((d, idx) => (
                        <p key={idx} className="text-[11px] text-[var(--cl-text-secondary)]">
                          • {d}
                        </p>
                      ))
                    ) : (
                      <>
                        <p className="text-[11px] text-[var(--cl-text-secondary)]">
                          • Parent link:{' '}
                          {blockVerificationResult.previousHash ===
                          blockVerificationResult.expectedPreviousHash
                            ? 'Matched parent block root'
                            : 'Parent hash mismatch'}
                        </p>
                        <p className="text-[11px] text-[var(--cl-text-secondary)]">
                          • Block digest:{' '}
                          {blockVerificationResult.merkleRoot ===
                          blockVerificationResult.recalculatedMerkleRoot
                            ? `Verified (${truncateHash(blockVerificationResult.merkleRoot, 12, 8)})`
                            : 'Digest mismatch'}
                        </p>
                        <p className="text-[11px] text-[var(--cl-text-secondary)]">
                          • Records verified: {blockVerificationResult.recordsVerified} /{' '}
                          {blockVerificationResult.transactionCount}
                        </p>
                      </>
                    )}
                  </div>
                )}

                <div className="space-y-3 font-mono text-xs">
                  <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-1">
                    <div className="flex justify-between text-[10px] uppercase text-[var(--cl-text-muted)]">
                      <span>Block Digest (Order-Sensitive SHA-256)</span>
                      <span className="text-[var(--cl-primary)]">Immutable Anchor</span>
                    </div>
                    <p className="text-[var(--cl-text)] break-all text-[11px] select-all">
                      {selectedBlock.merkleRoot}
                    </p>
                  </div>

                  <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-1">
                    <div className="flex justify-between text-[10px] uppercase text-[var(--cl-text-muted)]">
                      <span>Parent Block Hash (previousHash)</span>
                      <span>
                        {selectedBlock.blockNumber === 0
                          ? 'Genesis Zero Root'
                          : `Links to Block #${selectedBlock.blockNumber - 1}`}
                      </span>
                    </div>
                    <p className="text-[var(--cl-text-secondary)] break-all text-[11px] select-all">
                      {selectedBlock.previousHash}
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--cl-text-secondary)]">
                    Your Scoped Records in Block #{selectedBlock.blockNumber} (
                    {selectedBlock.records?.length || 0})
                  </h3>

                  {!selectedBlock.records || selectedBlock.records.length === 0 ? (
                    <p className="text-xs text-[var(--cl-text-muted)]">
                      This block anchors records belonging to system operations or other isolated tenants (redacted by multi-tenant policy).
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {selectedBlock.records.map((rec) => (
                        <div
                          key={rec.id}
                          className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <StatusBadge
                                tone={
                                  rec.eventType === 'TRANSACTION_CORRECTED'
                                    ? 'warning'
                                    : rec.eventType === 'TRANSACTION_REVERSED'
                                      ? 'negative'
                                      : 'positive'
                                }
                              >
                                {rec.eventType}
                              </StatusBadge>
                              <StatusBadge tone="neutral">
                                Rev #{rec.revisionNumber ?? 1}
                              </StatusBadge>
                              <span className="font-mono text-xs text-[var(--cl-text)]">
                                {rec.recordId}
                              </span>
                            </div>
                            <p className="font-mono text-[11px] text-[var(--cl-text-muted)] break-all">
                              SHA-256: {rec.sha256Hash}
                            </p>
                            {rec.correctionReason && (
                              <p className="text-xs text-[var(--cl-text-secondary)]">
                                Reason: {rec.correctionReason}
                              </p>
                            )}
                          </div>

                          {rec.recordId !== 'system-genesis-root' && (
                            <Button
                              variant="ghost"
                              size="sm"
                              leftIcon={<History className="w-3.5 h-3.5" />}
                              onClick={() => handleInspectRecordHistory(rec.recordId)}
                              className="shrink-0"
                            >
                              Lineage
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {historyModalData && (
                  <div
                    data-testid="record-revision-lineage"
                    className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface-2)] border border-[var(--cl-border-strong)] space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-bold text-[var(--cl-text)] font-mono">
                        Append-Only Revision Lineage: {historyModalData.recordId} (
                        {historyModalData.history.length} revision
                        {historyModalData.history.length === 1 ? '' : 's'})
                      </h4>
                      <button
                        type="button"
                        onClick={() => setHistoryModalData(null)}
                        className="text-xs text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                    <div className="space-y-2">
                      {historyModalData.history.map((rev) => (
                        <div
                          key={rev.id}
                          className="p-3 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-border)] font-mono text-[11px] space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--cl-text)]">
                              Rev #{rev.revisionNumber ?? 1} · Block #{rev.blockNumber} ·{' '}
                              {rev.eventType}
                            </span>
                            <span className="text-[var(--cl-text-muted)]">
                              {formatDate(rev.timestamp)}
                            </span>
                          </div>
                          <p className="text-[var(--cl-primary)] break-all">
                            Hash: {rev.sha256Hash}
                          </p>
                          {rev.previousRecordHash && (
                            <p className="text-[var(--cl-text-muted)] break-all">
                              Supersedes: {rev.previousRecordHash}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <EmptyState
                icon={<Layers className="w-6 h-6" />}
                title="Select a block to inspect"
                description="Choose any block on the left to inspect its SHA-256 parent link, digest, and anchored records."
              />
            )}
          </FinancialCard>
        </div>
      )}

      {/* TAB 2: INDIVIDUAL RECORD VERIFICATION */}
      {activeTab === 'verify-record' && (
        <div className="space-y-6">
          <FinancialCard
            title="Individual Transaction Cryptographic Verification"
            subtitle="Recomputes the exact canonical JSON payload and SHA-256 digest from your PostgreSQL record and checks it against the anchored audit block."
          >
            {transactions.length === 0 ? (
              <EmptyState
                icon={<FileSearch className="w-6 h-6" />}
                title="No transactions recorded yet"
                description="Create a transaction in the ledger to run individual SHA-256 canonical verification and inspect its append-only revision history."
              />
            ) : (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
                <div className="flex-1 space-y-1.5">
                  <label
                    htmlFor="verify-tx-select"
                    className="block text-xs font-semibold text-[var(--cl-text-secondary)]"
                  >
                    Select Ledger Transaction
                  </label>
                  <select
                    id="verify-tx-select"
                    value={selectedTxId}
                    onChange={(e) => setSelectedTxId(e.target.value)}
                    className="w-full h-9 px-3 text-xs rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] text-[var(--cl-text)] border border-[var(--cl-border-strong)]"
                  >
                    {transactions.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.date} · {t.description} ({formatCurrency(t.amount, currency)} ·{' '}
                        {t.category})
                      </option>
                    ))}
                  </select>
                </div>

                <Button
                  variant="primary"
                  size="md"
                  isLoading={isVerifyingTx}
                  leftIcon={<ShieldCheck className="w-4 h-4" />}
                  onClick={() => handleVerifySelectedTx()}
                  data-testid="verify-transaction-btn"
                >
                  Verify SHA-256 Proof
                </Button>
              </div>
            )}
          </FinancialCard>

          {txVerification && (
            <FinancialCard
              data-testid="tx-verification-result"
              className="space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  {txVerification.verified ? (
                    <CheckCircle2 className="w-5 h-5 text-[var(--cl-primary)]" />
                  ) : (
                    <AlertTriangle className="w-5 h-5 text-[var(--cl-expense)]" />
                  )}
                  <div>
                    <h3 className="text-sm font-bold text-[var(--cl-text)]">
                      {txVerification.verified
                        ? 'Cryptographic Proof Verified'
                        : 'Cryptographic Mismatch Detected'}
                    </h3>
                    <p className="text-xs text-[var(--cl-text-secondary)]">
                      {txVerification.diagnosticMessage}
                    </p>
                  </div>
                </div>
                <StatusBadge tone={txVerification.verified ? 'positive' : 'negative'}>
                  {txVerification.status} · Block #{txVerification.blockNumber}
                </StatusBadge>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono text-[11px]">
                <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-1">
                  <span className="text-[10px] uppercase text-[var(--cl-text-muted)] block">
                    Recomputed SHA-256 (Live DB Record)
                  </span>
                  <p className="text-[var(--cl-text)] break-all">{txVerification.recalculatedHash}</p>
                </div>
                <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-1">
                  <span className="text-[10px] uppercase text-[var(--cl-text-muted)] block">
                    Anchored Audit Digest (Rev #{txVerification.latestRevisionNumber ?? 1})
                  </span>
                  <p className="text-[var(--cl-primary)] break-all">
                    {txVerification.blockchainHash}
                  </p>
                </div>
              </div>

              {txVerification.canonicalPayload && (
                <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-1 font-mono text-[11px]">
                  <span className="text-[10px] uppercase text-[var(--cl-text-muted)] block">
                    Deterministic Canonical Payload (Exact Decimal + Sorted Keys)
                  </span>
                  <p className="text-[var(--cl-text-secondary)] break-all">
                    {txVerification.canonicalPayload}
                  </p>
                </div>
              )}

              {txVerification.revisionHistory && txVerification.revisionHistory.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-[var(--cl-border)]">
                  <h4 className="text-xs font-semibold text-[var(--cl-text)]">
                    Append-Only Revision History ({txVerification.revisionHistory.length} anchor
                    {txVerification.revisionHistory.length === 1 ? '' : 's'})
                  </h4>
                  <div className="space-y-2">
                    {txVerification.revisionHistory.map((rev) => (
                      <div
                        key={rev.id}
                        className="p-3 rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] font-mono text-[11px] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <span className="font-semibold text-[var(--cl-text)]">
                            Rev #{rev.revisionNumber} · Block #{rev.blockNumber} · {rev.eventType}
                          </span>
                          <p className="text-[var(--cl-text-muted)] break-all">
                            {rev.sha256Hash}
                          </p>
                          {rev.correctionReason && (
                            <p className="text-[var(--cl-text-secondary)] font-sans text-xs">
                              {rev.correctionReason}
                            </p>
                          )}
                        </div>
                        <span className="text-[var(--cl-text-muted)] shrink-0">
                          {formatDate(rev.timestamp)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </FinancialCard>
          )}
        </div>
      )}

      {/* TAB 3: ISOLATED TAMPER LAB */}
      {activeTab === 'sandbox' && (
        <div className="space-y-6">
          <FinancialCard
            title="Isolated Cryptographic Tamper Demonstration Sandbox"
            subtitle="Executes live SHA-256 verification attacks against ephemeral synthetic records in memory. Zero real user transactions or database blocks are modified."
            action={<StatusBadge tone="positive">ISOLATED · ZERO REAL DATA MUTATION</StatusBadge>}
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {SANDBOX_SCENARIOS.map((sc) => {
                const isSelected = selectedScenario === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    disabled={isRunningSandbox}
                    data-testid={`sandbox-scenario-${sc.id}`}
                    onClick={() => handleRunSandbox(sc.id)}
                    className={`text-left p-4 rounded-[var(--cl-radius-md)] border transition-colors cursor-pointer space-y-1.5 ${
                      isSelected
                        ? 'bg-[var(--cl-ai-subtle)] border-[var(--cl-ai-border)]'
                        : 'bg-[var(--cl-bg-elevated)] border-[var(--cl-border)] hover:border-[var(--cl-border-strong)]'
                    }`}
                  >
                    <p className="text-xs font-semibold text-[var(--cl-text)]">{sc.label}</p>
                    <p className="text-[11px] text-[var(--cl-text-muted)] leading-relaxed">
                      {sc.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </FinancialCard>

          {sandboxResult && (
            <FinancialCard
              data-testid="tamper-sandbox-result"
              className="space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone="negative">TAMPER DETECTED</StatusBadge>
                    <StatusBadge tone="positive">
                      Baseline Valid: {sandboxResult.baselineValid ? 'YES' : 'NO'}
                    </StatusBadge>
                    <StatusBadge tone="negative">
                      Tampered Valid: {sandboxResult.tamperedValid ? 'YES' : 'NO'}
                    </StatusBadge>
                  </div>
                  <h3 className="text-base font-bold text-[var(--cl-text)]">
                    {sandboxResult.title}
                  </h3>
                  <p className="text-xs text-[var(--cl-text-secondary)]">
                    {sandboxResult.summary}
                  </p>
                </div>
              </div>

              <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] space-y-1.5 font-mono text-xs">
                <p className="text-[11px] font-bold text-[var(--cl-expense)] uppercase">
                  Detected Cryptographic Violations (Failed Blocks:{' '}
                  {sandboxResult.failedBlocks.map((b) => `#${b}`).join(', ')})
                </p>
                {sandboxResult.detectedViolations.map((v, i) => (
                  <p key={i} className="text-[11px] text-[var(--cl-text)] break-all">
                    • {v}
                  </p>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 font-mono text-[11px]">
                <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-1.5">
                  <span className="text-[10px] uppercase font-semibold text-[var(--cl-primary)] block">
                    Synthetic Baseline State (Before)
                  </span>
                  <pre className="text-[var(--cl-text-secondary)] whitespace-pre-wrap break-all">
                    {JSON.stringify(sandboxResult.sampleBefore, null, 2)}
                  </pre>
                </div>
                <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-1.5">
                  <span className="text-[10px] uppercase font-semibold text-[var(--cl-expense)] block">
                    Synthetic Tampered State (After)
                  </span>
                  <pre className="text-[var(--cl-text-secondary)] whitespace-pre-wrap break-all">
                    {JSON.stringify(sandboxResult.sampleAfter, null, 2)}
                  </pre>
                </div>
              </div>
            </FinancialCard>
          )}
        </div>
      )}

      {/* TAB 4: TRUST MODEL & SIGNED CHECKPOINTS */}
      {activeTab === 'trust' && (
        <div className="space-y-6">
          <FinancialCard
            title="Trust Model & Cryptographic Assumptions"
            subtitle="Transparent architectural disclosure of what a local SHA-256 hash chain guarantees and its real threat boundaries"
          >
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-5">
              <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2">
                <Database className="w-4 h-4 text-[var(--cl-primary)]" />
                <h3 className="text-xs font-semibold text-[var(--cl-text)]">
                  Local Append-Only Storage
                </h3>
                <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">
                  Serialized via PostgreSQL advisory locks (
                  <code className="font-mono text-[11px] text-[var(--cl-text)]">
                    pg_advisory_xact_lock
                  </code>
                  ) so concurrent ledger commits stay strictly ordered and atomic.
                </p>
              </div>
              <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2">
                <Key className="w-4 h-4 text-[var(--cl-ai)]" />
                <h3 className="text-xs font-semibold text-[var(--cl-text)]">
                  Exact Monetary Canonicalization
                </h3>
                <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">
                  BigInt exact decimal formatting and deterministic key-sorted JSON ensure zero IEEE-754 rounding ambiguity across environments.
                </p>
              </div>
              <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2">
                <AlertTriangle className="w-4 h-4 text-[var(--cl-warning)]" />
                <h3 className="text-xs font-semibold text-[var(--cl-text)]">
                  Privileged DB Threat Boundary
                </h3>
                <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">
                  A local hash chain alone cannot stop an attacker with unrestricted DB write access from rewriting history from Block #0. Archive signed checkpoints externally.
                </p>
              </div>
            </div>

            <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--cl-text)]">
                <Info className="w-4 h-4 text-[var(--cl-info)]" />
                <span>Documented Security Assumptions</span>
              </div>
              <ul className="space-y-1.5 text-xs text-[var(--cl-text-secondary)] list-disc pl-5">
                {(status?.trustAssumptions || []).map((item, idx) => (
                  <li key={idx} className="leading-relaxed">
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </FinancialCard>

          <FinancialCard
            title="Signed Ledger Checkpoints (External Anchoring Ready)"
            subtitle="Create an HMAC-SHA256 signed snapshot of the current chain tip and export it to independent WORM or offline storage."
            data-testid="checkpoints-panel"
          >
            <div className="flex flex-col sm:flex-row gap-3 mb-4">
              <TextInput
                value={externalRef}
                onChange={(e) => setExternalRef(e.target.value)}
                placeholder="Optional external archive note or URI (e.g. s3://worm-audit/2026-08)"
                className="flex-1 text-xs"
              />
              <Button
                variant="primary"
                size="md"
                isLoading={isCreatingCheckpoint}
                leftIcon={<Key className="w-4 h-4" />}
                onClick={handleCreateCheckpoint}
                data-testid="create-checkpoint-btn"
              >
                Create Signed Checkpoint
              </Button>
            </div>

            {checkpointNotice && (
              <div
                role="status"
                className="mb-4 px-4 py-2.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-xs text-[var(--cl-primary)] font-medium"
              >
                {checkpointNotice}
              </div>
            )}

            {checkpoints.length === 0 ? (
              <EmptyState
                icon={<Key className="w-5 h-5" />}
                title="No signed checkpoints yet"
                description="Generate a signed checkpoint to capture the current chain height and Merkle root for independent verification."
              />
            ) : (
              <div className="space-y-2.5">
                {checkpoints.map((cp) => (
                  <div
                    key={cp.id}
                    className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1 font-mono text-[11px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-[var(--cl-text)]">
                          Block #{cp.blockNumber} ({cp.chainLength} blocks)
                        </span>
                        <StatusBadge tone={cp.signatureValid !== false ? 'positive' : 'negative'}>
                          {cp.signatureValid !== false ? 'HMAC VALID' : 'SIGNATURE INVALID'}
                        </StatusBadge>
                        <StatusBadge tone="neutral">{cp.anchorType}</StatusBadge>
                      </div>
                      <p className="text-[var(--cl-text-secondary)] break-all">
                        Root: {cp.merkleRoot}
                      </p>
                      <p className="text-[var(--cl-text-muted)] break-all">
                        Sig ({cp.signatureAlgorithm}): {truncateHash(cp.signature, 16, 12)} ·{' '}
                        {formatDate(cp.createdAt)}
                      </p>
                    </div>

                    <Button
                      variant="secondary"
                      size="sm"
                      leftIcon={<Download className="w-3.5 h-3.5" />}
                      onClick={() => handleDownloadCheckpoint(cp)}
                      className="shrink-0"
                    >
                      Export JSON
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </FinancialCard>
        </div>
      )}
    </div>
  );
};
