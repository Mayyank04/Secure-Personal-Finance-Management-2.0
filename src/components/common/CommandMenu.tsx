import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Search,
  PlusCircle,
  Camera,
  Mic,
  Bot,
  BrainCircuit,
  ShieldCheck,
  FileText,
  PieChart,
  Target,
  Layers,
  Settings,
  X,
  ArrowRight,
  TrendingUp,
  CreditCard,
  Building2,
  Calendar,
  Flame,
  TrendingDown,
  FileSpreadsheet,
  Sun,
  Moon,
  Eye,
  EyeOff,
  Lock,
  Globe,
} from 'lucide-react';
import { useAuth, NavigationTab } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { api } from '../../lib/api';
import { formatCurrency } from '../../lib/utils';

interface PaletteItem {
  id: string;
  group: 'Quick Actions' | 'Matching Records' | 'Pages & Views' | 'Preferences';
  label: string;
  subtitle?: string;
  icon: React.ElementType;
  accent?: 'primary' | 'ai' | 'neutral';
  onSelect: () => void;
}

export const CommandMenu: React.FC = () => {
  const {
    isAuthenticated,
    currency,
    isCommandMenuOpen,
    setIsCommandMenuOpen,
    setActiveTab,
    setIsReceiptModalOpen,
    setIsVoiceModalOpen,
    setIsAddTxModalOpen,
    setIsChatOpen,
    setIsCurrencyModalOpen,
  } = useAuth();

  const { resolvedTheme, toggleTheme, isPrivacyMasked, togglePrivacyMasked } = useTheme();

  const [query, setQuery] = useState<string>('');
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [liveAccounts, setLiveAccounts] = useState<
    Array<{ id: string; name: string; institution: string; currentBalance: number }>
  >([]);
  const [liveTransactions, setLiveTransactions] = useState<
    Array<{ id: string; description: string; merchant: string; category: string; amount: number; type: string }>
  >([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandMenuOpen(!isCommandMenuOpen);
      }
      if (e.key === 'Escape' && isCommandMenuOpen) {
        setIsCommandMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isCommandMenuOpen, setIsCommandMenuOpen]);

  // Load lightweight live accounts & recent transactions when opening palette
  useEffect(() => {
    if (!isCommandMenuOpen) {
      setQuery('');
      setActiveIndex(0);
      return;
    }
    inputRef.current?.focus();

    if (!isAuthenticated) return;
    let cancelled = false;
    Promise.all([
      api.getAccounts().catch(() => null),
      api.getTransactions({ limit: '25' }).catch(() => null),
    ]).then(([accRes, txRes]) => {
      if (cancelled) return;
      if (accRes?.accounts) setLiveAccounts(accRes.accounts);
      if (txRes?.transactions) setLiveTransactions(txRes.transactions);
    });
    return () => {
      cancelled = true;
    };
  }, [isCommandMenuOpen, isAuthenticated]);

  const items = useMemo<PaletteItem[]>(() => {
    const closeAnd = (fn: () => void) => () => {
      setIsCommandMenuOpen(false);
      fn();
    };

    const quickActions: PaletteItem[] = [
      {
        id: 'act-add-tx',
        group: 'Quick Actions',
        label: 'Add New Transaction',
        subtitle: 'Open ledger entry modal with AI categorization',
        icon: PlusCircle,
        accent: 'primary',
        onSelect: closeAnd(() => {
          setActiveTab('transactions');
          setIsAddTxModalOpen(true);
        }),
      },
      {
        id: 'act-scan',
        group: 'Quick Actions',
        label: 'Scan Receipt (OCR)',
        subtitle: 'Upload and encrypt a receipt attachment',
        icon: Camera,
        accent: 'primary',
        onSelect: closeAnd(() => setIsReceiptModalOpen(true)),
      },
      {
        id: 'act-voice',
        group: 'Quick Actions',
        label: 'Voice Expense Entry',
        subtitle: 'Parse spoken spending into a structured transaction',
        icon: Mic,
        accent: 'ai',
        onSelect: closeAnd(() => setIsVoiceModalOpen(true)),
      },
      {
        id: 'act-ai',
        group: 'Quick Actions',
        label: 'Open AI Financial Assistant',
        subtitle: 'Ask grounded questions about your ledger',
        icon: Bot,
        accent: 'ai',
        onSelect: closeAnd(() => setIsChatOpen(true)),
      },
      {
        id: 'act-fx',
        group: 'Quick Actions',
        label: 'Open Currency Converter',
        subtitle: 'Convert INR, USD, EUR, and GBP',
        icon: Globe,
        accent: 'neutral',
        onSelect: closeAnd(() => setIsCurrencyModalOpen(true)),
      },
    ];

    const preferences: PaletteItem[] = [
      {
        id: 'pref-theme',
        group: 'Preferences',
        label: resolvedTheme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme',
        subtitle: `Currently using ${resolvedTheme} theme`,
        icon: resolvedTheme === 'dark' ? Sun : Moon,
        accent: 'neutral',
        onSelect: closeAnd(toggleTheme),
      },
      {
        id: 'pref-privacy-mask',
        group: 'Preferences',
        label: isPrivacyMasked ? 'Show Monetary Amounts' : 'Hide Monetary Amounts (Privacy Mode)',
        subtitle: isPrivacyMasked ? 'Balances are currently masked' : 'Mask currency figures on screen',
        icon: isPrivacyMasked ? Eye : EyeOff,
        accent: 'neutral',
        onSelect: closeAnd(togglePrivacyMasked),
      },
    ];

    const pages: { label: string; tab: NavigationTab; icon: React.ElementType; accent?: 'ai' }[] = [
      { label: 'Dashboard Overview', tab: 'dashboard', icon: TrendingUp },
      { label: 'Accounts & Net Worth', tab: 'accounts', icon: Building2 },
      { label: 'Transactions Ledger', tab: 'transactions', icon: CreditCard },
      { label: 'Statement CSV Import', tab: 'import', icon: FileSpreadsheet },
      { label: 'Financial Calendar', tab: 'calendar', icon: Calendar },
      { label: 'Bills & Utilities', tab: 'bills', icon: FileText },
      { label: 'Subscriptions', tab: 'subscriptions', icon: Flame },
      { label: 'Debt & Loans', tab: 'debt', icon: TrendingDown },
      { label: 'Receipt Vault', tab: 'receipts', icon: Camera },
      { label: 'AI Assistant Workspace', tab: 'assistant', icon: Bot, accent: 'ai' },
      { label: 'AI Insights & Forecasts', tab: 'insights', icon: BrainCircuit, accent: 'ai' },
      { label: 'Budgets & Envelopes', tab: 'budgets', icon: PieChart },
      { label: 'Savings Goals', tab: 'goals', icon: Target },
      { label: 'Analytics', tab: 'analytics', icon: Layers },
      { label: 'Cryptographic Audit Chain', tab: 'blockchain', icon: ShieldCheck },
      { label: 'Security & Privacy Controls', tab: 'security', icon: Lock },
      { label: 'KYC Demonstration', tab: 'kyc', icon: ShieldCheck },
      { label: 'Monthly Reports', tab: 'reports', icon: FileText },
      { label: 'Settings', tab: 'settings', icon: Settings },
    ];

    const navItems: PaletteItem[] = pages.map((p) => ({
      id: `nav-${p.tab}`,
      group: 'Pages & Views',
      label: p.label,
      icon: p.icon,
      accent: p.accent || 'neutral',
      onSelect: closeAnd(() => setActiveTab(p.tab)),
    }));

    const q = query.trim().toLowerCase();

    const recordMatches: PaletteItem[] = [];
    if (q.length >= 2) {
      for (const acc of liveAccounts) {
        if (
          acc.name.toLowerCase().includes(q) ||
          (acc.institution || '').toLowerCase().includes(q)
        ) {
          recordMatches.push({
            id: `rec-acc-${acc.id}`,
            group: 'Matching Records',
            label: acc.name,
            subtitle: `${acc.institution} · ${isPrivacyMasked ? '••••' : formatCurrency(acc.currentBalance, currency)}`,
            icon: Building2,
            accent: 'primary',
            onSelect: closeAnd(() => setActiveTab('accounts')),
          });
        }
      }
      for (const tx of liveTransactions) {
        if (
          tx.description.toLowerCase().includes(q) ||
          (tx.merchant || '').toLowerCase().includes(q) ||
          tx.category.toLowerCase().includes(q)
        ) {
          recordMatches.push({
            id: `rec-tx-${tx.id}`,
            group: 'Matching Records',
            label: tx.description,
            subtitle: `${tx.category} · ${isPrivacyMasked ? '••••' : formatCurrency(tx.amount, currency)}`,
            icon: CreditCard,
            accent: 'neutral',
            onSelect: closeAnd(() => setActiveTab('transactions')),
          });
          if (recordMatches.length >= 6) break;
        }
      }
    }

    const base = [...quickActions, ...preferences, ...navItems];
    if (!q) return base;

    const filteredBase = base.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.subtitle && item.subtitle.toLowerCase().includes(q))
    );

    return [...recordMatches, ...filteredBase];
  }, [
    query,
    liveAccounts,
    liveTransactions,
    currency,
    resolvedTheme,
    isPrivacyMasked,
    setActiveTab,
    setIsAddTxModalOpen,
    setIsChatOpen,
    setIsCommandMenuOpen,
    setIsCurrencyModalOpen,
    setIsReceiptModalOpen,
    setIsVoiceModalOpen,
    togglePrivacyMasked,
    toggleTheme,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!isCommandMenuOpen) return null;

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (items.length > 0 ? (prev + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (items.length > 0 ? (prev - 1 + items.length) % items.length : 0));
    } else if (e.key === 'Enter' && items[activeIndex]) {
      e.preventDefault();
      items[activeIndex].onSelect();
    }
  };

  const groups: PaletteItem['group'][] = [
    'Matching Records',
    'Quick Actions',
    'Preferences',
    'Pages & Views',
  ];

  let flatIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-16 sm:pt-24 p-4 bg-black/70 backdrop-blur-xs"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) setIsCommandMenuOpen(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette and global search"
        data-testid="command-palette"
        className="w-full max-w-xl cl-glass-strong rounded-[var(--cl-radius-xl)] shadow-[var(--cl-shadow-lg)] border border-[var(--cl-border-strong)] overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="px-4 py-3.5 border-b border-[var(--cl-border)] flex items-center gap-3">
          <Search className="w-4 h-4 text-[var(--cl-text-muted)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Search accounts, transactions, views, or commands..."
            aria-label="Command palette search"
            className="w-full text-sm text-[var(--cl-text)] placeholder:text-[var(--cl-text-muted)] bg-transparent focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setIsCommandMenuOpen(false)}
            aria-label="Close command palette"
            className="p-1 text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] rounded-[var(--cl-radius-sm)] hover:bg-[var(--cl-surface-2)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-2.5 overflow-y-auto space-y-3 max-h-[420px]">
          {items.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--cl-text-muted)]">
              No matching commands, views, or records for &ldquo;{query}&rdquo;.
            </div>
          ) : (
            groups.map((group) => {
              const groupItems = items.filter((i) => i.group === group);
              if (groupItems.length === 0) return null;

              return (
                <div key={group}>
                  <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--cl-text-muted)]">
                    {group}
                  </div>
                  <div className="space-y-0.5 mt-1">
                    {groupItems.map((item) => {
                      flatIndex += 1;
                      const currentIdx = flatIndex;
                      const isSelected = currentIdx === activeIndex;
                      const Icon = item.icon;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onMouseEnter={() => setActiveIndex(currentIdx)}
                          onClick={item.onSelect}
                          className={`w-full text-left px-3 py-2 rounded-[var(--cl-radius-md)] transition-colors flex items-center justify-between gap-3 cursor-pointer ${
                            isSelected
                              ? 'bg-[var(--cl-primary-subtle)] text-[var(--cl-text)]'
                              : 'text-[var(--cl-text-secondary)] hover:bg-[var(--cl-surface-2)]'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={`p-1.5 rounded-[var(--cl-radius-sm)] border shrink-0 ${
                                item.accent === 'ai'
                                  ? 'bg-[var(--cl-ai-subtle)] text-[var(--cl-ai)] border-[var(--cl-ai-border)]'
                                  : item.accent === 'primary'
                                    ? 'bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] border-[var(--cl-primary-border)]'
                                    : 'bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)] border-[var(--cl-border)]'
                              }`}
                            >
                              <Icon className="w-3.5 h-3.5" />
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-[var(--cl-text)] truncate">
                                {item.label}
                              </div>
                              {item.subtitle && (
                                <div className="text-[11px] text-[var(--cl-text-muted)] truncate">
                                  {item.subtitle}
                                </div>
                              )}
                            </div>
                          </div>
                          <ArrowRight
                            className={`w-3.5 h-3.5 shrink-0 transition-opacity ${
                              isSelected
                                ? 'text-[var(--cl-primary)] opacity-100'
                                : 'text-[var(--cl-text-muted)] opacity-0'
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] flex items-center justify-between text-[11px] text-[var(--cl-text-muted)]">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="px-1.5 py-0.5 rounded bg-[var(--cl-surface)] border border-[var(--cl-border)] text-[var(--cl-text-secondary)] text-[10px] font-mono">
                ↑↓
              </kbd>{' '}
              navigate
            </span>
            <span>
              <kbd className="px-1.5 py-0.5 rounded bg-[var(--cl-surface)] border border-[var(--cl-border)] text-[var(--cl-text-secondary)] text-[10px] font-mono">
                ↵
              </kbd>{' '}
              select
            </span>
            <span>
              <kbd className="px-1.5 py-0.5 rounded bg-[var(--cl-surface)] border border-[var(--cl-border)] text-[var(--cl-text-secondary)] text-[10px] font-mono">
                ESC
              </kbd>{' '}
              close
            </span>
          </div>
          <span className="font-mono text-[10px]">CipherLedger Command</span>
        </div>
      </div>
    </div>
  );
};
