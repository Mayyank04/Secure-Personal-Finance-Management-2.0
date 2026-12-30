import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Search,
  Plus,
  Upload,
  Download,
  ShieldCheck,
  Edit2,
  Trash2,
  ArrowLeftRight,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
  X,
  FileText,
  Camera,
  Mic,
  Eye,
  Paperclip,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
} from 'lucide-react';
import {
  Transaction,
  TransactionCategory,
  TransactionType,
  PaymentMethod,
  FinancialAccount,
} from '../../types';
import { api } from '../../lib/api';
import { formatCurrency, formatDate, truncateHash } from '../../lib/utils';
import { serializeCsv } from '../../lib/csvSafe';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { TableSkeleton } from '../common/Skeleton';
import {
  Button,
  CurrencyValue,
  EmptyState,
  ErrorState,
  FinancialCard,
  StatusBadge,
  type BadgeTone,
} from '../ui';

const ALL_CATEGORIES: TransactionCategory[] = [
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
  'Insurance',
  'Investment',
  'Salary',
  'Freelance',
  'Other',
];

const PAYMENT_METHODS: PaymentMethod[] = [
  'Credit Card',
  'Debit Card',
  'UPI / Instant Transfer',
  'Bank Transfer',
  'Net Banking',
  'Cash',
];

type ReceiptSummaryItem = {
  id: string;
  merchant?: string;
  amount?: number;
  date?: string;
  linkedTransactionId?: string | null;
};

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getSignedFlow(tx: Transaction): {
  sign: '+' | '-';
  tone: 'positive' | 'negative' | 'neutral';
  badgeLabel: string;
  badgeTone: BadgeTone;
} {
  if (tx.type === 'INCOME') {
    return { sign: '+', tone: 'positive', badgeLabel: 'Income', badgeTone: 'positive' };
  }
  if (tx.type === 'REFUND') {
    return { sign: '+', tone: 'positive', badgeLabel: 'Refund', badgeTone: 'info' };
  }
  if (tx.type === 'TRANSFER') {
    const isIn = tx.transferDirection === 'IN';
    return {
      sign: isIn ? '+' : '-',
      tone: isIn ? 'positive' : 'neutral',
      badgeLabel: isIn ? 'Transfer In' : 'Transfer Out',
      badgeTone: 'info',
    };
  }
  if (tx.type === 'ADJUSTMENT') {
    const isCredit = tx.adjustmentDirection !== 'DEBIT';
    return {
      sign: isCredit ? '+' : '-',
      tone: isCredit ? 'positive' : 'negative',
      badgeLabel: isCredit ? 'Adj. Credit' : 'Adj. Debit',
      badgeTone: 'warning',
    };
  }
  return { sign: '-', tone: 'negative', badgeLabel: 'Expense', badgeTone: 'neutral' };
}

export const TransactionsView: React.FC = () => {
  const {
    currency,
    openVerifyModal,
    setIsReceiptModalOpen,
    setIsVoiceModalOpen,
    isAddTxModalOpen,
    setIsAddTxModalOpen,
  } = useAuth();
  const { pushToast } = useTheme();

  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [receipts, setReceipts] = useState<ReceiptSummaryItem[]>([]);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 12,
    totalCount: 0,
    totalPages: 1,
  });
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Filters & sorting
  const [search, setSearch] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [selectedAccountId, setSelectedAccountId] = useState<string>('ALL');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [selectedType, setSelectedType] = useState<string>('ALL');
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<string>('ALL');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [minAmount, setMinAmount] = useState<string>('');
  const [maxAmount, setMaxAmount] = useState<string>('');
  const [sortBy, setSortBy] = useState<'date' | 'amount'>('date');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  // Modals
  const [isAddModalOpen, setIsAddModalOpen] = useState<boolean>(false);
  const [isTransferModalOpen, setIsTransferModalOpen] = useState<boolean>(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState<boolean>(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [inspectingTx, setInspectingTx] = useState<Transaction | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Transaction | null>(null);

  // Add / Edit form state
  const [formData, setFormData] = useState<{
    description: string;
    amount: string;
    type: TransactionType;
    adjustmentDirection: 'CREDIT' | 'DEBIT';
    category: TransactionCategory;
    paymentMethod: PaymentMethod;
    merchant: string;
    date: string;
    notes: string;
    isRecurring: boolean;
    accountId: string;
    receiptId: string;
  }>({
    description: '',
    amount: '',
    type: 'EXPENSE',
    adjustmentDirection: 'CREDIT',
    category: 'Food',
    paymentMethod: 'Credit Card',
    merchant: '',
    date: new Date().toISOString().split('T')[0],
    notes: '',
    isRecurring: false,
    accountId: '',
    receiptId: '',
  });
  const [txIdempotencyKey, setTxIdempotencyKey] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSavingTx, setIsSavingTx] = useState<boolean>(false);

  // AI category suggestion preview
  const [aiPreview, setAiPreview] = useState<{
    predictedCategory: string;
    confidence: number;
    extractedMerchant: string;
    explanation: string;
    subcategory?: string;
  } | null>(null);

  // Transfer form state
  const [transferForm, setTransferForm] = useState({
    fromAccountId: '',
    toAccountId: '',
    amount: '',
    date: new Date().toISOString().split('T')[0],
    description: '',
    notes: '',
  });
  const [transferIdempotencyKey, setTransferIdempotencyKey] = useState<string>('');
  const [transferError, setTransferError] = useState<string | null>(null);
  const [isSubmittingTransfer, setIsSubmittingTransfer] = useState<boolean>(false);

  // Details inline category edit & reversal state
  const [inlineCategory, setInlineCategory] = useState<TransactionCategory>('Other');
  const [isUpdatingCategory, setIsUpdatingCategory] = useState<boolean>(false);
  const [reversalReason, setReversalReason] = useState<string>('');
  const [isReversing, setIsReversing] = useState<boolean>(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  // Delete state
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Batch import state
  const [importText, setImportText] = useState<string>('');
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [importStatus, setImportStatus] = useState<{
    tone: 'positive' | 'negative';
    text: string;
  } | null>(null);

  const activeAccounts = useMemo(() => accounts.filter((a) => a.status !== 'CLOSED'), [accounts]);

  const accountById = useMemo(() => {
    const map = new Map<string, FinancialAccount>();
    for (const acc of accounts) {
      map.set(acc.id, acc);
    }
    return map;
  }, [accounts]);

  const loadSupportingData = useCallback(async () => {
    try {
      const [accRes, recRes] = await Promise.all([
        api.getAccounts().catch(() => ({ accounts: [] as FinancialAccount[] })),
        api.getReceipts().catch(() => ({ receipts: [] as ReceiptSummaryItem[] })),
      ]);
      setAccounts(accRes.accounts || []);
      setReceipts((recRes.receipts || []) as ReceiptSummaryItem[]);
    } catch {
      // Non-blocking supporting lookups
    }
  }, []);

  const fetchTransactions = useCallback(async () => {
    try {
      setIsLoading(true);
      setFetchError(null);
      const params: Record<string, string> = {
        page: String(pagination.page),
        limit: String(pagination.limit),
        sortBy,
        sortOrder,
      };

      if (debouncedSearch) params.search = debouncedSearch;
      if (selectedAccountId !== 'ALL') params.accountId = selectedAccountId;
      if (selectedCategory !== 'ALL') params.category = selectedCategory;
      if (selectedType !== 'ALL') params.type = selectedType;
      if (selectedPaymentMethod !== 'ALL') params.paymentMethod = selectedPaymentMethod;
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;
      if (minAmount) params.minAmount = minAmount;
      if (maxAmount) params.maxAmount = maxAmount;

      const res = await api.getTransactions(params);
      setTransactions(res.transactions || []);
      if (res.pagination) {
        setPagination(res.pagination);
      }
    } catch (err: unknown) {
      setFetchError(err instanceof Error ? err.message : 'Unable to load transactions right now.');
    } finally {
      setIsLoading(false);
    }
  }, [
    pagination.page,
    pagination.limit,
    sortBy,
    sortOrder,
    debouncedSearch,
    selectedAccountId,
    selectedCategory,
    selectedType,
    selectedPaymentMethod,
    startDate,
    endDate,
    minAmount,
    maxAmount,
  ]);

  useEffect(() => {
    loadSupportingData();
  }, [loadSupportingData]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPagination((p) => (p.page === 1 ? p : { ...p, page: 1 }));
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    fetchTransactions();
  }, [fetchTransactions]);

  const handleOpenAddModal = useCallback(() => {
    setEditingTx(null);
    setFormError(null);
    setTxIdempotencyKey(makeIdempotencyKey('tx-create'));
    setFormData({
      description: '',
      amount: '',
      type: 'EXPENSE',
      adjustmentDirection: 'CREDIT',
      category: 'Food',
      paymentMethod: 'Credit Card',
      merchant: '',
      date: new Date().toISOString().split('T')[0],
      notes: '',
      isRecurring: false,
      accountId: activeAccounts[0]?.id || '',
      receiptId: '',
    });
    setAiPreview(null);
    setIsAddModalOpen(true);
  }, [activeAccounts]);

  useEffect(() => {
    if (isAddTxModalOpen) {
      handleOpenAddModal();
      setIsAddTxModalOpen(false);
    }
  }, [isAddTxModalOpen, setIsAddTxModalOpen, handleOpenAddModal]);

  useEffect(() => {
    if (
      !isAddModalOpen &&
      !isTransferModalOpen &&
      !inspectingTx &&
      !isImportModalOpen &&
      !deleteTarget
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsAddModalOpen(false);
        setIsTransferModalOpen(false);
        setInspectingTx(null);
        setIsImportModalOpen(false);
        setDeleteTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAddModalOpen, isTransferModalOpen, inspectingTx, isImportModalOpen, deleteTarget]);

  // Live AI category suggestion for quick entry
  useEffect(() => {
    if (!isAddModalOpen || editingTx || formData.description.trim().length < 3) {
      setAiPreview(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await api.previewCategorization({
          description: formData.description,
          amount: Number(formData.amount) || 100,
          type: formData.type === 'INCOME' ? 'INCOME' : 'EXPENSE',
        });
        setAiPreview(res);
      } catch {
        setAiPreview(null);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [isAddModalOpen, editingTx, formData.description, formData.amount, formData.type]);

  const handleOpenEditModal = (tx: Transaction) => {
    setEditingTx(tx);
    setFormError(null);
    setTxIdempotencyKey('');
    setFormData({
      description: tx.description,
      amount: String(tx.amount),
      type: tx.type,
      adjustmentDirection: tx.adjustmentDirection || 'CREDIT',
      category: tx.category,
      paymentMethod: tx.paymentMethod,
      merchant: tx.merchant,
      date: tx.date,
      notes: tx.notes || '',
      isRecurring: Boolean(tx.isRecurring),
      accountId: tx.accountId || '',
      receiptId: tx.receiptId || '',
    });
    setAiPreview(null);
    setIsAddModalOpen(true);
  };

  const handleOpenTransferModal = () => {
    setTransferError(null);
    setTransferIdempotencyKey(makeIdempotencyKey('tx-transfer'));
    const first = activeAccounts[0];
    const matchingSecond =
      activeAccounts.find((a) => first && a.id !== first.id && a.currency === first.currency) ||
      activeAccounts[1];
    setTransferForm({
      fromAccountId: first?.id || '',
      toAccountId: matchingSecond?.id || '',
      amount: '',
      date: new Date().toISOString().split('T')[0],
      description: '',
      notes: '',
    });
    setIsTransferModalOpen(true);
  };

  const handleOpenInspect = (tx: Transaction) => {
    setInspectingTx(tx);
    setInlineCategory(tx.category);
    setReversalReason('');
    setInspectError(null);
  };

  const handleSaveTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedDesc = formData.description.trim();
    const numericAmount = Number(formData.amount);
    if (!trimmedDesc) {
      setFormError('Description is required.');
      return;
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setFormError('Amount must be greater than zero.');
      return;
    }

    try {
      setIsSavingTx(true);
      if (editingTx) {
        const payload: Partial<Transaction> =
          editingTx.type === 'TRANSFER'
            ? {
                description: trimmedDesc,
                category: formData.category,
                notes: formData.notes,
              }
            : {
                description: trimmedDesc,
                amount: numericAmount,
                type: formData.type,
                adjustmentDirection:
                  formData.type === 'ADJUSTMENT' ? formData.adjustmentDirection : undefined,
                category: formData.category,
                paymentMethod: formData.paymentMethod,
                merchant: formData.merchant.trim() || trimmedDesc,
                date: formData.date,
                notes: formData.notes,
                isRecurring: formData.isRecurring,
                accountId: formData.accountId || undefined,
                receiptId: formData.receiptId || undefined,
              };
        await api.updateTransaction(editingTx.id, payload);
        pushToast({
          title: 'Transaction updated and account balance reconciled.',
          variant: 'success',
        });
      } else {
        await api.createTransaction(
          {
            description: trimmedDesc,
            amount: numericAmount,
            type: formData.type,
            adjustmentDirection:
              formData.type === 'ADJUSTMENT' ? formData.adjustmentDirection : undefined,
            category: formData.category,
            paymentMethod: formData.paymentMethod,
            merchant: formData.merchant.trim() || aiPreview?.extractedMerchant || trimmedDesc,
            date: formData.date,
            notes: formData.notes,
            isRecurring: formData.isRecurring,
            accountId: formData.accountId || undefined,
            receiptId: formData.receiptId || undefined,
          },
          txIdempotencyKey
        );
        pushToast({ title: 'Transaction recorded atomically.', variant: 'success' });
      }

      setIsAddModalOpen(false);
      await Promise.all([fetchTransactions(), loadSupportingData()]);
    } catch (err: unknown) {
      setFormError(
        err instanceof Error ? err.message : 'Unable to save transaction. Please try again.'
      );
    } finally {
      setIsSavingTx(false);
    }
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError(null);

    if (!transferForm.fromAccountId || !transferForm.toAccountId) {
      setTransferError('Select both source and destination accounts.');
      return;
    }
    if (transferForm.fromAccountId === transferForm.toAccountId) {
      setTransferError('Source and destination accounts must be different.');
      return;
    }
    const fromAcc = accountById.get(transferForm.fromAccountId);
    const toAcc = accountById.get(transferForm.toAccountId);
    if (fromAcc && toAcc && fromAcc.currency !== toAcc.currency) {
      setTransferError(
        `Currency mismatch: ${fromAcc.name} (${fromAcc.currency}) and ${toAcc.name} (${toAcc.currency}) must use the same currency.`
      );
      return;
    }

    const numericAmount = Number(transferForm.amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setTransferError('Transfer amount must be greater than zero.');
      return;
    }

    try {
      setIsSubmittingTransfer(true);
      await api.createTransfer(
        {
          fromAccountId: transferForm.fromAccountId,
          toAccountId: transferForm.toAccountId,
          amount: numericAmount,
          date: transferForm.date,
          description: transferForm.description.trim() || undefined,
          notes: transferForm.notes.trim() || undefined,
        },
        transferIdempotencyKey
      );
      setIsTransferModalOpen(false);
      pushToast({
        title: 'Transfer completed atomically across both accounts.',
        variant: 'success',
      });
      await Promise.all([fetchTransactions(), loadSupportingData()]);
    } catch (err: unknown) {
      setTransferError(err instanceof Error ? err.message : 'Transfer failed.');
    } finally {
      setIsSubmittingTransfer(false);
    }
  };

  const handleInlineCategorySave = async () => {
    if (!inspectingTx || inlineCategory === inspectingTx.category) return;
    try {
      setIsUpdatingCategory(true);
      setInspectError(null);
      const res = await api.updateTransaction(inspectingTx.id, { category: inlineCategory });
      setInspectingTx(res.transaction);
      pushToast({ title: `Category updated to ${inlineCategory}.`, variant: 'success' });
      await fetchTransactions();
    } catch (err: unknown) {
      setInspectError(err instanceof Error ? err.message : 'Failed to update category.');
    } finally {
      setIsUpdatingCategory(false);
    }
  };

  const handleReverseTransaction = async () => {
    if (!inspectingTx || inspectingTx.isReversed) return;
    try {
      setIsReversing(true);
      setInspectError(null);
      await api.reverseTransaction(
        inspectingTx.id,
        reversalReason.trim() || undefined,
        makeIdempotencyKey(`tx-reverse-${inspectingTx.id}`)
      );
      setInspectingTx(null);
      pushToast({
        title: 'Compensating reversal posted and account balance restored.',
        variant: 'success',
      });
      await Promise.all([fetchTransactions(), loadSupportingData()]);
    } catch (err: unknown) {
      setInspectError(err instanceof Error ? err.message : 'Failed to reverse transaction.');
    } finally {
      setIsReversing(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      setDeleteError(null);
      await api.deleteTransaction(deleteTarget.id);
      setDeleteTarget(null);
      pushToast({
        title: 'Transaction deleted and account balance adjusted.',
        variant: 'success',
      });
      await Promise.all([fetchTransactions(), loadSupportingData()]);
    } catch (err: unknown) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete transaction.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleExport = (format: 'csv' | 'json') => {
    if (transactions.length === 0) return;
    if (format === 'csv') {
      const headers = [
        'Date',
        'Description',
        'Amount',
        'Type',
        'TransferDirection',
        'AdjustmentDirection',
        'Reversed',
        'Category',
        'Account',
        'PaymentMethod',
        'Merchant',
        'LedgerHash',
        'BlockNumber',
      ];
      const rows = transactions.map((t) => [
        t.date,
        t.description || '',
        t.amount,
        t.type,
        t.transferDirection || '',
        t.adjustmentDirection || '',
        t.isReversed ? 'YES' : 'NO',
        t.category,
        t.accountName || accountById.get(t.accountId || '')?.name || '',
        t.paymentMethod || '',
        t.merchant || '',
        t.blockchainHash || '',
        t.blockNumber || 0,
      ]);
      const csvContent = serializeCsv(headers, rows);
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `cipherledger-transactions-${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } else {
      const blob = new Blob([JSON.stringify(transactions, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `cipherledger-transactions-${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    }
  };

  const handleBatchImport = async () => {
    if (!importText.trim()) return;
    try {
      setIsImporting(true);
      setImportStatus(null);

      let items: Array<Record<string, unknown>> = [];
      if (importText.trim().startsWith('[') || importText.trim().startsWith('{')) {
        const parsed = JSON.parse(importText);
        items = Array.isArray(parsed) ? parsed : [parsed];
      } else {
        const lines = importText.trim().split('\n');
        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
          if (cols.length >= 3) {
            items.push({
              date: cols[0] || new Date().toISOString().split('T')[0],
              description: cols[1],
              amount: parseFloat(cols[2]) || 0,
              category: cols[3] || undefined,
              type: cols[4]?.toUpperCase() || 'EXPENSE',
              paymentMethod: cols[5] || 'Credit Card',
            });
          }
        }
      }

      const res = await api.importTransactions(items);
      setImportStatus({
        tone: 'positive',
        text: `Imported and hashed ${res.count} transactions.`,
      });
      await Promise.all([fetchTransactions(), loadSupportingData()]);
      setTimeout(() => {
        setIsImportModalOpen(false);
        setImportText('');
        setImportStatus(null);
      }, 900);
    } catch (err: unknown) {
      setImportStatus({
        tone: 'negative',
        text: `Import failed: ${err instanceof Error ? err.message : 'Invalid format'}`,
      });
    } finally {
      setIsImporting(false);
    }
  };

  const hasActiveFilters = Boolean(
    search ||
    selectedAccountId !== 'ALL' ||
    selectedCategory !== 'ALL' ||
    selectedType !== 'ALL' ||
    selectedPaymentMethod !== 'ALL' ||
    startDate ||
    endDate ||
    minAmount ||
    maxAmount
  );

  const resetFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setSelectedAccountId('ALL');
    setSelectedCategory('ALL');
    setSelectedType('ALL');
    setSelectedPaymentMethod('ALL');
    setStartDate('');
    setEndDate('');
    setMinAmount('');
    setMaxAmount('');
    setPagination((p) => ({ ...p, page: 1 }));
  };

  const toggleSort = (field: 'date' | 'amount') => {
    if (sortBy === field) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortOrder('desc');
    }
    setPagination((p) => ({ ...p, page: 1 }));
  };

  const selectableReceipts = useMemo(
    () =>
      receipts.filter(
        (r) => !r.linkedTransactionId || (editingTx && r.linkedTransactionId === editingTx.id)
      ),
    [receipts, editingTx]
  );

  const inputClass =
    'w-full rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-3 py-2 text-xs text-[var(--cl-text)] placeholder:text-[var(--cl-text-muted)] focus:border-[var(--cl-primary)] focus:outline-none transition-colors';

  return (
    <div className="space-y-5 pb-12" data-testid="transactions-view">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-[var(--cl-text)]">
              Transactions &amp; Transfers
            </h1>
            <StatusBadge tone="info">Atomic Ledger</StatusBadge>
          </div>
          <p className="mt-0.5 text-xs text-[var(--cl-text-secondary)]">
            Every entry updates account balances atomically and appends a SHA-256 verification
            digest.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<Download className="h-3.5 w-3.5" />}
            disabled={transactions.length === 0}
            onClick={() => handleExport('csv')}
          >
            CSV
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<Download className="h-3.5 w-3.5" />}
            disabled={transactions.length === 0}
            onClick={() => handleExport('json')}
          >
            JSON
          </Button>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<Camera className="h-3.5 w-3.5" />}
            onClick={() => setIsReceiptModalOpen(true)}
          >
            Receipt
          </Button>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<Mic className="h-3.5 w-3.5" />}
            onClick={() => setIsVoiceModalOpen(true)}
          >
            Voice
          </Button>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<Upload className="h-3.5 w-3.5" />}
            onClick={() => setIsImportModalOpen(true)}
          >
            Import
          </Button>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<ArrowLeftRight className="h-3.5 w-3.5" />}
            disabled={activeAccounts.length < 2}
            onClick={handleOpenTransferModal}
            data-testid="open-transfer-modal-btn"
          >
            Transfer
          </Button>
          <Button
            variant="primary"
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" />}
            onClick={handleOpenAddModal}
            data-testid="open-add-tx-modal-btn"
          >
            Add Transaction
          </Button>
        </div>
      </div>

      {/* Filter & Search Surface */}
      <FinancialCard padding="md" className="space-y-3">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
          <div className="relative lg:col-span-2">
            <label htmlFor="tx-search" className="sr-only">
              Search transactions
            </label>
            <input
              id="tx-search"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search description, merchant, or notes..."
              className={`${inputClass} pl-9`}
            />
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cl-text-muted)]" />
          </div>

          <div>
            <label htmlFor="tx-account-filter" className="sr-only">
              Filter by account
            </label>
            <select
              id="tx-account-filter"
              value={selectedAccountId}
              onChange={(e) => {
                setSelectedAccountId(e.target.value);
                setPagination((p) => ({ ...p, page: 1 }));
              }}
              className={inputClass}
            >
              <option value="ALL">All Accounts</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({acc.currency})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="tx-type-filter" className="sr-only">
              Filter by flow type
            </label>
            <select
              id="tx-type-filter"
              value={selectedType}
              onChange={(e) => {
                setSelectedType(e.target.value);
                setPagination((p) => ({ ...p, page: 1 }));
              }}
              className={inputClass}
              data-testid="tx-type-filter"
            >
              <option value="ALL">All Types</option>
              <option value="EXPENSE">Expenses</option>
              <option value="INCOME">Income</option>
              <option value="TRANSFER">Transfers</option>
              <option value="REFUND">Refunds</option>
              <option value="ADJUSTMENT">Adjustments</option>
            </select>
          </div>

          <div>
            <label htmlFor="tx-category-filter" className="sr-only">
              Filter by category
            </label>
            <select
              id="tx-category-filter"
              value={selectedCategory}
              onChange={(e) => {
                setSelectedCategory(e.target.value);
                setPagination((p) => ({ ...p, page: 1 }));
              }}
              className={inputClass}
            >
              <option value="ALL">All Categories</option>
              {ALL_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="tx-method-filter" className="sr-only">
              Filter by payment method
            </label>
            <select
              id="tx-method-filter"
              value={selectedPaymentMethod}
              onChange={(e) => {
                setSelectedPaymentMethod(e.target.value);
                setPagination((p) => ({ ...p, page: 1 }));
              }}
              className={inputClass}
            >
              <option value="ALL">All Methods</option>
              {PAYMENT_METHODS.map((pm) => (
                <option key={pm} value={pm}>
                  {pm}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Date, Amount Bounds & Status Summary */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--cl-border)] pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-[var(--cl-text-secondary)]">Date:</span>
            <input
              type="date"
              aria-label="Start date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                setPagination((p) => ({ ...p, page: 1 }));
              }}
              className="rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-2 py-1 text-xs text-[var(--cl-text)]"
            />
            <span className="text-[var(--cl-text-muted)]">to</span>
            <input
              type="date"
              aria-label="End date"
              value={endDate}
              onChange={(e) => {
                setEndDate(e.target.value);
                setPagination((p) => ({ ...p, page: 1 }));
              }}
              className="rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-2 py-1 text-xs text-[var(--cl-text)]"
            />

            <span className="hidden text-[var(--cl-border-strong)] sm:inline">|</span>

            <span className="font-medium text-[var(--cl-text-secondary)]">Amount:</span>
            <input
              type="number"
              aria-label="Minimum amount"
              placeholder="Min"
              value={minAmount}
              onChange={(e) => {
                setMinAmount(e.target.value);
                setPagination((p) => ({ ...p, page: 1 }));
              }}
              className="w-20 rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-2 py-1 font-mono text-xs text-[var(--cl-text)]"
            />
            <span className="text-[var(--cl-text-muted)]">to</span>
            <input
              type="number"
              aria-label="Maximum amount"
              placeholder="Max"
              value={maxAmount}
              onChange={(e) => {
                setMaxAmount(e.target.value);
                setPagination((p) => ({ ...p, page: 1 }));
              }}
              className="w-20 rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-2 py-1 font-mono text-xs text-[var(--cl-text)]"
            />

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="ml-1 text-xs font-semibold text-[var(--cl-primary)] hover:underline"
              >
                Reset filters
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 font-mono text-xs text-[var(--cl-text-secondary)]">
            <span>
              Showing <strong className="text-[var(--cl-text)]">{transactions.length}</strong> of{' '}
              <strong className="text-[var(--cl-text)]">{pagination.totalCount}</strong>
            </span>
            <button
              type="button"
              onClick={fetchTransactions}
              aria-label="Refresh transactions"
              className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </FinancialCard>

      {/* Main Transactions Ledger Table */}
      <FinancialCard padding="none" className="overflow-hidden">
        {fetchError ? (
          <div className="p-6">
            <ErrorState
              title="Unable to load transactions"
              description={fetchError}
              onRetry={fetchTransactions}
            />
          </div>
        ) : isLoading ? (
          <div className="p-5">
            <TableSkeleton rows={8} />
          </div>
        ) : transactions.length === 0 ? (
          <div className="p-8">
            <EmptyState
              icon={<FileText className="h-7 w-7" />}
              title={
                hasActiveFilters
                  ? 'No transactions match your filters'
                  : 'No transactions recorded yet'
              }
              description={
                hasActiveFilters
                  ? 'Clear one or more active filters to inspect your full ledger.'
                  : 'Add an expense, income, refund, or transfer to begin tracking atomic balances.'
              }
              actionLabel={hasActiveFilters ? 'Reset Filters' : 'Add First Transaction'}
              onAction={hasActiveFilters ? resetFilters : handleOpenAddModal}
            />
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--cl-border)] bg-[var(--cl-surface-2)]/70 text-[11px] font-semibold uppercase tracking-wider text-[var(--cl-text-muted)]">
                    <th className="w-28 py-3 pl-5 pr-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('date')}
                        className="inline-flex items-center gap-1 hover:text-[var(--cl-text)]"
                      >
                        <span>Date</span>
                        <ArrowUpDown className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-3 py-3">Description &amp; Account</th>
                    <th className="w-28 px-3 py-3">Type</th>
                    <th className="w-28 px-3 py-3">Category</th>
                    <th className="w-40 px-3 py-3">Hash Digest</th>
                    <th className="w-32 px-3 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('amount')}
                        className="inline-flex items-center gap-1 hover:text-[var(--cl-text)]"
                      >
                        <span>Amount</span>
                        <ArrowUpDown className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="w-40 py-3 pl-3 pr-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--cl-border)]">
                  {transactions.map((tx) => {
                    const flow = getSignedFlow(tx);
                    const acc = tx.accountId ? accountById.get(tx.accountId) : undefined;
                    const txCurrency = acc?.currency || currency;
                    const accLabel = tx.accountName || acc?.name;

                    return (
                      <tr
                        key={tx.id}
                        data-testid={`tx-row-${tx.id}`}
                        className={`transition-colors hover:bg-[var(--cl-surface-hover)]/50 ${
                          tx.isReversed ? 'opacity-65' : ''
                        }`}
                      >
                        <td className="whitespace-nowrap py-3 pl-5 pr-3 font-mono text-xs tabular-nums text-[var(--cl-text-secondary)]">
                          {formatDate(tx.date)}
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleOpenInspect(tx)}
                              className={`max-w-[260px] truncate text-left font-medium text-[var(--cl-text)] hover:text-[var(--cl-primary)] ${
                                tx.isReversed ? 'line-through' : ''
                              }`}
                            >
                              {tx.description}
                            </button>
                            {tx.isReversed && <StatusBadge tone="warning">Reversed</StatusBadge>}
                            {tx.receiptId && (
                              <span
                                title="Receipt attached"
                                className="inline-flex items-center text-[var(--cl-primary)]"
                              >
                                <Paperclip className="h-3 w-3" />
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--cl-text-muted)]">
                            <span>{tx.merchant}</span>
                            <span>·</span>
                            <span>{tx.paymentMethod}</span>
                            {accLabel && (
                              <>
                                <span>·</span>
                                <span className="font-mono text-[var(--cl-text-secondary)]">
                                  {accLabel}
                                </span>
                              </>
                            )}
                            {tx.type === 'TRANSFER' && tx.counterpartyAccountName && (
                              <span className="text-[var(--cl-text-secondary)]">
                                ({tx.transferDirection === 'IN' ? 'from' : 'to'}{' '}
                                {tx.counterpartyAccountName})
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          <StatusBadge tone={flow.badgeTone}>{flow.badgeLabel}</StatusBadge>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          <span className="rounded-md border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-2 py-0.5 text-[11px] font-medium text-[var(--cl-text-secondary)]">
                            {tx.category}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono text-[11px] text-[var(--cl-text-muted)]">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--cl-primary)]"
                              aria-hidden="true"
                            />
                            <span
                              title={tx.blockchainHash}
                              className="text-[var(--cl-text-secondary)]"
                            >
                              {truncateHash(tx.blockchainHash, 6, 4)}
                            </span>
                            <span>#{tx.blockNumber}</span>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs font-semibold tabular-nums">
                          <span
                            className={
                              flow.tone === 'positive'
                                ? 'text-[var(--cl-primary)]'
                                : flow.tone === 'negative'
                                  ? 'text-[var(--cl-text)]'
                                  : 'text-[var(--cl-text-secondary)]'
                            }
                          >
                            {flow.sign}
                            <CurrencyValue amount={tx.amount} currency={txCurrency} />
                          </span>
                          {tx.originalCurrency && tx.originalAmount !== undefined && (
                            <div className="mt-0.5 text-[10px] font-mono text-[var(--cl-text-muted)]">
                              Orig: {formatCurrency(tx.originalAmount, tx.originalCurrency)}{' '}
                              {tx.originalCurrency}
                              {tx.exchangeRate ? ` @ ${tx.exchangeRate.toFixed(4)}` : ''}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap py-3 pl-3 pr-5 text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => handleOpenInspect(tx)}
                              aria-label={`Inspect ${tx.description}`}
                              title="Details, category & reversal"
                              className="rounded-md p-1.5 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openVerifyModal(tx)}
                              aria-label={`Verify ${tx.description}`}
                              title="Verify SHA-256 hash"
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-2 py-1 text-[11px] font-medium text-[var(--cl-text-secondary)] hover:border-[var(--cl-primary)] hover:text-[var(--cl-primary)]"
                            >
                              <ShieldCheck className="h-3 w-3" />
                              <span>Verify</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenEditModal(tx)}
                              aria-label={`Edit ${tx.description}`}
                              title="Edit"
                              className="rounded-md p-1.5 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget(tx);
                              }}
                              aria-label={`Delete ${tx.description}`}
                              title="Delete"
                              className="rounded-md p-1.5 text-[var(--cl-text-muted)] hover:bg-[var(--cl-expense-subtle)] hover:text-[var(--cl-expense)]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="flex items-center justify-between border-t border-[var(--cl-border)] px-5 py-3.5 text-xs">
              <span className="font-mono text-[var(--cl-text-secondary)]">
                Page <strong className="text-[var(--cl-text)]">{pagination.page}</strong> of{' '}
                <strong className="text-[var(--cl-text)]">{pagination.totalPages || 1}</strong>
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={pagination.page <= 1}
                  leftIcon={<ChevronLeft className="h-3.5 w-3.5" />}
                  onClick={() => setPagination((p) => ({ ...p, page: p.page - 1 }))}
                >
                  Prev
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={pagination.page >= pagination.totalPages}
                  rightIcon={<ChevronRight className="h-3.5 w-3.5" />}
                  onClick={() => setPagination((p) => ({ ...p, page: p.page + 1 }))}
                >
                  Next
                </Button>
              </div>
            </div>
          </>
        )}
      </FinancialCard>

      {/* Add / Edit Transaction Modal */}
      {isAddModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tx-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsAddModalOpen(false);
          }}
        >
          <div className="cl-card w-full max-w-lg overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2 id="tx-modal-title" className="text-base font-semibold text-[var(--cl-text)]">
                  {editingTx ? 'Edit Transaction' : 'Add Transaction'}
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  Updates account balance atomically in PostgreSQL.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close transaction dialog"
                onClick={() => setIsAddModalOpen(false)}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form
              onSubmit={handleSaveTransaction}
              className="max-h-[80vh] space-y-4 overflow-y-auto p-5"
            >
              {formError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[var(--cl-radius-sm)] border border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] px-3 py-2 text-xs text-[var(--cl-expense)]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              {editingTx?.type === 'TRANSFER' && (
                <div className="rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-3 py-2 text-xs text-[var(--cl-text-secondary)]">
                  Transfer amounts and linked accounts are locked to preserve double-entry balance
                  parity. Use <strong>Reverse</strong> from the Details panel to undo a transfer.
                </div>
              )}

              {!editingTx && (
                <div>
                  <span className="mb-1.5 block text-xs font-medium text-[var(--cl-text-secondary)]">
                    Transaction Type
                  </span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(['EXPENSE', 'INCOME', 'REFUND', 'ADJUSTMENT'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setFormData((f) => ({ ...f, type: t }))}
                        className={`rounded-[var(--cl-radius-sm)] border px-2 py-1.5 text-xs font-semibold transition-colors ${
                          formData.type === t
                            ? 'border-[var(--cl-primary-border)] bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)]'
                            : 'border-[var(--cl-border)] bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]'
                        }`}
                      >
                        {t === 'EXPENSE'
                          ? 'Expense'
                          : t === 'INCOME'
                            ? 'Income'
                            : t === 'REFUND'
                              ? 'Refund'
                              : 'Adjustment'}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {formData.type === 'ADJUSTMENT' && !editingTx && (
                <div>
                  <span className="mb-1.5 block text-xs font-medium text-[var(--cl-text-secondary)]">
                    Adjustment Direction
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setFormData((f) => ({ ...f, adjustmentDirection: 'CREDIT' }))}
                      className={`rounded-[var(--cl-radius-sm)] border px-3 py-1.5 text-xs font-semibold ${
                        formData.adjustmentDirection === 'CREDIT'
                          ? 'border-[var(--cl-primary-border)] bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)]'
                          : 'border-[var(--cl-border)] bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)]'
                      }`}
                    >
                      Credit (+ Increase Balance)
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormData((f) => ({ ...f, adjustmentDirection: 'DEBIT' }))}
                      className={`rounded-[var(--cl-radius-sm)] border px-3 py-1.5 text-xs font-semibold ${
                        formData.adjustmentDirection === 'DEBIT'
                          ? 'border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] text-[var(--cl-expense)]'
                          : 'border-[var(--cl-border)] bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)]'
                      }`}
                    >
                      Debit (- Reduce Balance)
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="tx-desc-input"
                  className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  Description
                </label>
                <input
                  id="tx-desc-input"
                  type="text"
                  required
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  placeholder="e.g. Trader Joe's Groceries, Payroll Deposit, Airline Refund"
                  className={inputClass}
                />
              </div>

              {aiPreview && !editingTx && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-3 py-2 text-xs">
                  <div>
                    <span className="text-[var(--cl-text-muted)]">Suggested category: </span>
                    <strong className="text-[var(--cl-text)]">{aiPreview.predictedCategory}</strong>
                    <span className="ml-2 font-mono text-[11px] text-[var(--cl-text-muted)]">
                      ({aiPreview.confidence}% heuristic confidence)
                    </span>
                  </div>
                  {formData.category !== aiPreview.predictedCategory && (
                    <button
                      type="button"
                      onClick={() =>
                        setFormData((f) => ({
                          ...f,
                          category: aiPreview.predictedCategory as TransactionCategory,
                          merchant: f.merchant || aiPreview.extractedMerchant || '',
                        }))
                      }
                      className="text-xs font-semibold text-[var(--cl-primary)] hover:underline"
                    >
                      Apply suggestion
                    </button>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="tx-amount-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Amount
                  </label>
                  <input
                    id="tx-amount-input"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    disabled={editingTx?.type === 'TRANSFER'}
                    value={formData.amount}
                    onChange={(e) => setFormData({ ...formData, amount: e.target.value })}
                    placeholder="0.00"
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div>
                  <label
                    htmlFor="tx-date-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Date
                  </label>
                  <input
                    id="tx-date-input"
                    type="date"
                    required
                    disabled={editingTx?.type === 'TRANSFER'}
                    value={formData.date}
                    onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                    className={inputClass}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="tx-account-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Account
                  </label>
                  <select
                    id="tx-account-input"
                    disabled={editingTx?.type === 'TRANSFER'}
                    value={formData.accountId}
                    onChange={(e) => setFormData({ ...formData, accountId: e.target.value })}
                    className={inputClass}
                  >
                    <option value="">Unassigned (Ledger Only)</option>
                    {activeAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({formatCurrency(acc.currentBalance, acc.currency)})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="tx-category-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Category
                  </label>
                  <select
                    id="tx-category-input"
                    value={formData.category}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        category: e.target.value as TransactionCategory,
                      })
                    }
                    className={inputClass}
                  >
                    {ALL_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="tx-merchant-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Merchant / Counterparty
                  </label>
                  <input
                    id="tx-merchant-input"
                    type="text"
                    disabled={editingTx?.type === 'TRANSFER'}
                    value={formData.merchant}
                    onChange={(e) => setFormData({ ...formData, merchant: e.target.value })}
                    placeholder="Optional"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label
                    htmlFor="tx-method-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Payment Method
                  </label>
                  <select
                    id="tx-method-input"
                    disabled={editingTx?.type === 'TRANSFER'}
                    value={formData.paymentMethod}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        paymentMethod: e.target.value as PaymentMethod,
                      })
                    }
                    className={inputClass}
                  >
                    {PAYMENT_METHODS.map((pm) => (
                      <option key={pm} value={pm}>
                        {pm}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {selectableReceipts.length > 0 && editingTx?.type !== 'TRANSFER' && (
                <div>
                  <label
                    htmlFor="tx-receipt-input"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Attach Receipt (Optional)
                  </label>
                  <select
                    id="tx-receipt-input"
                    value={formData.receiptId}
                    onChange={(e) => setFormData({ ...formData, receiptId: e.target.value })}
                    className={inputClass}
                  >
                    <option value="">No receipt attached</option>
                    {selectableReceipts.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.merchant || 'Receipt'}{' '}
                        {r.amount ? `(${formatCurrency(r.amount, currency)})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label
                  htmlFor="tx-notes-input"
                  className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  Notes
                </label>
                <textarea
                  id="tx-notes-input"
                  rows={2}
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  placeholder="Optional reference or memo..."
                  className={inputClass}
                />
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--cl-border)] pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsAddModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isLoading={isSavingTx}
                  data-testid="submit-tx-btn"
                >
                  {editingTx ? 'Save Changes' : 'Record Transaction'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Atomic Account-to-Account Transfer Modal */}
      {isTransferModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="transfer-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsTransferModalOpen(false);
          }}
        >
          <div className="cl-card w-full max-w-md overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2
                  id="transfer-modal-title"
                  className="text-base font-semibold text-[var(--cl-text)]"
                >
                  Transfer Funds Between Accounts
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  Double-entry atomic debit &amp; credit with zero net-worth distortion.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close transfer dialog"
                onClick={() => setIsTransferModalOpen(false)}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitTransfer} className="space-y-4 p-5">
              {transferError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[var(--cl-radius-sm)] border border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] px-3 py-2 text-xs text-[var(--cl-expense)]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{transferError}</span>
                </div>
              )}

              <div className="rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] px-3 py-2 text-xs text-[var(--cl-text-secondary)]">
                Transfers update both accounts in a single database transaction and are excluded
                from Dashboard income and expense totals.
              </div>

              <div>
                <label
                  htmlFor="transfer-from-account"
                  className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  From Account
                </label>
                <select
                  id="transfer-from-account"
                  required
                  value={transferForm.fromAccountId}
                  onChange={(e) =>
                    setTransferForm({ ...transferForm, fromAccountId: e.target.value })
                  }
                  className={inputClass}
                >
                  {activeAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} — {formatCurrency(acc.currentBalance, acc.currency)} (
                      {acc.currency})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="transfer-to-account"
                  className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  To Account
                </label>
                <select
                  id="transfer-to-account"
                  required
                  value={transferForm.toAccountId}
                  onChange={(e) =>
                    setTransferForm({ ...transferForm, toAccountId: e.target.value })
                  }
                  className={inputClass}
                >
                  {activeAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name} — {formatCurrency(acc.currentBalance, acc.currency)} (
                      {acc.currency})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="transfer-amount"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Amount
                  </label>
                  <input
                    id="transfer-amount"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={transferForm.amount}
                    onChange={(e) => setTransferForm({ ...transferForm, amount: e.target.value })}
                    placeholder="0.00"
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div>
                  <label
                    htmlFor="transfer-date"
                    className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                  >
                    Transfer Date
                  </label>
                  <input
                    id="transfer-date"
                    type="date"
                    required
                    value={transferForm.date}
                    onChange={(e) => setTransferForm({ ...transferForm, date: e.target.value })}
                    className={inputClass}
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="transfer-desc"
                  className="mb-1 block text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  Description (Optional)
                </label>
                <input
                  id="transfer-desc"
                  type="text"
                  value={transferForm.description}
                  onChange={(e) =>
                    setTransferForm({ ...transferForm, description: e.target.value })
                  }
                  placeholder="e.g. Monthly emergency reserve sweep"
                  className={inputClass}
                />
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--cl-border)] pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsTransferModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isLoading={isSubmittingTransfer}
                  data-testid="submit-transfer-btn"
                >
                  Execute Transfer
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Transaction Inspection, Inline Category Edit & Safe Reversal Modal */}
      {inspectingTx && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="inspect-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInspectingTx(null);
          }}
        >
          <div className="cl-card w-full max-w-lg overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2
                  id="inspect-modal-title"
                  className="text-base font-semibold text-[var(--cl-text)]"
                >
                  Transaction Details
                </h2>
                <p className="font-mono text-[11px] text-[var(--cl-text-muted)]">
                  ID: {inspectingTx.id}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close transaction details"
                onClick={() => setInspectingTx(null)}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="max-h-[76vh] space-y-4 overflow-y-auto p-5 text-xs">
              {inspectError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[var(--cl-radius-sm)] border border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] px-3 py-2 text-xs text-[var(--cl-expense)]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{inspectError}</span>
                </div>
              )}

              <div className="rounded-[var(--cl-radius-md)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] p-4">
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge tone={getSignedFlow(inspectingTx).badgeTone}>
                    {getSignedFlow(inspectingTx).badgeLabel}
                  </StatusBadge>
                  {inspectingTx.isReversed && <StatusBadge tone="warning">Reversed</StatusBadge>}
                </div>
                <p className="mt-2 text-sm font-semibold text-[var(--cl-text)]">
                  {inspectingTx.description}
                </p>
                <div className="mt-2 font-mono text-lg font-bold tabular-nums text-[var(--cl-text)]">
                  {getSignedFlow(inspectingTx).sign}
                  <CurrencyValue
                    amount={inspectingTx.amount}
                    currency={
                      (inspectingTx.accountId
                        ? accountById.get(inspectingTx.accountId)?.currency
                        : undefined) || currency
                    }
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] p-3">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--cl-text-muted)]">
                    Accounting Date
                  </span>
                  <p className="mt-1 font-mono font-medium text-[var(--cl-text)]">
                    {formatDate(inspectingTx.date)}
                  </p>
                </div>
                <div className="rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] p-3">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--cl-text-muted)]">
                    Account
                  </span>
                  <p className="mt-1 font-medium text-[var(--cl-text)]">
                    {inspectingTx.accountName ||
                      (inspectingTx.accountId
                        ? accountById.get(inspectingTx.accountId)?.name
                        : 'Unassigned')}
                  </p>
                </div>
                <div className="rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] p-3">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--cl-text-muted)]">
                    Merchant / Counterparty
                  </span>
                  <p className="mt-1 font-medium text-[var(--cl-text)]">
                    {inspectingTx.counterpartyAccountName || inspectingTx.merchant || 'Unspecified'}
                  </p>
                </div>
                <div className="rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] p-3">
                  <span className="text-[10px] uppercase tracking-wider text-[var(--cl-text-muted)]">
                    Payment Method
                  </span>
                  <p className="mt-1 font-medium text-[var(--cl-text)]">
                    {inspectingTx.paymentMethod}
                  </p>
                </div>
              </div>

              {inspectingTx.originalCurrency && inspectingTx.originalAmount !== undefined && (
                <div
                  className="rounded-[var(--cl-radius-sm)] border border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] p-3 text-xs"
                  data-testid="tx-fx-provenance"
                >
                  <span className="text-[10px] uppercase tracking-wider text-[var(--cl-text-muted)]">
                    Foreign Exchange Provenance
                  </span>
                  <p className="mt-1 font-mono text-[var(--cl-text)]">
                    Original: {formatCurrency(inspectingTx.originalAmount, inspectingTx.originalCurrency)}{' '}
                    {inspectingTx.originalCurrency}
                    {inspectingTx.exchangeRate
                      ? ` · Rate: 1 ${inspectingTx.originalCurrency} = ${inspectingTx.exchangeRate.toFixed(6)} ${inspectingTx.convertedCurrency || currency}`
                      : ''}
                  </p>
                </div>
              )}

              {/* Inline Category Editor */}
              <div className="rounded-[var(--cl-radius-md)] border border-[var(--cl-border)] p-3.5">
                <label
                  htmlFor="inline-category-select"
                  className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-[var(--cl-text-muted)]"
                >
                  Quick Category Override
                </label>
                <div className="flex items-center gap-2">
                  <select
                    id="inline-category-select"
                    value={inlineCategory}
                    onChange={(e) => setInlineCategory(e.target.value as TransactionCategory)}
                    className={inputClass}
                  >
                    {ALL_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    isLoading={isUpdatingCategory}
                    disabled={inlineCategory === inspectingTx.category}
                    onClick={handleInlineCategorySave}
                    data-testid="save-inline-category-btn"
                  >
                    Update
                  </Button>
                </div>
              </div>

              {/* Safe Audit-Preserving Reversal */}
              <div className="rounded-[var(--cl-radius-md)] border border-[var(--cl-border)] p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--cl-text-muted)]">
                    Safe Reversal
                  </span>
                  {inspectingTx.isReversed && (
                    <span className="text-[11px] font-medium text-[var(--cl-warning)]">
                      Already reversed
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-[var(--cl-text-secondary)]">
                  Preserves the original entry in the ledger and posts a compensating reversal
                  {inspectingTx.type === 'TRANSFER' ? ' across both transfer accounts.' : '.'}
                </p>
                {!inspectingTx.isReversed && (
                  <div className="mt-2.5 flex items-center gap-2">
                    <input
                      type="text"
                      aria-label="Reversal reason"
                      value={reversalReason}
                      onChange={(e) => setReversalReason(e.target.value)}
                      placeholder="Optional reversal reason..."
                      className={inputClass}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                      isLoading={isReversing}
                      onClick={handleReverseTransaction}
                      data-testid="reverse-tx-btn"
                    >
                      Reverse
                    </Button>
                  </div>
                )}
              </div>

              {/* Integrity Hash */}
              <div className="rounded-[var(--cl-radius-md)] border border-[var(--cl-border)] bg-[var(--cl-surface-2)] p-3.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--cl-text)]">
                    <ShieldCheck className="h-4 w-4 text-[var(--cl-primary)]" />
                    SHA-256 Ledger Digest
                  </span>
                  <span className="font-mono text-[11px] text-[var(--cl-text-muted)]">
                    Block #{inspectingTx.blockNumber}
                  </span>
                </div>
                <p className="mt-2 break-all rounded border border-[var(--cl-border)] bg-[var(--cl-surface)] p-2 font-mono text-[11px] text-[var(--cl-text-secondary)]">
                  {inspectingTx.blockchainHash || 'Unanchored'}
                </p>
                <div className="mt-2 flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      const target = inspectingTx;
                      setInspectingTx(null);
                      openVerifyModal(target);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--cl-primary)] hover:underline"
                  >
                    <span>Verify Cryptographic Integrity</span>
                    <ShieldCheck className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>

            <div className="flex justify-end border-t border-[var(--cl-border)] px-5 py-3.5">
              <Button variant="secondary" size="sm" onClick={() => setInspectingTx(null)}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Accessible Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-tx-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeleteTarget(null);
          }}
        >
          <div className="cl-card w-full max-w-md overflow-hidden shadow-2xl">
            <div className="p-5">
              <div className="flex items-start gap-3">
                <div className="rounded-lg bg-[var(--cl-expense-subtle)] p-2 text-[var(--cl-expense)]">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h2
                    id="delete-tx-title"
                    className="text-base font-semibold text-[var(--cl-text)]"
                  >
                    Delete Transaction?
                  </h2>
                  <p className="text-xs text-[var(--cl-text-secondary)]">
                    Permanently removing{' '}
                    <strong className="text-[var(--cl-text)]">{deleteTarget.description}</strong>{' '}
                    will restore{' '}
                    {deleteTarget.type === 'TRANSFER'
                      ? 'both linked transfer account balances and remove both transfer legs.'
                      : 'the linked account balance.'}{' '}
                    To keep an immutable audit trail, use <strong>Reverse</strong> instead.
                  </p>
                </div>
              </div>

              {deleteError && (
                <div
                  role="alert"
                  className="mt-3 rounded-[var(--cl-radius-sm)] border border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] px-3 py-2 text-xs text-[var(--cl-expense)]"
                >
                  {deleteError}
                </div>
              )}

              <div className="mt-5 flex items-center justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(null)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  isLoading={isDeleting}
                  onClick={handleConfirmDelete}
                  data-testid="confirm-delete-tx-btn"
                >
                  Delete Permanently
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Batch Import Modal */}
      {isImportModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="import-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsImportModalOpen(false);
          }}
        >
          <div className="cl-card w-full max-w-lg overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--cl-border)] px-5 py-4">
              <div>
                <h2
                  id="import-modal-title"
                  className="text-base font-semibold text-[var(--cl-text)]"
                >
                  Batch Import Transactions
                </h2>
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  Paste CSV rows (Date, Description, Amount, Category, Type, Method) or a JSON
                  array.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close import dialog"
                onClick={() => setIsImportModalOpen(false)}
                className="rounded-md p-1 text-[var(--cl-text-muted)] hover:bg-[var(--cl-surface-2)] hover:text-[var(--cl-text)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <textarea
                rows={7}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder={
                  'Date,Description,Amount,Category,Type,PaymentMethod\n2026-03-10,Whole Foods Market,84.50,Groceries,EXPENSE,Debit Card'
                }
                className={`${inputClass} font-mono`}
              />

              {importStatus && (
                <div
                  role="status"
                  className={`flex items-center gap-2 rounded-[var(--cl-radius-sm)] border px-3 py-2 text-xs ${
                    importStatus.tone === 'positive'
                      ? 'border-[var(--cl-primary-border)] bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)]'
                      : 'border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] text-[var(--cl-expense)]'
                  }`}
                >
                  {importStatus.tone === 'positive' ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                  )}
                  <span>{importStatus.text}</span>
                </div>
              )}

              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setIsImportModalOpen(false)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  isLoading={isImporting}
                  disabled={!importText.trim()}
                  onClick={handleBatchImport}
                >
                  Import Rows
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
