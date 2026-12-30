import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Receipt,
  UploadCloud,
  CheckCircle2,
  AlertTriangle,
  Link,
  RefreshCw,
  Trash2,
  FileText,
  Eye,
  ShieldCheck,
  Unlink,
  ExternalLink,
  X,
  Plus,
  Lock,
} from 'lucide-react';
import { api } from '../../lib/api';
import { ReceiptRecord, Transaction, FinancialAccount, TransactionCategory } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { formatCurrency } from '../../lib/utils';
import { scanReceiptWithTesseract, OcrProgressUpdate } from '../../lib/ocr/tesseractService';
import { MetricCardsGridSkeleton } from '../common/Skeleton';
import {
  Button,
  CurrencyValue,
  EmptyState,
  ErrorState,
  FinancialCard,
  MetricStatCard,
  StatusBadge,
  type BadgeTone,
} from '../ui';

const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf']);
const ALLOWED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.pdf'];

const RECEIPT_CATEGORIES: TransactionCategory[] = [
  'Groceries',
  'Food',
  'Shopping',
  'Transport',
  'Utilities',
  'Healthcare',
  'Entertainment',
  'Travel',
  'Education',
  'Bills',
  'Other',
];

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeConfidence(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  const pct = raw > 0 && raw <= 1 ? raw * 100 : raw;
  return Math.round(Math.min(100, Math.max(0, pct)));
}

function getConfidenceTone(pct: number): BadgeTone {
  if (pct >= 80) return 'positive';
  if (pct >= 65) return 'warning';
  return 'negative';
}

export const ReceiptsVaultView: React.FC = () => {
  const { currency } = useAuth();
  const { pushToast } = useTheme();

  const [receipts, setReceipts] = useState<ReceiptRecord[]>([]);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [summary, setSummary] = useState({
    totalReceipts: 0,
    needsReviewCount: 0,
    linkedCount: 0,
    unlinkedCount: 0,
  });
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [ocrProgress, setOcrProgress] = useState<OcrProgressUpdate | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Manual receipt / pasted OCR text drawer
  const [isManualModalOpen, setIsManualModalOpen] = useState<boolean>(false);
  const [manualText, setManualText] = useState<string>('');
  const [manualMerchant, setManualMerchant] = useState<string>('');
  const [manualAmount, setManualAmount] = useState<string>('');
  const [manualTax, setManualTax] = useState<string>('');
  const [manualDate, setManualDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [manualCategory, setManualCategory] = useState<TransactionCategory>('Groceries');
  const [manualMode, setManualMode] = useState<'text' | 'fields'>('text');

  // Review / edit modal state
  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptRecord | null>(null);
  const [editMerchant, setEditMerchant] = useState<string>('');
  const [editAmount, setEditAmount] = useState<string>('');
  const [editTax, setEditTax] = useState<string>('');
  const [editCurrency, setEditCurrency] = useState<string>(currency);
  const [editCategory, setEditCategory] = useState<TransactionCategory>('Groceries');
  const [editDate, setEditDate] = useState<string>('');
  const [isSavingEdit, setIsSavingEdit] = useState<boolean>(false);

  // Link modal state
  const [isLinkModalOpen, setIsLinkModalOpen] = useState<boolean>(false);
  const [selectedTxId, setSelectedTxId] = useState<string>('');
  const [createNewTx, setCreateNewTx] = useState<boolean>(true);
  const [linkAccountId, setLinkAccountId] = useState<string>('');
  const [confirmedReview, setConfirmedReview] = useState<boolean>(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [isLinking, setIsLinking] = useState<boolean>(false);

  // Delete confirmation modal
  const [deletingReceipt, setDeletingReceipt] = useState<ReceiptRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  const activeAccounts = useMemo(() => accounts.filter((a) => a.status !== 'CLOSED'), [accounts]);

  const fetchReceipts = useCallback(async () => {
    try {
      setIsLoading(true);
      setLoadError(null);
      const [res, accRes, txRes] = await Promise.all([
        api.getReceipts(),
        api.getAccounts(),
        api.getTransactions({ limit: '100' }),
      ]);
      setReceipts(res.receipts || []);
      setSummary(
        res.summary || {
          totalReceipts: 0,
          needsReviewCount: 0,
          linkedCount: 0,
          unlinkedCount: 0,
        }
      );
      const accs: FinancialAccount[] = accRes.accounts || [];
      setAccounts(accs);
      const firstActive = accs.find((a) => a.status !== 'CLOSED');
      setLinkAccountId((prev) =>
        prev && accs.some((a) => a.id === prev && a.status !== 'CLOSED')
          ? prev
          : firstActive?.id || ''
      );
      setTransactions(txRes.transactions || []);
    } catch (err: any) {
      setLoadError(err?.message || 'Unable to load Receipt Vault.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchReceipts();
  }, [fetchReceipts]);

  const handleOpenReceiptDetails = (rc: ReceiptRecord) => {
    setSelectedReceipt(rc);
    setEditMerchant(rc.merchant);
    setEditAmount(String(rc.amount));
    setEditTax(String(rc.tax || 0));
    setEditCurrency(rc.currency || currency);
    setEditCategory(rc.category);
    setEditDate(rc.date);
  };

  const handleFileUpload = async (file: File) => {
    setUploadError(null);
    const lower = file.name.toLowerCase();
    const dotIdx = lower.lastIndexOf('.');
    const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';

    if (
      (ext && !ALLOWED_EXTENSIONS.includes(ext)) ||
      (file.type && !ALLOWED_MIME_TYPES.has(file.type))
    ) {
      setUploadError(
        `Unsupported file "${file.name}". Upload PNG, JPEG, WebP, or PDF receipts (max 5 MB).`
      );
      return;
    }
    if (file.size === 0) {
      setUploadError('The selected receipt file is empty.');
      return;
    }
    if (file.size > MAX_RECEIPT_BYTES) {
      setUploadError('Receipt file exceeds the 5 MB security limit.');
      return;
    }

    setIsUploading(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const parts = result.split(',');
          resolve(parts.length > 1 ? parts[1] : result);
        };
        reader.onerror = () => reject(new Error('Unable to read receipt file bytes.'));
        reader.readAsDataURL(file);
      });

      let localExtracted: any = null;
      if (file.type.startsWith('image/')) {
        try {
          setOcrProgress({ status: 'Running local Tesseract.js OCR...', progress: 10 });
          localExtracted = await scanReceiptWithTesseract(file, currency, (prog) => {
            setOcrProgress(prog);
          });
        } catch {
          // Never fabricate a sample receipt — store encrypted proof for manual review!
          localExtracted = {
            merchant: 'Unidentified Receipt',
            date: new Date().toISOString().split('T')[0],
            totalAmount: 0,
            taxAmount: 0,
            currency,
            category: 'Other' as TransactionCategory,
            paymentMethod: 'Credit Card',
            confidence: 15,
            items: [],
            rawText: '',
          };
        }
      }

      const payload: Parameters<typeof api.uploadReceipt>[0] = {
        imageBase64: base64,
        mimeType: file.type || 'image/jpeg',
      };

      if (localExtracted) {
        payload.text = localExtracted.rawText || undefined;
        payload.extractedMerchant = localExtracted.merchant;
        payload.extractedDate = localExtracted.date;
        payload.extractedAmount = localExtracted.totalAmount;
        payload.extractedTax = localExtracted.taxAmount;
        payload.extractedCurrency = localExtracted.currency;
        payload.extractedCategory = localExtracted.category;
        payload.extractedPaymentMethod = localExtracted.paymentMethod;
        payload.extractedConfidence = localExtracted.confidence;
        payload.extractedItems = localExtracted.items;
      }

      const res = await api.uploadReceipt(payload);
      pushToast({
        title: res.needsReview
          ? 'Receipt stored in Vault — low confidence, review before linking'
          : 'Receipt stored in encrypted Vault',
        variant: res.needsReview ? 'warning' : 'success',
      });
      await fetchReceipts();
      if (res.receipt) {
        handleOpenReceiptDetails(res.receipt);
      }
    } catch (err: any) {
      setUploadError(err?.message || 'Receipt upload failed.');
    } finally {
      setIsUploading(false);
      setOcrProgress(null);
    }
  };

  const handleManualReceiptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploadError(null);
    try {
      setIsUploading(true);
      const res =
        manualMode === 'text'
          ? await api.uploadReceipt({ text: manualText.trim() })
          : await api.uploadReceipt({
              manualMerchant: manualMerchant.trim(),
              manualAmount: Number(manualAmount),
              manualTax: Number(manualTax || 0),
              manualDate,
              manualCurrency: currency,
              manualCategory,
            });
      setIsManualModalOpen(false);
      setManualText('');
      setManualMerchant('');
      setManualAmount('');
      setManualTax('');
      pushToast({
        title: res.needsReview
          ? 'Stored for manual verification before transaction creation'
          : 'Receipt saved to encrypted Vault',
        variant: res.needsReview ? 'warning' : 'success',
      });
      await fetchReceipts();
      if (res.receipt) handleOpenReceiptDetails(res.receipt);
    } catch (err: any) {
      setUploadError(err?.message || 'Unable to save receipt.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleSaveCorrections = async () => {
    if (!selectedReceipt) return;
    try {
      setIsSavingEdit(true);
      const res = await api.updateReceipt(selectedReceipt.id, {
        merchant: editMerchant.trim(),
        amount: Number(editAmount),
        tax: Number(editTax || 0),
        currency: editCurrency,
        category: editCategory,
        date: editDate,
      });
      setSelectedReceipt(res.receipt);
      pushToast({ title: 'Receipt verification edits saved', variant: 'success' });
      await fetchReceipts();
    } catch (err: any) {
      pushToast({ title: err?.message || 'Failed to update receipt', variant: 'error' });
    } finally {
      setIsSavingEdit(false);
    }
  };

  const openLinkDialog = (rc: ReceiptRecord) => {
    setSelectedReceipt(rc);
    setLinkError(null);
    setConfirmedReview(rc.processingStatus !== 'NEEDS_REVIEW');
    setCreateNewTx(true);
    setSelectedTxId('');
    setIsLinkModalOpen(true);
  };

  const handleLinkTransaction = async () => {
    if (!selectedReceipt) return;
    setLinkError(null);
    if (selectedReceipt.processingStatus === 'NEEDS_REVIEW' && !confirmedReview) {
      setLinkError('Confirm that you verified the merchant, date, and amount before proceeding.');
      return;
    }
    try {
      setIsLinking(true);
      await api.linkReceipt(
        selectedReceipt.id,
        {
          transactionId: createNewTx ? undefined : selectedTxId,
          createNewTransaction: createNewTx,
          accountId: linkAccountId || undefined,
          paymentMethod: selectedReceipt.paymentMethod || 'Credit Card',
          confirmedReview,
        },
        makeIdempotencyKey(`rcpt-link-${selectedReceipt.id}`)
      );
      pushToast({
        title: createNewTx
          ? `Confirmed and posted transaction for "${selectedReceipt.merchant}"`
          : `Attached receipt proof to transaction`,
        variant: 'success',
      });
      setIsLinkModalOpen(false);
      setSelectedReceipt(null);
      await fetchReceipts();
    } catch (err: any) {
      setLinkError(err?.message || 'Unable to link receipt.');
    } finally {
      setIsLinking(false);
    }
  };

  const handleUnlink = async (rc: ReceiptRecord) => {
    try {
      await api.unlinkReceipt(rc.id);
      pushToast({ title: `Unlinked "${rc.merchant}"`, variant: 'info' });
      await fetchReceipts();
      if (selectedReceipt?.id === rc.id) setSelectedReceipt(null);
    } catch (err: any) {
      pushToast({ title: err?.message || 'Unable to unlink receipt', variant: 'error' });
    }
  };

  const handleOpenAttachment = async (rc: ReceiptRecord) => {
    try {
      const tokenRes = await api.getReceiptDownloadToken(rc.id);
      window.open(tokenRes.downloadUrl, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      pushToast({ title: err?.message || 'Unable to open encrypted attachment', variant: 'error' });
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingReceipt) return;
    try {
      setIsDeleting(true);
      await api.deleteReceipt(deletingReceipt.id);
      pushToast({
        title: `Permanently deleted "${deletingReceipt.merchant}" and encrypted attachment`,
        variant: 'info',
      });
      if (selectedReceipt?.id === deletingReceipt.id) setSelectedReceipt(null);
      setDeletingReceipt(null);
      await fetchReceipts();
    } catch (err: any) {
      pushToast({ title: err?.message || 'Failed to delete receipt', variant: 'error' });
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="receipts-vault-view">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[var(--cl-text)] tracking-tight">
            Receipt Vault &amp; Local OCR
          </h1>
          <p className="text-xs sm:text-sm text-[var(--cl-text-secondary)] mt-1">
            Extract merchant, date, tax, and totals with Tesseract.js, store attachments AES-256-GCM
            encrypted, and confirm every transaction manually.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
          <input
            type="file"
            ref={fileInputRef}
            onChange={(e) => {
              if (e.target.files?.[0]) handleFileUpload(e.target.files[0]);
              e.target.value = '';
            }}
            accept="image/png,image/jpeg,image/webp,application/pdf"
            className="hidden"
            data-testid="receipt-vault-file-input"
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setIsManualModalOpen(true)}
            leftIcon={<Plus className="w-3.5 h-3.5" />}
            data-testid="manual-receipt-btn"
          >
            Paste Text / Manual
          </Button>
          <Button
            variant="primary"
            size="sm"
            isLoading={isUploading}
            onClick={() => fileInputRef.current?.click()}
            leftIcon={<UploadCloud className="w-3.5 h-3.5" />}
            data-testid="upload-receipt-btn"
          >
            {isUploading ? 'Processing OCR...' : 'Upload Receipt'}
          </Button>
        </div>
      </div>

      {/* Private Encrypted Storage Disclosure */}
      <div
        className="flex items-start gap-3 px-4 py-3 rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface)] text-xs text-[var(--cl-text-secondary)]"
        role="note"
      >
        <Lock className="w-4 h-4 text-[var(--cl-primary)] shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <span className="font-semibold text-[var(--cl-text)]">
            Encrypted Vault &amp; Confirmation Gate:{' '}
          </span>
          Uploaded PNG, JPEG, WebP, and PDF files (max 5 MB) are encrypted at rest in private
          storage and accessed only through expiring 60-second tokens. Uncertain OCR output is
          flagged <strong>Needs Review</strong> and never creates a transaction automatically.
        </p>
      </div>

      {/* OCR Progress Bar */}
      {ocrProgress && (
        <div className="p-4 rounded-xl bg-[var(--cl-surface)] border border-[var(--cl-primary-border)] space-y-2 text-xs">
          <div className="flex items-center justify-between text-[var(--cl-text)] font-medium">
            <span>{ocrProgress.status}</span>
            <span className="font-mono">{ocrProgress.progress}%</span>
          </div>
          <div className="h-1.5 rounded-full bg-[var(--cl-surface-2)] overflow-hidden">
            <div
              className="h-full bg-[var(--cl-primary)] transition-all duration-200"
              style={{ width: `${Math.max(8, ocrProgress.progress)}%` }}
            />
          </div>
        </div>
      )}

      {/* Upload Error Alert */}
      {uploadError && (
        <div
          className="flex items-start justify-between gap-3 p-4 rounded-xl bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-xs text-[var(--cl-expense)]"
          role="alert"
          data-testid="receipt-upload-error"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{uploadError}</span>
          </div>
          <button type="button" onClick={() => setUploadError(null)} aria-label="Dismiss error">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Summary KPIs */}
      {isLoading ? (
        <MetricCardsGridSkeleton count={4} />
      ) : loadError ? (
        <ErrorState
          title="Unable to load Receipt Vault"
          description={loadError}
          onRetry={fetchReceipts}
        />
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricStatCard
              label="Stored Receipts"
              formattedValue={String(summary.totalReceipts)}
              helperText="Encrypted document archive"
              accent="neutral"
              icon={<Receipt className="w-4 h-4" />}
            />
            <MetricStatCard
              label="Needs Review (< 70%)"
              formattedValue={String(summary.needsReviewCount)}
              helperText="Explicit verification required"
              accent={summary.needsReviewCount > 0 ? 'warning' : 'primary'}
              icon={<AlertTriangle className="w-4 h-4" />}
            />
            <MetricStatCard
              label="Linked to Ledger"
              formattedValue={String(summary.linkedCount)}
              helperText="Confirmed expense records"
              accent="primary"
              icon={<CheckCircle2 className="w-4 h-4" />}
            />
            <MetricStatCard
              label="Unlinked Proofs"
              formattedValue={String(summary.unlinkedCount)}
              helperText="Awaiting confirmation or link"
              accent="neutral"
              icon={<Link className="w-4 h-4" />}
            />
          </div>

          {receipts.length === 0 ? (
            <FinancialCard padding="lg">
              <EmptyState
                icon={<Receipt className="w-6 h-6" />}
                title="Your Receipt Vault is empty"
                description="Upload a PNG, JPEG, WebP, or PDF receipt (up to 5 MB) or paste receipt text to extract merchant, date, tax, and amount locally."
                actionLabel="Upload First Receipt"
                onAction={() => fileInputRef.current?.click()}
              />
            </FinancialCard>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {receipts.map((rc) => {
                const confPct = normalizeConfidence(rc.ocrConfidence);
                const needsReview = rc.processingStatus === 'NEEDS_REVIEW';
                const isLinked = rc.processingStatus === 'LINKED';
                const rcCurrency = rc.currency || currency;

                return (
                  <FinancialCard
                    key={rc.id}
                    padding="md"
                    className="flex flex-col justify-between gap-4 hover:border-[var(--cl-border-strong)]"
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-[var(--cl-text)] truncate">
                            {rc.merchant}
                          </h3>
                          <p className="text-xs text-[var(--cl-text-secondary)] font-mono mt-0.5">
                            {rc.date} · {rc.category}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {rc.hasAttachment && (
                            <button
                              type="button"
                              onClick={() => handleOpenAttachment(rc)}
                              aria-label={`Open encrypted proof for ${rc.merchant}`}
                              title="Open encrypted attachment (60s token)"
                              className="p-1.5 rounded-lg text-[var(--cl-text-muted)] hover:text-[var(--cl-primary)] hover:bg-[var(--cl-surface-2)]"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleOpenReceiptDetails(rc)}
                            aria-label={`Review ${rc.merchant}`}
                            className="p-1.5 rounded-lg text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingReceipt(rc)}
                            aria-label={`Delete ${rc.merchant}`}
                            className="p-1.5 rounded-lg text-[var(--cl-text-muted)] hover:text-[var(--cl-expense)] hover:bg-[var(--cl-expense-subtle)]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="p-3.5 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] flex items-center justify-between gap-2">
                        <div>
                          <div className="text-[11px] text-[var(--cl-text-muted)]">
                            Extracted Total
                          </div>
                          <CurrencyValue
                            amount={rc.amount}
                            currency={rcCurrency}
                            className="text-base font-bold text-[var(--cl-text)] mt-0.5 block"
                          />
                          {rc.tax > 0 && (
                            <div className="text-[11px] font-mono text-[var(--cl-text-muted)]">
                              Tax: {formatCurrency(rc.tax, rcCurrency)}
                            </div>
                          )}
                        </div>
                        <div className="text-right space-y-1">
                          <div className="text-[11px] text-[var(--cl-text-muted)]">
                            OCR Confidence
                          </div>
                          <StatusBadge tone={getConfidenceTone(confPct)}>{confPct}%</StatusBadge>
                        </div>
                      </div>

                      {rc.items && rc.items.length > 0 && (
                        <div className="text-[11px] text-[var(--cl-text-secondary)] space-y-1">
                          <div className="text-[10px] uppercase tracking-wider text-[var(--cl-text-muted)] font-semibold">
                            Line Items ({rc.items.length})
                          </div>
                          {rc.items.slice(0, 3).map((it: any, idx: number) => (
                            <div key={idx} className="flex justify-between gap-2">
                              <span className="truncate">{it.description || it.name}</span>
                              <span className="font-mono shrink-0">
                                {formatCurrency(Number(it.total ?? it.price ?? 0), rcCurrency)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="pt-3 border-t border-[var(--cl-border)] flex items-center justify-between gap-2">
                      {isLinked ? (
                        <StatusBadge tone="positive">Linked</StatusBadge>
                      ) : needsReview ? (
                        <StatusBadge tone="warning">Needs Review</StatusBadge>
                      ) : (
                        <StatusBadge tone="neutral">Unlinked</StatusBadge>
                      )}

                      {isLinked ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleUnlink(rc)}
                          leftIcon={<Unlink className="w-3.5 h-3.5" />}
                        >
                          Unlink
                        </Button>
                      ) : (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => openLinkDialog(rc)}
                          leftIcon={<Link className="w-3.5 h-3.5" />}
                          data-testid={`link-receipt-btn-${rc.id}`}
                        >
                          Review &amp; Link
                        </Button>
                      )}
                    </div>
                  </FinancialCard>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Manual Receipt / Raw OCR Text Modal */}
      {isManualModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Add receipt text or manual details"
          data-testid="manual-receipt-modal"
        >
          <div className="cl-card max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--cl-border)]">
              <h2 className="text-base font-bold text-[var(--cl-text)]">
                Add Receipt via Text or Manual Entry
              </h2>
              <button
                type="button"
                onClick={() => setIsManualModalOpen(false)}
                aria-label="Close manual receipt modal"
                className="p-1 text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <button
                type="button"
                onClick={() => setManualMode('text')}
                className={`px-3 py-2 rounded-xl border font-medium ${
                  manualMode === 'text'
                    ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-subtle)] text-[var(--cl-text)]'
                    : 'border-[var(--cl-border)] bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)]'
                }`}
              >
                Parse Receipt Text
              </button>
              <button
                type="button"
                onClick={() => setManualMode('fields')}
                className={`px-3 py-2 rounded-xl border font-medium ${
                  manualMode === 'fields'
                    ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-subtle)] text-[var(--cl-text)]'
                    : 'border-[var(--cl-border)] bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)]'
                }`}
              >
                Enter Fields Manually
              </button>
            </div>

            <form onSubmit={handleManualReceiptSubmit} className="space-y-3 text-xs">
              {manualMode === 'text' ? (
                <div>
                  <label
                    htmlFor="manual-receipt-text"
                    className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                  >
                    Raw Receipt / Email Invoice Text
                  </label>
                  <textarea
                    id="manual-receipt-text"
                    rows={5}
                    required
                    value={manualText}
                    onChange={(e) => setManualText(e.target.value)}
                    placeholder="Paste receipt lines (merchant, date, tax, total)..."
                    className="w-full p-3 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono focus:outline-none focus:border-[var(--cl-primary)]"
                  />
                </div>
              ) : (
                <>
                  <div>
                    <label
                      htmlFor="manual-merchant-input"
                      className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                    >
                      Merchant Name
                    </label>
                    <input
                      id="manual-merchant-input"
                      type="text"
                      required
                      value={manualMerchant}
                      onChange={(e) => setManualMerchant(e.target.value)}
                      placeholder="e.g. Trader Joe's"
                      className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="manual-amount-input"
                        className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                      >
                        Total ({currency})
                      </label>
                      <input
                        id="manual-amount-input"
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        value={manualAmount}
                        onChange={(e) => setManualAmount(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="manual-tax-input"
                        className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                      >
                        Tax ({currency})
                      </label>
                      <input
                        id="manual-tax-input"
                        type="number"
                        step="0.01"
                        min="0"
                        value={manualTax}
                        onChange={(e) => setManualTax(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="manual-date-input"
                        className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                      >
                        Date
                      </label>
                      <input
                        id="manual-date-input"
                        type="date"
                        required
                        value={manualDate}
                        onChange={(e) => setManualDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="manual-cat-select"
                        className="block font-semibold text-[var(--cl-text-secondary)] mb-1"
                      >
                        Category
                      </label>
                      <select
                        id="manual-cat-select"
                        value={manualCategory}
                        onChange={(e) => setManualCategory(e.target.value as TransactionCategory)}
                        className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                      >
                        {RECEIPT_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <Button variant="ghost" size="sm" onClick={() => setIsManualModalOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isLoading={isUploading}
                  data-testid="submit-manual-receipt-btn"
                >
                  Save to Vault
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Review / Edit Receipt Modal */}
      {selectedReceipt && !isLinkModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label="Receipt OCR verification"
          data-testid="receipt-detail-modal"
        >
          <div className="cl-card max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--cl-border)]">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-[var(--cl-text)]">
                  Receipt OCR Verification
                </h2>
                <StatusBadge
                  tone={getConfidenceTone(normalizeConfidence(selectedReceipt.ocrConfidence))}
                >
                  {normalizeConfidence(selectedReceipt.ocrConfidence)}% confidence
                </StatusBadge>
              </div>
              <button
                type="button"
                onClick={() => setSelectedReceipt(null)}
                aria-label="Close receipt details"
                className="p-1 text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {selectedReceipt.processingStatus === 'NEEDS_REVIEW' && (
              <div className="p-3 rounded-xl bg-[var(--cl-warning-subtle)] border border-[var(--cl-warning-border)] text-xs text-[var(--cl-warning)] flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Low OCR confidence or missing total detected. Verify and save corrections below
                  before linking to a financial transaction.
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-3">
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Merchant
                  </label>
                  <input
                    type="text"
                    value={editMerchant}
                    onChange={(e) => setEditMerchant(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                      Total
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={editAmount}
                      onChange={(e) => setEditAmount(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                      Tax
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={editTax}
                      onChange={(e) => setEditTax(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                      Currency
                    </label>
                    <select
                      value={editCurrency}
                      onChange={(e) => setEditCurrency(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                    >
                      <option value="USD">USD</option>
                      <option value="INR">INR</option>
                      <option value="EUR">EUR</option>
                      <option value="GBP">GBP</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                      Date
                    </label>
                    <input
                      type="date"
                      value={editDate}
                      onChange={(e) => setEditDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                      Category
                    </label>
                    <select
                      value={editCategory}
                      onChange={(e) => setEditCategory(e.target.value as TransactionCategory)}
                      className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                    >
                      {RECEIPT_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <Button
                  variant="secondary"
                  size="sm"
                  isLoading={isSavingEdit}
                  onClick={handleSaveCorrections}
                  className="w-full"
                >
                  Save Verified Corrections
                </Button>
              </div>

              <div className="space-y-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--cl-text-muted)] flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5" />
                  Extracted Text Buffer
                </div>
                <pre className="p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-[11px] font-mono text-[var(--cl-text-secondary)] whitespace-pre-wrap max-h-48 overflow-y-auto">
                  {selectedReceipt.ocrText || 'No raw OCR text captured.'}
                </pre>
              </div>
            </div>

            <div className="pt-3 border-t border-[var(--cl-border)] flex items-center justify-between gap-2">
              <span className="text-[11px] font-mono text-[var(--cl-text-muted)]">
                {selectedReceipt.id}
              </span>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => setSelectedReceipt(null)}>
                  Close
                </Button>
                {selectedReceipt.processingStatus !== 'LINKED' && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => openLinkDialog(selectedReceipt)}
                  >
                    Link to Transaction
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Link Receipt Modal with Mandatory Confirmation Gate */}
      {isLinkModalOpen && selectedReceipt && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm receipt transaction link"
          data-testid="receipt-link-modal"
        >
          <div className="cl-card max-w-md w-full p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--cl-border)]">
              <h2 className="text-base font-bold text-[var(--cl-text)]">
                Confirm Receipt to Ledger
              </h2>
              <button
                type="button"
                onClick={() => setIsLinkModalOpen(false)}
                aria-label="Close link dialog"
                className="p-1 text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {linkError && (
              <div className="p-3 rounded-xl bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-[var(--cl-expense)]">
                {linkError}
              </div>
            )}

            <div className="p-3.5 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] space-y-1">
              <div className="font-semibold text-[var(--cl-text)] text-sm">
                {selectedReceipt.merchant}
              </div>
              <div className="font-mono text-[var(--cl-text-secondary)]">
                {formatCurrency(selectedReceipt.amount, selectedReceipt.currency || currency)} ·{' '}
                {selectedReceipt.date} · {normalizeConfidence(selectedReceipt.ocrConfidence)}% OCR
              </div>
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2 cursor-pointer text-[var(--cl-text)]">
                <input
                  type="radio"
                  name="linkMode"
                  checked={createNewTx}
                  onChange={() => setCreateNewTx(true)}
                  className="accent-[var(--cl-primary)]"
                />
                <span>Create new expense transaction from this receipt</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-[var(--cl-text)]">
                <input
                  type="radio"
                  name="linkMode"
                  checked={!createNewTx}
                  onChange={() => setCreateNewTx(false)}
                  className="accent-[var(--cl-primary)]"
                />
                <span>Attach proof to an existing transaction</span>
              </label>
            </div>

            {createNewTx ? (
              <div>
                <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                  Debit Account
                </label>
                <select
                  value={linkAccountId}
                  onChange={(e) => setLinkAccountId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                >
                  {activeAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} ({formatCurrency(acc.currentBalance, acc.currency)})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                  Existing Transaction
                </label>
                <select
                  value={selectedTxId}
                  onChange={(e) => setSelectedTxId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono"
                >
                  <option value="">Select transaction...</option>
                  {transactions.map((tx) => (
                    <option key={tx.id} value={tx.id}>
                      {tx.date} · {tx.description} ({formatCurrency(tx.amount, currency)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--cl-warning-subtle)] border border-[var(--cl-warning-border)] text-[var(--cl-text)] cursor-pointer">
              <input
                type="checkbox"
                checked={confirmedReview}
                onChange={(e) => setConfirmedReview(e.target.checked)}
                className="mt-0.5 accent-[var(--cl-primary)]"
                data-testid="confirm-ocr-review-checkbox"
              />
              <span>
                I have reviewed and confirmed the merchant, date, tax, and total amount on this
                receipt.
              </span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => setIsLinkModalOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                isLoading={isLinking}
                disabled={!confirmedReview || (!createNewTx && !selectedTxId)}
                onClick={handleLinkTransaction}
                leftIcon={<ShieldCheck className="w-3.5 h-3.5" />}
                data-testid="commit-receipt-link-btn"
              >
                Confirm &amp; Commit
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingReceipt && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm receipt deletion"
          data-testid="delete-receipt-modal"
        >
          <div className="cl-card max-w-sm w-full p-6 space-y-4">
            <h2 className="text-base font-bold text-[var(--cl-text)]">Delete Receipt Proof</h2>
            <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">
              Permanently remove{' '}
              <strong className="text-[var(--cl-text)]">{deletingReceipt.merchant}</strong> and its
              encrypted attachment from the Receipt Vault? Any previously posted ledger transaction
              remains intact.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => setDeletingReceipt(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                isLoading={isDeleting}
                onClick={handleConfirmDelete}
                data-testid="confirm-delete-receipt-btn"
              >
                Delete Permanently
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
