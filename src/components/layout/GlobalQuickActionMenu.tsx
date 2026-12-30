import React, { useRef, useEffect } from 'react';
import {
  PlusCircle,
  CreditCard,
  PieChart,
  Target,
  FileSpreadsheet,
  Camera,
  Mic,
  Calendar,
  ShieldCheck,
  Globe,
  ArrowRight,
  TrendingDown,
  Repeat,
  Bot,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

interface GlobalQuickActionMenuProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenCurrencyModal?: () => void;
}

export const GlobalQuickActionMenu: React.FC<GlobalQuickActionMenuProps> = ({
  isOpen,
  onClose,
  onOpenCurrencyModal,
}) => {
  const {
    setActiveTab,
    setIsAddTxModalOpen,
    setIsReceiptModalOpen,
    setIsVoiceModalOpen,
    setIsChatOpen,
  } = useAuth();

  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) onClose();
    };
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node) && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const run = (fn: () => void) => {
    fn();
    onClose();
  };

  const actions = [
    {
      title: 'Add Transaction',
      description: 'Record income or expense with category prediction',
      icon: PlusCircle,
      tone: 'primary' as const,
      action: () => {
        setActiveTab('transactions');
        setIsAddTxModalOpen(true);
      },
    },
    {
      title: 'Scan Receipt (OCR)',
      description: 'Extract line items and store in encrypted vault',
      icon: Camera,
      tone: 'primary' as const,
      action: () => setIsReceiptModalOpen(true),
    },
    {
      title: 'Voice Expense Entry',
      description: 'Parse spoken expenses into draft transactions',
      icon: Mic,
      tone: 'ai' as const,
      action: () => setIsVoiceModalOpen(true),
    },
    {
      title: 'Ask AI Assistant',
      description: 'Query spending, budgets, and goals with PII redaction',
      icon: Bot,
      tone: 'ai' as const,
      action: () => setIsChatOpen(true),
    },
    {
      title: 'Import Statement (CSV)',
      description: 'Preview, map columns, and import bank statements',
      icon: FileSpreadsheet,
      tone: 'neutral' as const,
      action: () => setActiveTab('import'),
    },
    {
      title: 'Manage Accounts',
      description: 'Add bank, card, UPI, investment, or cash accounts',
      icon: CreditCard,
      tone: 'neutral' as const,
      action: () => setActiveTab('accounts'),
    },
    {
      title: 'Configure Budgets',
      description: 'Set monthly envelopes and threshold warnings',
      icon: PieChart,
      tone: 'neutral' as const,
      action: () => setActiveTab('budgets'),
    },
    {
      title: 'Savings Goals',
      description: 'Create and fund target-date savings milestones',
      icon: Target,
      tone: 'neutral' as const,
      action: () => setActiveTab('goals'),
    },
    {
      title: 'Bills & Subscriptions',
      description: 'Track upcoming bills and recurring memberships',
      icon: Calendar,
      tone: 'neutral' as const,
      action: () => setActiveTab('bills'),
    },
    {
      title: 'Subscriptions Tracker',
      description: 'Review renewal dates and price changes',
      icon: Repeat,
      tone: 'neutral' as const,
      action: () => setActiveTab('subscriptions'),
    },
    {
      title: 'Loans & EMI',
      description: 'Track debt payoff schedules and EMI balances',
      icon: TrendingDown,
      tone: 'neutral' as const,
      action: () => setActiveTab('debt'),
    },
    {
      title: 'Currency Converter',
      description: 'Convert between INR, USD, EUR, and GBP',
      icon: Globe,
      tone: 'neutral' as const,
      action: () => onOpenCurrencyModal?.(),
    },
    {
      title: 'Security & Privacy',
      description: 'MFA, sessions, retention, and personal data export',
      icon: ShieldCheck,
      tone: 'neutral' as const,
      action: () => setActiveTab('security'),
    },
  ];

  const toneBadge = {
    primary:
      'bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] border-[var(--cl-primary-border)]',
    ai: 'bg-[var(--cl-ai-subtle)] text-[var(--cl-ai)] border-[var(--cl-ai-border)]',
    neutral:
      'bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)] border-[var(--cl-border)]',
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Global quick actions"
      className="absolute right-0 top-full mt-2 w-80 sm:w-96 rounded-[var(--cl-radius-lg)] cl-glass-strong border border-[var(--cl-border-strong)] shadow-[var(--cl-shadow-lg)] overflow-hidden z-50"
    >
      <div className="px-4 py-3 bg-[var(--cl-bg-elevated)] flex items-center justify-between border-b border-[var(--cl-border)]">
        <div>
          <div className="text-xs font-semibold text-[var(--cl-text)]">Quick Actions</div>
          <div className="text-[11px] text-[var(--cl-text-muted)]">
            Jump straight into financial tasks
          </div>
        </div>
        <kbd className="px-1.5 py-0.5 rounded bg-[var(--cl-surface)] border border-[var(--cl-border)] text-[10px] font-mono text-[var(--cl-text-muted)]">
          ESC
        </kbd>
      </div>

      <div className="max-h-[380px] overflow-y-auto p-1.5 space-y-0.5">
        {actions.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.title}
              type="button"
              role="menuitem"
              onClick={() => run(item.action)}
              className="w-full flex items-center gap-3 px-2.5 py-2 rounded-[var(--cl-radius-md)] hover:bg-[var(--cl-surface-2)] text-left transition-colors group cursor-pointer"
            >
              <div
                className={`w-8 h-8 rounded-[var(--cl-radius-sm)] flex items-center justify-center shrink-0 border ${toneBadge[item.tone]}`}
              >
                <Icon className="w-4 h-4" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-xs font-semibold text-[var(--cl-text)] flex items-center justify-between gap-2">
                  <span className="truncate">{item.title}</span>
                  <ArrowRight className="w-3 h-3 text-[var(--cl-text-muted)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                </div>
                <div className="text-[11px] text-[var(--cl-text-muted)] truncate">
                  {item.description}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};
