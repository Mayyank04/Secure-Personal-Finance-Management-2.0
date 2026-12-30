import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  Camera,
  UploadCloud,
  FileText,
  AlertTriangle,
  AlertCircle,
  X,
  RefreshCw,
  ShieldCheck,
  Lock,
  Plus,
  Trash2,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
  ArrowRight,
  Info,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { api } from '../../lib/api';
import { formatCurrency } from '../../lib/utils';
import { FinancialAccount, TransactionCategory, PaymentMethod, ReceiptItem } from '../../types';
import { scanReceiptWithTesseract, OcrProgressUpdate } from '../../lib/ocr/tesseractService';
import { parseReceiptText, ParsedReceiptData } from '../../lib/ocr/receiptParser';
import { Button, StatusBadge } from '../ui';

interface ReceiptScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onTransactionCreated: () => void;
}

const MAX_SCAN_FILE_BYTES = 5 * 1024 * 1024;
const ALLOWED_SCAN_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ALLOWED_SCAN_EXT = ['.png', '.jpg', '.jpeg', '.webp'];

const SAMPLE_RECEIPTS = [
  {
    title: 'Target Retail Store (USD)',
    category: 'Shopping' as TransactionCategory,
    amount: 84.5,
    tax: 6.75,
    currency: 'USD',
    text: `TARGET STORES #1892
Seattle, WA
2026-04-12 14:32
--------------------------------
Wireless Ergonomic Mouse    29.99
USB-C Fast Cable 2m         14.50
Notebook 3-Pack             12.00
Coffee Beans Dark Roast     21.26
--------------------------------
Subtotal:                   77.75
Sales Tax (8.65%):           6.75
TOTAL DUE:                 $84.50
Payment: Visa Contactless *9182`,
  },
  {
    title: 'Cafe Coffee Day (INR)',
    category: 'Food' as TransactionCategory,
    amount: 485,
    tax: 24.25,
    currency: 'INR',
    text: `CAFE COFFEE DAY
MG ROAD BRANCH, BANGALORE
Date: 2026-04-10 16:45
--------------------------------
Cafe Frappe                 210.00
Garlic Bread w Cheese       175.00
Almond Biscotti             100.00
--------------------------------
Subtotal:                   485.00
CGST 2.5% + SGST 2.5%:       24.25
TOTAL AMOUNT DUE:          ₹485.00
Paid via: UPI / QR Scan`,
  },
];

const CATEGORIES: TransactionCategory[] = [
  'Food',
  'Groceries',
  'Transport',
  'Shopping',
  'Entertainment',
  'Bills',
  'Utilities',
  'Healthcare',
  'Education',
  'Travel',
  'Subscriptions',
  'Rent',
  'Other',
];

const PAYMENT_METHODS: PaymentMethod[] = [
  'Credit Card',
  'Debit Card',
  'UPI / Instant Transfer',
  'Bank Transfer',
  'Cash',
  'Net Banking',
];

export const ReceiptScannerModal: React.FC<ReceiptScannerModalProps> = ({
  isOpen,
  onClose,
  onTransactionCreated,
}) => {
  const { currency } = useAuth();
  const { pushToast } = useTheme();

  const [step, setStep] = useState<'upload' | 'scanning' | 'review'>('upload');
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [accountId, setAccountId] = useState<string>('');
  const [saveToVault, setSaveToVault] = useState<boolean>(true);
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [fileMime, setFileMime] = useState<string>('image/jpeg');
  const [ocrProgress, setOcrProgress] = useState<OcrProgressUpdate>({
    status: 'Initializing local OCR...',
    progress: 0,
  });
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [merchant, setMerchant] = useState<string>('');
  const [date, setDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [amount, setAmount] = useState<number>(0);
  const [taxAmount, setTaxAmount] = useState<number>(0);
  const [detectedCurrency, setDetectedCurrency] = useState<string>(currency || 'USD');
  const [category, setCategory] = useState<TransactionCategory>('Shopping');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Credit Card');
  const [items, setItems] = useState<ReceiptItem[]>([]);
  const [confidence, setConfidence] = useState<number>(0);
  const [isLowConfidence, setIsLowConfidence] = useState<boolean>(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [notes, setNotes] = useState<string>('');
  const [rawOcrText, setRawOcrText] = useState<string>('');
  const [confirmedReview, setConfirmedReview] = useState<boolean>(false);

  const [showRawText, setShowRawText] = useState<boolean>(false);
  const [isCopiedRaw, setIsCopiedRaw] = useState<boolean>(false);
  const [showManualTextInput, setShowManualTextInput] = useState<boolean>(false);
  const [manualText, setManualText] = useState<string>('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const activeAccounts = useMemo(() => accounts.filter((a) => a.status !== 'CLOSED'), [accounts]);

  useEffect(() => {
    if (isOpen) {
      setStep('upload');
      setErrorMsg(null);
      setFileBase64(null);
      setShowManualTextInput(false);
      setManualText('');
      setConfirmedReview(false);
      api
        .getAccounts()
        .then((res) => {
          const accs: FinancialAccount[] = res.accounts || [];
          setAccounts(accs);
          const firstActive = accs.find((a) => a.status !== 'CLOSED');
          if (firstActive) setAccountId(firstActive.id);
        })
        .catch(() => {});
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const populateReviewData = (parsed: ParsedReceiptData) => {
    setMerchant(parsed.merchant === 'Store / Merchant' ? '' : parsed.merchant || '');
    setDate(parsed.date || new Date().toISOString().split('T')[0]);
    setAmount(parsed.totalAmount || 0);
    setTaxAmount(parsed.taxAmount || 0);
    setDetectedCurrency(parsed.currency || currency || 'USD');
    setCategory(parsed.category || 'Shopping');
    setPaymentMethod(parsed.paymentMethod || 'Credit Card');
    setItems(parsed.items || []);
    setConfidence(parsed.confidence || 15);
    setIsLowConfidence(parsed.isLowConfidence || parsed.totalAmount <= 0 || parsed.confidence < 70);
    setWarnings(parsed.warnings || []);
    setNotes(parsed.notes || 'Processed via on-device Tesseract.js OCR');
    setRawOcrText(parsed.rawText || '');
    setConfirmedReview(false);
    setIsProcessing(false);
    setStep('review');
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    const lower = file.name.toLowerCase();
    const dotIdx = lower.lastIndexOf('.');
    const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';

    if (
      (ext && !ALLOWED_SCAN_EXT.includes(ext)) ||
      (file.type && !ALLOWED_SCAN_MIME.has(file.type))
    ) {
      setErrorMsg(
        `Invalid receipt image "${file.name}". Only PNG, JPEG, and WebP images up to 5 MB are supported for browser OCR.`
      );
      return;
    }
    if (file.size === 0) {
      setErrorMsg('Selected image file is empty.');
      return;
    }
    if (file.size > MAX_SCAN_FILE_BYTES) {
      setErrorMsg(
        'Image exceeds the 5 MB limit. Compress or crop the receipt photo and try again.'
      );
      return;
    }

    setFileMime(file.type || 'image/jpeg');
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      setFileBase64(result.includes(',') ? result.split(',')[1] : result);
    };
    reader.readAsDataURL(file);

    processImageLocally(file);
  };

  const processImageLocally = async (file: File) => {
    setIsProcessing(true);
    setStep('scanning');
    setErrorMsg(null);
    setOcrProgress({ status: 'Starting local browser OCR...', progress: 10 });

    try {
      const parsedData = await scanReceiptWithTesseract(file, currency, (prog) => {
        setOcrProgress(prog);
      });
      populateReviewData(parsedData);
    } catch {
      // NEVER substitute a fake sample receipt when real OCR fails!
      setErrorMsg(
        'On-device OCR could not read text from this image. Enter the receipt details manually below before saving.'
      );
      populateReviewData({
        merchant: '',
        date: new Date().toISOString().split('T')[0],
        totalAmount: 0,
        taxAmount: 0,
        currency: currency || 'USD',
        currencySymbol: currency === 'INR' ? '₹' : '$',
        category: 'Other',
        paymentMethod: 'Credit Card',
        items: [],
        confidence: 15,
        isLowConfidence: true,
        notes: 'Manual entry required — on-device OCR could not extract text.',
        rawText: '',
        warnings: ['Image could not be reliably read. Verify and enter fields manually.'],
      });
    }
  };

  const handleSampleReceipt = (sample: (typeof SAMPLE_RECEIPTS)[0]) => {
    setFileBase64(null);
    const parsed = parseReceiptText(sample.text, sample.currency || currency);
    populateReviewData(parsed);
  };

  const handleManualTextSubmit = () => {
    if (!manualText.trim()) return;
    setFileBase64(null);
    const parsed = parseReceiptText(manualText, currency);
    populateReviewData(parsed);
  };

  const handleConfirmTransaction = async () => {
    if (!confirmedReview) {
      setErrorMsg(
        'Please confirm that you have verified the extracted fields before creating a transaction.'
      );
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setErrorMsg('Enter a valid total amount greater than zero.');
      return;
    }
    if (!merchant.trim()) {
      setErrorMsg('Specify a merchant or store name.');
      return;
    }

    setIsProcessing(true);
    setErrorMsg(null);

    try {
      if (saveToVault) {
        const stored = await api.uploadReceipt({
          imageBase64: fileBase64 || undefined,
          mimeType: fileMime,
          text: rawOcrText || undefined,
          extractedMerchant: merchant.trim(),
          extractedDate: date,
          extractedAmount: Number(amount),
          extractedTax: Number(taxAmount || 0),
          extractedCurrency: detectedCurrency,
          extractedCategory: category,
          extractedPaymentMethod: paymentMethod,
          extractedConfidence: confidence,
          extractedItems: items,
        });
        await api.linkReceipt(
          stored.receipt.id,
          {
            createNewTransaction: true,
            accountId: accountId || undefined,
            paymentMethod,
            confirmedReview: true,
          },
          `scan-link-${Date.now()}`
        );
      } else {
        await api.createTransaction({
          accountId: accountId || undefined,
          date,
          description: `${merchant.trim()} (Receipt)`,
          amount: Number(amount),
          type: 'EXPENSE',
          category,
          paymentMethod,
          merchant: merchant.trim(),
          notes: `${notes}${taxAmount > 0 ? ` · Tax: ${formatCurrency(taxAmount, detectedCurrency)}` : ''}`,
          source: 'RECEIPT_SCAN',
        });
      }

      pushToast({
        title: `Confirmed receipt expense for "${merchant.trim()}"`,
        variant: 'success',
      });
      onTransactionCreated();
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to record receipt transaction.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Receipt OCR Scanner"
      data-testid="receipt-scanner-modal"
    >
      <div className="cl-card relative w-full max-w-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-6 py-4 border-b border-[var(--cl-border)] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] border border-[var(--cl-primary-border)]">
              <Camera className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-[var(--cl-text)]">
                  Receipt OCR Scanner
                </h2>
                <StatusBadge tone="positive">On-Device Tesseract</StatusBadge>
              </div>
              <p className="text-xs text-[var(--cl-text-secondary)]">
                Local browser OCR extraction with mandatory review before creating transactions
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receipt scanner"
            className="p-1.5 rounded-lg text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-2.5 bg-[var(--cl-surface-2)] border-b border-[var(--cl-border)] flex items-center gap-2 text-[11px] text-[var(--cl-text-secondary)]">
          <Lock className="w-3.5 h-3.5 text-[var(--cl-primary)] shrink-0" />
          <span>
            Images are parsed locally via Tesseract WebAssembly (PNG, JPEG, WebP up to 5 MB).
            Uncertain extractions always require manual confirmation.
          </span>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {errorMsg && (
            <div
              className="p-3.5 rounded-xl bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-[var(--cl-expense)] text-xs flex items-start gap-2.5"
              role="alert"
              data-testid="scanner-error-alert"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {step === 'upload' && (
            <div className="space-y-5">
              <div
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className="border-2 border-dashed border-[var(--cl-border-strong)] hover:border-[var(--cl-primary)] rounded-xl p-6 text-center bg-[var(--cl-surface-2)] cursor-pointer transition-colors space-y-3"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleFileSelect}
                  className="hidden"
                  data-testid="scanner-file-input"
                />
                <input
                  ref={cameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleFileSelect}
                  className="hidden"
                />
                <div className="w-11 h-11 rounded-xl bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-[var(--cl-primary)] flex items-center justify-center mx-auto">
                  <UploadCloud className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-[var(--cl-text)]">
                    Select a receipt photo for on-device OCR
                  </p>
                  <p className="text-xs text-[var(--cl-text-muted)] mt-0.5">
                    PNG, JPEG, or WebP up to 5 MB
                  </p>
                </div>
                <div className="flex items-center justify-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    leftIcon={<UploadCloud className="w-3.5 h-3.5" />}
                  >
                    Browse Photo
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      cameraInputRef.current?.click();
                    }}
                    leftIcon={<Camera className="w-3.5 h-3.5" />}
                  >
                    Camera
                  </Button>
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-[var(--cl-text-muted)] mb-2">
                  Test Local Parser With Sample Receipts
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {SAMPLE_RECEIPTS.map((sample, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleSampleReceipt(sample)}
                      className="p-3.5 text-left rounded-xl border border-[var(--cl-border)] bg-[var(--cl-surface-2)] hover:border-[var(--cl-primary)] transition-colors space-y-1.5"
                    >
                      <div className="flex items-center justify-between">
                        <StatusBadge tone="neutral">{sample.category}</StatusBadge>
                        <span className="font-mono font-bold text-xs text-[var(--cl-text)]">
                          {formatCurrency(sample.amount, sample.currency)}
                        </span>
                      </div>
                      <div className="text-xs font-semibold text-[var(--cl-text)]">
                        {sample.title}
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[var(--cl-primary)]">
                        <span>Parse Locally</span>
                        <ArrowRight className="w-3 h-3" />
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-[var(--cl-border)] pt-3">
                <button
                  type="button"
                  onClick={() => setShowManualTextInput((v) => !v)}
                  className="flex items-center justify-between w-full text-xs font-medium text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]"
                  data-testid="toggle-receipt-text-input"
                >
                  <span className="flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-[var(--cl-primary)]" />
                    Paste Raw Receipt Text / Email Confirmation
                  </span>
                  {showManualTextInput ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </button>
                {showManualTextInput && (
                  <div className="mt-3 space-y-2.5">
                    <textarea
                      rows={4}
                      value={manualText}
                      onChange={(e) => setManualText(e.target.value)}
                      placeholder="Paste receipt text (e.g., Trader Joe's, 2026-04-12, Sales Tax: $2.50, Total: $42.50)..."
                      className="w-full p-3 text-xs font-mono bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] rounded-xl"
                      data-testid="scanner-manual-text"
                    />
                    <div className="flex justify-end">
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={!manualText.trim()}
                        onClick={handleManualTextSubmit}
                        data-testid="extract-receipt-text-btn"
                      >
                        Extract Fields Locally
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 'scanning' && (
            <div className="py-10 flex flex-col items-center justify-center text-center space-y-4">
              <RefreshCw className="w-8 h-8 text-[var(--cl-primary)] animate-spin" />
              <div className="max-w-md w-full space-y-2">
                <p className="text-sm font-semibold text-[var(--cl-text)]">{ocrProgress.status}</p>
                <div className="w-full bg-[var(--cl-surface-2)] rounded-full h-2 overflow-hidden">
                  <div
                    className="bg-[var(--cl-primary)] h-2 rounded-full transition-all duration-200"
                    style={{ width: `${Math.max(10, ocrProgress.progress)}%` }}
                  />
                </div>
                <span className="text-[11px] font-mono text-[var(--cl-text-muted)]">
                  {ocrProgress.progress}%
                </span>
              </div>
            </div>
          )}

          {step === 'review' && (
            <div className="space-y-4 text-xs" data-testid="scanner-review-step">
              <div className="flex items-center justify-between flex-wrap gap-2 p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)]">
                <div className="flex items-center gap-2">
                  <Info className="w-4 h-4 text-[var(--cl-info)]" />
                  <span className="font-semibold text-[var(--cl-text)]">
                    Review Extracted Fields Before Committing
                  </span>
                </div>
                <StatusBadge
                  tone={confidence >= 80 ? 'positive' : confidence >= 65 ? 'warning' : 'negative'}
                >
                  {confidence}% OCR Confidence
                </StatusBadge>
              </div>

              {isLowConfidence && (
                <div
                  className="p-3.5 rounded-xl bg-[var(--cl-warning-subtle)] border border-[var(--cl-warning-border)] text-[var(--cl-warning)] flex items-start gap-2.5"
                  data-testid="scanner-low-confidence-warning"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      Low-confidence extraction — manual verification required.
                    </div>
                    {warnings.length > 0 && (
                      <ul className="list-disc list-inside text-[11px] space-y-0.5">
                        {warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Merchant *
                  </label>
                  <input
                    type="text"
                    value={merchant}
                    onChange={(e) => setMerchant(e.target.value)}
                    placeholder="Store or merchant name"
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Date *
                  </label>
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Total Amount ({detectedCurrency}) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={amount || ''}
                    onChange={(e) => setAmount(parseFloat(e.target.value) || 0)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Tax ({detectedCurrency})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={taxAmount || ''}
                    onChange={(e) => setTaxAmount(parseFloat(e.target.value) || 0)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Category
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as TransactionCategory)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  >
                    {CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Debit Account
                  </label>
                  <select
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  >
                    {activeAccounts.length === 0 && <option value="">Unlinked</option>}
                    {activeAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({formatCurrency(acc.currentBalance, acc.currency)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[var(--cl-text-secondary)] mb-1">
                    Payment Method
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  >
                    {PAYMENT_METHODS.map((pm) => (
                      <option key={pm} value={pm}>
                        {pm}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-end">
                  <label className="flex items-center gap-2 text-[var(--cl-text)] cursor-pointer pb-2">
                    <input
                      type="checkbox"
                      checked={saveToVault}
                      onChange={(e) => setSaveToVault(e.target.checked)}
                      className="accent-[var(--cl-primary)]"
                    />
                    <span>Archive proof in encrypted Receipt Vault</span>
                  </label>
                </div>
              </div>

              {/* Line Items */}
              <div className="p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--cl-text)]">
                    Line Items ({items.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setItems([...items, { name: '', price: 0, qty: 1 }])}
                    className="text-[11px] font-semibold text-[var(--cl-primary)] flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> Add Item
                  </button>
                </div>
                {items.map((item, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      value={item.name}
                      onChange={(e) => {
                        const next = [...items];
                        next[idx] = { ...next[idx], name: e.target.value };
                        setItems(next);
                      }}
                      placeholder="Item"
                      className="col-span-7 px-2 py-1 rounded-lg bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                    />
                    <input
                      type="number"
                      step="0.01"
                      value={item.price || ''}
                      onChange={(e) => {
                        const next = [...items];
                        next[idx] = { ...next[idx], price: parseFloat(e.target.value) || 0 };
                        setItems(next);
                      }}
                      placeholder="Price"
                      className="col-span-4 px-2 py-1 rounded-lg bg-[var(--cl-bg)] border border-[var(--cl-border)] text-[var(--cl-text)] font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setItems(items.filter((_, i) => i !== idx))}
                      aria-label="Remove item"
                      className="col-span-1 text-[var(--cl-text-muted)] hover:text-[var(--cl-expense)] flex justify-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              {rawOcrText && (
                <div className="border border-[var(--cl-border)] rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowRawText((v) => !v)}
                    className="w-full px-3 py-2 flex items-center justify-between bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)]"
                  >
                    <span>Raw OCR Text ({rawOcrText.split('\n').length} lines)</span>
                    {showRawText ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {showRawText && (
                    <div className="p-3 bg-[var(--cl-bg)] space-y-2">
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(rawOcrText);
                            setIsCopiedRaw(true);
                            setTimeout(() => setIsCopiedRaw(false), 1500);
                          }}
                          className="text-[11px] text-[var(--cl-primary)] flex items-center gap-1"
                        >
                          {isCopiedRaw ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          {isCopiedRaw ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <pre className="text-[11px] font-mono text-[var(--cl-text-secondary)] whitespace-pre-wrap max-h-32 overflow-y-auto">
                        {rawOcrText}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {/* Explicit Confirmation Gate */}
              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-[var(--cl-text)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmedReview}
                  onChange={(e) => setConfirmedReview(e.target.checked)}
                  className="mt-0.5 accent-[var(--cl-primary)]"
                  data-testid="scanner-confirm-checkbox"
                />
                <span>
                  I have verified the merchant, date, tax, and total amount and confirm recording
                  this transaction.
                </span>
              </label>

              <div className="flex items-center justify-between pt-2">
                <Button variant="ghost" size="sm" onClick={() => setStep('upload')}>
                  Back
                </Button>
                <div className="flex items-center gap-2">
                  <Button variant="ghost" size="sm" onClick={onClose}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={isProcessing}
                    disabled={!confirmedReview || amount <= 0 || !merchant.trim()}
                    onClick={handleConfirmTransaction}
                    leftIcon={<ShieldCheck className="w-3.5 h-3.5" />}
                    data-testid="scanner-save-tx-btn"
                  >
                    Confirm &amp; Record Expense
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
