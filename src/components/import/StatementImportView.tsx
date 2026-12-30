import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  FileSpreadsheet,
  UploadCloud,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  Building2,
  ArrowRight,
  Download,
  Info,
  Check,
  RotateCcw,
  Columns,
  X,
  FileWarning,
  History,
} from 'lucide-react';
import { api } from '../../lib/api';
import { serializeCsv } from '../../lib/csvSafe';
import {
  FinancialAccount,
  ImportBatchRecord,
  StatementColumnMapping,
  StatementDateFormat,
  StatementPreviewResponse,
} from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { formatCurrency } from '../../lib/utils';
import {
  Button,
  CurrencyValue,
  EmptyState,
  FinancialCard,
  MetricStatCard,
  StatusBadge,
} from '../ui';

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const MAX_CLIENT_FILE_BYTES = 5 * 1024 * 1024;
const ALLOWED_EXTS = ['.csv', '.tsv', '.txt'];

export const StatementImportView: React.FC = () => {
  const { currency } = useAuth();
  const { pushToast } = useTheme();

  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [dateFormat, setDateFormat] = useState<StatementDateFormat>('AUTO');

  const [rawCSV, setRawCSV] = useState<string>('');
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [isPreviewing, setIsPreviewing] = useState<boolean>(false);
  const [previewResult, setPreviewResult] = useState<StatementPreviewResponse | null>(null);
  const [detectedHeadersFallback, setDetectedHeadersFallback] = useState<string[]>([]);

  const [columnMapping, setColumnMapping] = useState<StatementColumnMapping>({
    dateColumn: '',
    descriptionColumn: '',
    amountColumn: '',
    debitColumn: '',
    creditColumn: '',
    typeColumn: '',
    categoryColumn: '',
    currencyColumn: '',
  });
  const [showMappingEditor, setShowMappingEditor] = useState<boolean>(false);

  const [selectedRowIndices, setSelectedRowIndices] = useState<number[]>([]);
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [importBanner, setImportBanner] = useState<{
    message: string;
    importedCount: number;
    failedCount: number;
    batchId: string;
  } | null>(null);

  const [batches, setBatches] = useState<ImportBatchRecord[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState<boolean>(true);
  const [rollbackTarget, setRollbackTarget] = useState<ImportBatchRecord | null>(null);
  const [isRollingBack, setIsRollingBack] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeAccounts = useMemo(() => accounts.filter((a) => a.status !== 'CLOSED'), [accounts]);

  const accountById = useMemo(() => {
    const map = new Map<string, FinancialAccount>();
    for (const a of accounts) map.set(a.id, a);
    return map;
  }, [accounts]);

  const selectedAccount = selectedAccountId ? accountById.get(selectedAccountId) : undefined;
  const displayCurrency = selectedAccount?.currency || currency;

  const loadInitialData = useCallback(async () => {
    try {
      setIsLoadingHistory(true);
      const [accRes, batchRes] = await Promise.all([api.getAccounts(), api.getImportBatches()]);
      const accs: FinancialAccount[] = accRes.accounts || [];
      setAccounts(accs);
      const firstActive = accs.find((a) => a.status !== 'CLOSED');
      setSelectedAccountId((prev) =>
        prev && accs.some((a) => a.id === prev && a.status !== 'CLOSED')
          ? prev
          : firstActive?.id || ''
      );
      setBatches(batchRes.batches || []);
    } catch (err: any) {
      pushToast({ title: err?.message || 'Unable to load import history', variant: 'error' });
    } finally {
      setIsLoadingHistory(false);
    }
  }, [pushToast]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  const runPreview = async (opts?: {
    csvText?: string;
    base64?: string | null;
    name?: string;
    mappingOverride?: StatementColumnMapping;
    dateFormatOverride?: StatementDateFormat;
    accountIdOverride?: string;
  }) => {
    const effectiveCsv = opts?.csvText !== undefined ? opts.csvText : rawCSV;
    const effectiveBase64 = opts?.base64 !== undefined ? opts.base64 : fileBase64;
    const effectiveName = opts?.name !== undefined ? opts.name : fileName || 'statement.csv';
    const effectiveFmt = opts?.dateFormatOverride ?? dateFormat;
    const effectiveAccId =
      opts?.accountIdOverride !== undefined ? opts.accountIdOverride : selectedAccountId;

    if (!effectiveBase64 && !effectiveCsv.trim()) {
      setParseError('Upload a CSV/TSV statement file or paste statement rows first.');
      return;
    }

    try {
      setIsPreviewing(true);
      setParseError(null);
      setImportBanner(null);

      const customMappingPayload = opts?.mappingOverride
        ? Object.fromEntries(
            Object.entries(opts.mappingOverride).filter(([, v]) => Boolean(v && v.trim()))
          )
        : undefined;

      const res: StatementPreviewResponse = await api.previewCSV({
        csvContent: effectiveBase64 ? undefined : effectiveCsv,
        fileBase64: effectiveBase64 || undefined,
        fileName: effectiveName,
        accountId: effectiveAccId || undefined,
        dateFormat: effectiveFmt,
        customMapping: customMappingPayload,
      });

      setPreviewResult(res);
      setDetectedHeadersFallback(res.detectedHeaders || []);
      setColumnMapping({
        dateColumn: res.mapping.dateColumn || '',
        descriptionColumn: res.mapping.descriptionColumn || '',
        amountColumn: res.mapping.amountColumn || '',
        debitColumn: res.mapping.debitColumn || '',
        creditColumn: res.mapping.creditColumn || '',
        typeColumn: res.mapping.typeColumn || '',
        categoryColumn: res.mapping.categoryColumn || '',
        currencyColumn: res.mapping.currencyColumn || '',
      });

      const defaultSelected = (res.previewRows || [])
        .filter((r) => r.isValid && !r.isDuplicate)
        .map((r) => r.rowIndex);
      setSelectedRowIndices(defaultSelected);
    } catch (err: any) {
      setPreviewResult(null);
      setParseError(err?.message || 'Unable to parse statement file.');
      if (Array.isArray(err?.detectedHeaders)) {
        setDetectedHeadersFallback(err.detectedHeaders);
        setShowMappingEditor(true);
      }
    } finally {
      setIsPreviewing(false);
    }
  };

  const processFile = (file: File) => {
    setParseError(null);
    const lowerName = file.name.toLowerCase();
    const dotIdx = lowerName.lastIndexOf('.');
    const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';
    if (ext && !ALLOWED_EXTS.includes(ext)) {
      setParseError(
        `Unsupported file format "${ext}". Export a .csv, .tsv, or .txt statement from your bank.`
      );
      return;
    }
    if (file.size === 0) {
      setParseError('The selected statement file is empty.');
      return;
    }
    if (file.size > MAX_CLIENT_FILE_BYTES) {
      setParseError(
        'File exceeds the 5 MB limit. Split larger statements into smaller date ranges.'
      );
      return;
    }

    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (e) => {
      const buf = e.target?.result;
      if (!(buf instanceof ArrayBuffer)) {
        setParseError('Failed to read file bytes.');
        return;
      }
      const b64 = arrayBufferToBase64(buf);
      setFileBase64(b64);
      try {
        const previewText = new TextDecoder('utf-8', { fatal: false }).decode(buf.slice(0, 8192));
        setRawCSV(previewText);
      } catch {
        setRawCSV('');
      }
      runPreview({ base64: b64, name: file.name, csvText: '' });
    };
    reader.onerror = () => setParseError('Unable to read the selected file.');
    reader.readAsArrayBuffer(file);
  };

  const handleFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      processFile(e.dataTransfer.files[0]);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      processFile(e.target.files[0]);
      e.target.value = '';
    }
  };

  const loadSampleCSV = () => {
    const sample = `Date,Description,Amount,Type,Category
2026-04-02,"Trader Joe's Market, Downtown",128.45,EXPENSE,Groceries
2026-04-03,Blue Bottle Coffee,7.25,EXPENSE,Food
2026-04-05,Payroll Direct Deposit,4850.00,INCOME,Salary
2026-04-06,City Transit Pass,64.00,EXPENSE,Transport
2026-04-08,Cloud Backup Plan,14.99,EXPENSE,Subscriptions`;
    setFileName('sample_bank_statement.csv');
    setFileBase64(null);
    setRawCSV(sample);
    runPreview({ csvText: sample, base64: null, name: 'sample_bank_statement.csv' });
  };

  const handleCommitImport = async () => {
    if (!previewResult || selectedRowIndices.length === 0) return;

    const selectedSet = new Set(selectedRowIndices);
    const rowsToImport = previewResult.previewRows.filter(
      (r) => r.isValid && selectedSet.has(r.rowIndex)
    );
    if (rowsToImport.length === 0) {
      setParseError('Select at least one valid transaction row to import.');
      return;
    }

    const skippedCount = previewResult.previewRows.length - rowsToImport.length;

    try {
      setIsImporting(true);
      setParseError(null);
      const res = await api.confirmCSVImport(
        {
          accountId: selectedAccountId || undefined,
          fileName: previewResult.fileName,
          fileHash: previewResult.fileHash,
          detectedCurrency: previewResult.detectedCurrency,
          totalRows: previewResult.totalRows,
          skippedCount,
          rows: rowsToImport,
        },
        makeIdempotencyKey('stmt-import')
      );

      setImportBanner({
        message: res.message,
        importedCount: res.importedCount,
        failedCount: res.failedCount || 0,
        batchId: res.batch.id,
      });
      pushToast({
        title: `Imported ${res.importedCount} transaction(s) from ${previewResult.fileName}`,
        variant: 'success',
      });
      setPreviewResult(null);
      setRawCSV('');
      setFileBase64(null);
      setFileName('');
      setSelectedRowIndices([]);
      await loadInitialData();
    } catch (err: any) {
      setParseError(err?.message || 'Statement import commit failed.');
      pushToast({ title: err?.message || 'Statement import failed', variant: 'error' });
    } finally {
      setIsImporting(false);
    }
  };

  const handleConfirmRollback = async () => {
    if (!rollbackTarget) return;
    try {
      setIsRollingBack(true);
      const res = await api.rollbackImportBatch(
        rollbackTarget.id,
        makeIdempotencyKey(`stmt-rollback-${rollbackTarget.id}`)
      );
      pushToast({
        title: `Rolled back ${res.deletedCount} transaction(s) from ${rollbackTarget.fileName}`,
        variant: 'info',
      });
      setRollbackTarget(null);
      await loadInitialData();
    } catch (err: any) {
      pushToast({ title: err?.message || 'Failed to roll back batch', variant: 'error' });
    } finally {
      setIsRollingBack(false);
    }
  };

  const handleDownloadPreviewErrors = () => {
    if (!previewResult || previewResult.errors.length === 0) return;
    const csv = serializeCsv(
      ['RowNumber', 'Reason', 'RawDate', 'RawDescription', 'RawAmount'],
      previewResult.errors.map((e) => [
        e.rowIndex,
        e.reason,
        e.rawDate || '',
        e.rawDescription || '',
        e.rawAmount || '',
      ])
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `cipherledger-import-errors-${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleExportBatchCsv = async (batch: ImportBatchRecord) => {
    try {
      await api.downloadImportBatchCsv(batch.id, 'transactions');
      pushToast({ title: `Downloaded sanitized CSV for ${batch.fileName}`, variant: 'success' });
    } catch (err: any) {
      pushToast({ title: err?.message || 'Failed to export CSV', variant: 'error' });
    }
  };

  const activeBatchesCount = useMemo(
    () => batches.filter((b) => b.status === 'COMPLETED').length,
    [batches]
  );
  const totalImportedAcrossHistory = useMemo(
    () =>
      batches.filter((b) => b.status === 'COMPLETED').reduce((sum, b) => sum + b.importedCount, 0),
    [batches]
  );

  return (
    <div className="space-y-6" data-testid="statement-import-view">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[var(--cl-text)] tracking-tight">
            Statement Import &amp; Reconciliation
          </h1>
          <p className="text-xs sm:text-sm text-[var(--cl-text-secondary)] mt-1">
            Validate CSV/TSV bank statements, map columns, catch duplicates, and commit atomically
            with one-click rollback.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <Button
            variant="secondary"
            size="sm"
            onClick={loadInitialData}
            leftIcon={
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingHistory ? 'animate-spin' : ''}`} />
            }
          >
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={loadSampleCSV}
            leftIcon={<Download className="w-3.5 h-3.5" />}
            data-testid="load-sample-csv-btn"
          >
            Load Sample CSV
          </Button>
        </div>
      </div>

      {/* Local Processing Disclosure */}
      <div
        className="flex items-start gap-3 px-4 py-3 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface)] text-xs text-[var(--cl-text-secondary)]"
        role="note"
        data-testid="local-processing-banner"
      >
        <ShieldCheck className="w-4 h-4 text-[var(--cl-primary)] shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <span className="font-semibold text-[var(--cl-text)]">Local Statement Ingestion: </span>
          Bank statements are parsed locally by CipherLedger and are never uploaded to external
          third-party services. Supported formats: <code>.csv</code>, <code>.tsv</code>,{' '}
          <code>.txt</code> (max 5 MB / 2,500 rows per batch).
        </p>
      </div>

      {/* Success Banner */}
      {importBanner && (
        <div
          className="flex items-start justify-between gap-3 p-4 rounded-xl bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-xs"
          role="status"
          data-testid="import-success-banner"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-[var(--cl-primary)] shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-[var(--cl-text)]">{importBanner.message}</div>
              <p className="text-[var(--cl-text-secondary)] mt-0.5">
                Batch <code className="font-mono">{importBanner.batchId}</code> committed atomically
                ({importBanner.importedCount} imported
                {importBanner.failedCount > 0 ? `, ${importBanner.failedCount} failed` : ''}). You
                can roll back this batch anytime below.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setImportBanner(null)}
            aria-label="Dismiss import notice"
            className="text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Error Alert */}
      {parseError && (
        <div
          className="flex items-start justify-between gap-3 p-4 rounded-xl bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-xs text-[var(--cl-expense)]"
          role="alert"
          data-testid="import-error-alert"
        >
          <div className="flex items-start gap-2.5">
            <FileWarning className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{parseError}</span>
          </div>
          <button
            type="button"
            onClick={() => setParseError(null)}
            aria-label="Dismiss error"
            className="hover:opacity-80"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Upload & Configuration Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 space-y-4">
          <FinancialCard padding="md" className="space-y-4">
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleFileDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className="p-6 border-2 border-dashed border-[var(--cl-border-strong)] hover:border-[var(--cl-primary)] rounded-xl bg-[var(--cl-surface-2)] transition-colors cursor-pointer text-center space-y-2.5"
            >
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileSelect}
                accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
                className="hidden"
                data-testid="statement-file-input"
              />
              <div className="w-11 h-11 rounded-xl bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-[var(--cl-primary)] flex items-center justify-center mx-auto">
                <UploadCloud className="w-5 h-5" />
              </div>
              <div>
                <p className="text-sm font-semibold text-[var(--cl-text)]">
                  {fileName
                    ? `Selected: ${fileName}`
                    : 'Drop a bank CSV/TSV statement here, or browse'}
                </p>
                <p className="text-xs text-[var(--cl-text-muted)] mt-0.5">
                  Auto-detects comma, semicolon, tab, or pipe delimiters · UTF-8, UTF-16 &amp;
                  Latin-1
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="raw-csv-textarea"
                className="block text-xs font-semibold text-[var(--cl-text-secondary)]"
              >
                Or Paste Statement CSV / TSV Rows
              </label>
              <textarea
                id="raw-csv-textarea"
                rows={4}
                value={rawCSV}
                onChange={(e) => {
                  setRawCSV(e.target.value);
                  setFileBase64(null);
                  if (!fileName) setFileName('pasted_statement.csv');
                }}
                placeholder="Date,Description,Amount,Type,Category&#10;2026-04-01,Whole Foods Market,84.50,EXPENSE,Groceries"
                className="w-full p-3 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono text-xs focus:outline-none focus:border-[var(--cl-primary)]"
                data-testid="raw-csv-textarea"
              />
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] text-[var(--cl-text-muted)]">
                  Explicit confirmation is always required before transactions enter your ledger.
                </span>
                <Button
                  variant="primary"
                  size="sm"
                  isLoading={isPreviewing}
                  disabled={!rawCSV.trim() && !fileBase64}
                  onClick={() => runPreview()}
                  rightIcon={<ArrowRight className="w-3.5 h-3.5" />}
                  data-testid="parse-preview-btn"
                >
                  Parse &amp; Preview
                </Button>
              </div>
            </div>
          </FinancialCard>
        </div>

        {/* Target Account & Parser Options */}
        <FinancialCard
          title="Import Target & Options"
          subtitle="Choose destination ledger account and date conventions"
          padding="md"
          className="space-y-4"
        >
          <div className="space-y-3 text-xs">
            <div>
              <label
                htmlFor="import-target-account"
                className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
              >
                Destination Account
              </label>
              {activeAccounts.length > 0 ? (
                <select
                  id="import-target-account"
                  value={selectedAccountId}
                  onChange={(e) => setSelectedAccountId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
                >
                  {activeAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({acc.currency} ·{' '}
                      {formatCurrency(acc.currentBalance, acc.currency)})
                    </option>
                  ))}
                </select>
              ) : (
                <div className="p-2.5 rounded-xl bg-[var(--cl-warning-subtle)] border border-[var(--cl-warning-border)] text-[var(--cl-warning)]">
                  No active account found. Create an account first or import unlinked rows.
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="import-date-format"
                className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
              >
                Statement Date Format
              </label>
              <select
                id="import-date-format"
                value={dateFormat}
                onChange={(e) => setDateFormat(e.target.value as StatementDateFormat)}
                className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)]"
              >
                <option value="AUTO">Auto-detect (ISO / DMY / MDY)</option>
                <option value="YMD">YYYY-MM-DD (ISO 8601)</option>
                <option value="MDY">MM/DD/YYYY (US)</option>
                <option value="DMY">DD/MM/YYYY (International)</option>
              </select>
            </div>

            <div className="pt-3 border-t border-[var(--cl-border)] space-y-2 text-[11px] text-[var(--cl-text-secondary)]">
              <div className="flex items-start gap-2">
                <Building2 className="w-3.5 h-3.5 text-[var(--cl-primary)] shrink-0 mt-0.5" />
                <span>Account balance updates atomically with exact minor-unit decimal math.</span>
              </div>
              <div className="flex items-start gap-2">
                <Info className="w-3.5 h-3.5 text-[var(--cl-info)] shrink-0 mt-0.5" />
                <span>
                  Both ledger duplicates and intra-file duplicates are flagged and unchecked
                  automatically.
                </span>
              </div>
              <div className="flex items-start gap-2">
                <RotateCcw className="w-3.5 h-3.5 text-[var(--cl-warning)] shrink-0 mt-0.5" />
                <span>
                  Every committed batch can be rolled back atomically from Import History.
                </span>
              </div>
            </div>
          </div>
        </FinancialCard>
      </div>

      {/* Column Mapping Fallback or Editor */}
      {showMappingEditor && detectedHeadersFallback.length > 0 && (
        <FinancialCard
          title="Column Mapping Override"
          subtitle="Map your bank statement headers to CipherLedger transaction fields"
          padding="md"
          action={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowMappingEditor(false)}
              leftIcon={<X className="w-3.5 h-3.5" />}
            >
              Hide
            </Button>
          }
          data-testid="column-mapping-editor"
        >
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            {(
              [
                ['dateColumn', 'Date Column *'],
                ['descriptionColumn', 'Description Column *'],
                ['amountColumn', 'Amount Column'],
                ['debitColumn', 'Debit / Withdrawal'],
                ['creditColumn', 'Credit / Deposit'],
                ['typeColumn', 'Type Column'],
                ['categoryColumn', 'Category Column'],
                ['currencyColumn', 'Currency Column'],
              ] as const
            ).map(([field, label]) => (
              <div key={field}>
                <label className="block font-medium text-[var(--cl-text-secondary)] mb-1">
                  {label}
                </label>
                <select
                  value={columnMapping[field] || ''}
                  onChange={(e) =>
                    setColumnMapping((prev) => ({ ...prev, [field]: e.target.value }))
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                >
                  <option value="">— Auto / None —</option>
                  {detectedHeadersFallback.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          <div className="mt-4 flex justify-end">
            <Button
              variant="primary"
              size="sm"
              isLoading={isPreviewing}
              onClick={() => runPreview({ mappingOverride: columnMapping })}
            >
              Apply Column Mapping
            </Button>
          </div>
        </FinancialCard>
      )}

      {/* Statement Preview Panel */}
      {previewResult && (
        <FinancialCard
          title={`Statement Preview — ${previewResult.fileName}`}
          subtitle={`Encoding: ${previewResult.encoding} · Format: ${previewResult.detectedDateFormat} · Currency: ${previewResult.detectedCurrency || displayCurrency}${previewResult.truncatedRowCount > 0 ? ` · ${previewResult.truncatedRowCount} rows truncated beyond 2,500 limit` : ''}`}
          padding="md"
          action={
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowMappingEditor((v) => !v)}
                leftIcon={<Columns className="w-3.5 h-3.5" />}
                data-testid="toggle-mapping-btn"
              >
                Map Columns
              </Button>
              {previewResult.errors.length > 0 && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleDownloadPreviewErrors}
                  leftIcon={<Download className="w-3.5 h-3.5" />}
                >
                  Error CSV ({previewResult.errors.length})
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setPreviewResult(null);
                  setSelectedRowIndices([]);
                  setDetectedHeadersFallback([]);
                  setShowMappingEditor(false);
                }}
              >
                Clear
              </Button>
              <Button
                variant="primary"
                size="sm"
                isLoading={isImporting}
                disabled={selectedRowIndices.length === 0}
                onClick={handleCommitImport}
                leftIcon={<Check className="w-3.5 h-3.5" />}
                data-testid="confirm-import-btn"
              >
                Confirm &amp; Import ({selectedRowIndices.length})
              </Button>
            </div>
          }
          className="space-y-4"
        >
          {/* Currency Mismatch Warning */}
          {previewResult.currencyMismatchWarning && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--cl-warning-subtle)] border border-[var(--cl-warning-border)] text-xs text-[var(--cl-warning)]">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{previewResult.currencyMismatchWarning}</span>
            </div>
          )}

          {/* Summary Strip */}
          <div
            className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs"
            data-testid="import-preview-panel"
          >
            <div className="p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)]">
              <div className="text-[11px] text-[var(--cl-text-muted)]">Parsed Rows</div>
              <div className="font-mono font-bold text-sm text-[var(--cl-text)] mt-0.5">
                {previewResult.summary.totalRows}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)]">
              <div className="text-[11px] text-[var(--cl-text-muted)]">Ready to Import</div>
              <div className="font-mono font-bold text-sm text-[var(--cl-primary)] mt-0.5">
                {previewResult.summary.validCount}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)]">
              <div className="text-[11px] text-[var(--cl-text-muted)]">Duplicates Flagged</div>
              <div className="font-mono font-bold text-sm text-[var(--cl-warning)] mt-0.5">
                {previewResult.summary.duplicateCount}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)]">
              <div className="text-[11px] text-[var(--cl-text-muted)]">Invalid Rows</div>
              <div className="font-mono font-bold text-sm text-[var(--cl-expense)] mt-0.5">
                {previewResult.summary.invalidCount}
              </div>
            </div>
          </div>

          {/* Selection Controls */}
          <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setSelectedRowIndices(
                    previewResult.previewRows
                      .filter((r) => r.isValid && !r.isDuplicate)
                      .map((r) => r.rowIndex)
                  )
                }
                className="px-2.5 py-1 rounded-lg bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]"
              >
                Select Unique Valid
              </button>
              <button
                type="button"
                onClick={() => setSelectedRowIndices([])}
                className="px-2.5 py-1 rounded-lg bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]"
              >
                Deselect All
              </button>
            </div>
            <span className="text-[var(--cl-text-muted)]">
              {selectedRowIndices.length} of {previewResult.summary.totalRows} selected for commit
            </span>
          </div>

          {/* Preview Table */}
          <div className="border border-[var(--cl-border)] rounded-xl overflow-hidden">
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-[var(--cl-surface-2)] border-b border-[var(--cl-border)] text-[11px] uppercase tracking-wider text-[var(--cl-text-muted)]">
                  <tr>
                    <th className="py-2.5 px-3 font-semibold">Import</th>
                    <th className="py-2.5 px-3 font-semibold">Row</th>
                    <th className="py-2.5 px-3 font-semibold">Date</th>
                    <th className="py-2.5 px-3 font-semibold">Description</th>
                    <th className="py-2.5 px-3 font-semibold">Category</th>
                    <th className="py-2.5 px-3 font-semibold">Type</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Amount</th>
                    <th className="py-2.5 px-3 font-semibold">Validation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--cl-border)]">
                  {previewResult.previewRows.map((row) => {
                    const isChecked = selectedRowIndices.includes(row.rowIndex);
                    return (
                      <tr
                        key={row.rowIndex}
                        className={`hover:bg-[var(--cl-surface-hover)] ${
                          !row.isValid
                            ? 'bg-[var(--cl-expense-subtle)]/40'
                            : row.isDuplicate
                              ? 'bg-[var(--cl-warning-subtle)]/40'
                              : ''
                        }`}
                      >
                        <td className="py-2.5 px-3">
                          <input
                            type="checkbox"
                            disabled={!row.isValid}
                            checked={isChecked}
                            aria-label={`Select row ${row.rowIndex}`}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedRowIndices((prev) => [...prev, row.rowIndex]);
                              } else {
                                setSelectedRowIndices((prev) =>
                                  prev.filter((idx) => idx !== row.rowIndex)
                                );
                              }
                            }}
                            className="rounded accent-[var(--cl-primary)]"
                          />
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[var(--cl-text-muted)]">
                          {row.rowIndex}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[var(--cl-text-secondary)] whitespace-nowrap">
                          {row.parsedDate || row.rawDate || '—'}
                        </td>
                        <td className="py-2.5 px-3 max-w-xs">
                          <div className="font-medium text-[var(--cl-text)] truncate">
                            {row.rawDescription || '(Empty description)'}
                          </div>
                          {(row.duplicateReason || row.validationError) && (
                            <div className="text-[11px] text-[var(--cl-text-muted)] mt-0.5 truncate">
                              {row.validationError || row.duplicateReason}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <StatusBadge tone="neutral">{row.predictedCategory}</StatusBadge>
                        </td>
                        <td className="py-2.5 px-3">
                          <StatusBadge tone={row.type === 'INCOME' ? 'positive' : 'neutral'}>
                            {row.type}
                          </StatusBadge>
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                            row.type === 'INCOME'
                              ? 'text-[var(--cl-primary)]'
                              : 'text-[var(--cl-text)]'
                          }`}
                        >
                          {row.parsedAmount > 0
                            ? `${row.type === 'INCOME' ? '+' : '-'}${formatCurrency(row.parsedAmount, row.detectedCurrency || displayCurrency)}`
                            : '—'}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {!row.isValid ? (
                            <StatusBadge tone="negative">Invalid</StatusBadge>
                          ) : row.isIntraFileDuplicate ? (
                            <StatusBadge tone="warning">In-File Dup</StatusBadge>
                          ) : row.isDuplicate ? (
                            <StatusBadge tone="warning">Duplicate</StatusBadge>
                          ) : (
                            <StatusBadge tone="positive">Ready</StatusBadge>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </FinancialCard>
      )}

      {/* Import History KPIs & Rollback Panel */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <MetricStatCard
          label="Import Batches"
          formattedValue={String(batches.length)}
          helperText={`${activeBatchesCount} active · ${batches.length - activeBatchesCount} rolled back`}
          accent="neutral"
          icon={<History className="w-4 h-4" />}
        />
        <MetricStatCard
          label="Active Imported Rows"
          formattedValue={String(totalImportedAcrossHistory)}
          helperText="Persisted with batch provenance"
          accent="primary"
          icon={<FileSpreadsheet className="w-4 h-4" />}
        />
        <MetricStatCard
          label="CSV Export Defense"
          formattedValue="OWASP Safe"
          helperText="Formula prefixes (=, +, -, @) neutralized"
          accent="primary"
          icon={<ShieldCheck className="w-4 h-4" />}
        />
      </div>

      <FinancialCard
        title="Import History & Safe Rollback"
        subtitle="Audit committed statement batches, export formula-safe CSV copies, or roll back mistakes atomically"
        padding="md"
        data-testid="import-history-panel"
      >
        {batches.length === 0 ? (
          <EmptyState
            icon={<FileSpreadsheet className="w-6 h-6" />}
            title="No statement imports yet"
            description="Upload a CSV/TSV bank statement or click Load Sample CSV above to preview duplicate detection and commit your first batch."
          />
        ) : (
          <div className="border border-[var(--cl-border)] rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[var(--cl-surface-2)] border-b border-[var(--cl-border)] text-[11px] uppercase tracking-wider text-[var(--cl-text-muted)]">
                  <tr>
                    <th className="py-2.5 px-3 font-semibold">Statement File</th>
                    <th className="py-2.5 px-3 font-semibold">Account</th>
                    <th className="py-2.5 px-3 font-semibold">Rows</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Net Impact</th>
                    <th className="py-2.5 px-3 font-semibold">Status</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--cl-border)]">
                  {batches.map((batch) => {
                    const acc = batch.accountId ? accountById.get(batch.accountId) : undefined;
                    const batchCurrency = acc?.currency || batch.detectedCurrency || currency;
                    const isRolledBack = batch.status === 'ROLLED_BACK';
                    return (
                      <tr key={batch.id} className="hover:bg-[var(--cl-surface-hover)]">
                        <td className="py-3 px-3">
                          <div className="font-semibold text-[var(--cl-text)]">
                            {batch.fileName}
                          </div>
                          <div className="text-[11px] font-mono text-[var(--cl-text-muted)] mt-0.5">
                            {batch.id} · {batch.createdAt.slice(0, 10)}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-[var(--cl-text-secondary)]">
                          {acc ? acc.name : 'Unlinked'}
                        </td>
                        <td className="py-3 px-3 font-mono text-[var(--cl-text-secondary)]">
                          {batch.importedCount} imported
                          {batch.skippedCount > 0 ? ` · ${batch.skippedCount} skipped` : ''}
                          {batch.failedCount > 0 ? ` · ${batch.failedCount} failed` : ''}
                        </td>
                        <td className="py-3 px-3 text-right">
                          <CurrencyValue
                            amount={batch.netBalanceDelta}
                            currency={batchCurrency}
                            showSign
                            className={`text-xs font-semibold ${
                              batch.netBalanceDelta >= 0
                                ? 'text-[var(--cl-primary)]'
                                : 'text-[var(--cl-expense)]'
                            }`}
                          />
                        </td>
                        <td className="py-3 px-3">
                          <StatusBadge tone={isRolledBack ? 'neutral' : 'positive'}>
                            {isRolledBack ? 'Rolled Back' : 'Completed'}
                          </StatusBadge>
                        </td>
                        <td className="py-3 px-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={isRolledBack}
                              onClick={() => handleExportBatchCsv(batch)}
                              leftIcon={<Download className="w-3.5 h-3.5" />}
                            >
                              CSV
                            </Button>
                            <Button
                              variant="danger"
                              size="sm"
                              disabled={isRolledBack}
                              onClick={() => setRollbackTarget(batch)}
                              leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                              data-testid={`rollback-batch-${batch.id}`}
                            >
                              {isRolledBack ? 'Reverted' : 'Rollback'}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </FinancialCard>

      {/* Confirm Rollback Modal */}
      {rollbackTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm import batch rollback"
          data-testid="rollback-confirm-modal"
        >
          <div className="cl-card max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-[var(--cl-text)]">Roll Back Import Batch</h2>
              <button
                type="button"
                onClick={() => setRollbackTarget(null)}
                aria-label="Close rollback dialog"
                className="p-1 rounded-lg text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">
              This will atomically remove all surviving transactions from{' '}
              <strong className="text-[var(--cl-text)]">{rollbackTarget.fileName}</strong> (
              <code className="font-mono">{rollbackTarget.id}</code>) and restore the exact inverse
              balance adjustment on the linked account.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => setRollbackTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                isLoading={isRollingBack}
                onClick={handleConfirmRollback}
                data-testid="confirm-rollback-btn"
              >
                Confirm Rollback
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
