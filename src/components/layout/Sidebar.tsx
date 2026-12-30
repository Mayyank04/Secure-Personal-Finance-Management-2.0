import React, { useRef } from 'react';
import {
  LayoutDashboard,
  Receipt,
  PiggyBank,
  Target,
  BrainCircuit,
  BarChart3,
  ShieldCheck,
  Lock,
  FileText,
  Settings,
  Bot,
  X,
  Building2,
  Calendar,
  Flame,
  TrendingDown,
  FileSpreadsheet,
  PanelLeftClose,
  PanelLeftOpen,
  UserCheck,
  FileScan,
} from 'lucide-react';
import { useAuth, NavigationTab } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useFocusTrap } from '../../hooks/useFocusTrap';

interface SidebarProps {
  isOpen?: boolean;
  onClose?: () => void;
}

interface NavItem {
  id: NavigationTab;
  label: string;
  icon: React.ElementType;
  accent?: 'primary' | 'ai';
}

export const Sidebar: React.FC<SidebarProps> = ({ isOpen = false, onClose }) => {
  const { activeTab, setActiveTab } = useAuth();
  const { isSidebarCollapsed, toggleSidebarCollapsed } = useTheme();
  const asideRef = useRef<HTMLElement>(null);

  useFocusTrap(asideRef, isOpen, onClose);

  const sections: { title: string; items: NavItem[] }[] = [
    {
      title: 'Core Ledger',
      items: [
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
        { id: 'accounts', label: 'Accounts', icon: Building2 },
        { id: 'transactions', label: 'Transactions', icon: Receipt },
        { id: 'import', label: 'Statement Import', icon: FileSpreadsheet },
      ],
    },
    {
      title: 'Obligations',
      items: [
        { id: 'calendar', label: 'Calendar', icon: Calendar },
        { id: 'bills', label: 'Bills & Utilities', icon: FileText },
        { id: 'subscriptions', label: 'Subscriptions', icon: Flame },
        { id: 'debt', label: 'Debt & Loans', icon: TrendingDown },
        { id: 'receipts', label: 'Receipt Vault', icon: FileScan },
      ],
    },
    {
      title: 'Intelligence',
      items: [
        { id: 'assistant', label: 'AI Assistant', icon: Bot, accent: 'ai' },
        { id: 'insights', label: 'AI Insights', icon: BrainCircuit, accent: 'ai' },
        { id: 'budgets', label: 'Budgets', icon: PiggyBank },
        { id: 'goals', label: 'Savings Goals', icon: Target },
        { id: 'analytics', label: 'Analytics', icon: BarChart3 },
      ],
    },
    {
      title: 'Security & Audit',
      items: [
        { id: 'blockchain', label: 'Audit Chain', icon: ShieldCheck },
        { id: 'security', label: 'Security & Privacy', icon: Lock },
        { id: 'kyc', label: 'KYC Demo', icon: UserCheck },
        { id: 'reports', label: 'Reports', icon: FileText },
        { id: 'settings', label: 'Settings', icon: Settings },
      ],
    },
  ];

  const handleSelect = (tab: NavigationTab) => {
    setActiveTab(tab);
    if (onClose) onClose();
  };

  return (
    <>
      {isOpen && (
        <div
          onClick={onClose}
          aria-hidden="true"
          className="fixed inset-0 bg-black/65 backdrop-blur-xs z-40 lg:hidden"
        />
      )}

      <aside
        ref={asideRef}
        role={isOpen ? 'dialog' : undefined}
        aria-modal={isOpen ? true : undefined}
        aria-label="Primary navigation"
        className={`fixed lg:sticky top-0 lg:top-16 left-0 z-50 lg:z-30 h-screen lg:h-[calc(100vh-4rem)] shrink-0 bg-[var(--cl-surface)] border-r border-[var(--cl-border)] flex flex-col justify-between transition-[width,transform] duration-200 ease-out cl-safe-top ${
          isSidebarCollapsed ? 'w-64 lg:w-[74px]' : 'w-64'
        } ${isOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}
      >
        {/* Mobile Drawer Header */}
        <div className="h-16 px-4 flex items-center justify-between border-b border-[var(--cl-border)] lg:hidden">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary)] text-[var(--cl-primary-fg)] flex items-center justify-center">
              <ShieldCheck className="w-4 h-4 stroke-[2.4]" />
            </div>
            <span className="font-bold text-[var(--cl-text)] text-sm tracking-tight">
              CipherLedger
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation menu"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[var(--cl-radius-md)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Desktop Collapse Bar */}
        <div
          className={`hidden lg:flex items-center border-b border-[var(--cl-border)] px-3 py-2.5 ${
            isSidebarCollapsed ? 'justify-center' : 'justify-between'
          }`}
        >
          {!isSidebarCollapsed && (
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--cl-text-muted)] px-1">
              Workspace
            </span>
          )}
          <button
            type="button"
            onClick={toggleSidebarCollapsed}
            title={isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={isSidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-1.5 rounded-[var(--cl-radius-sm)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors cursor-pointer"
          >
            {isSidebarCollapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        </div>

        {/* Nav Groups */}
        <nav className="p-2.5 space-y-4 overflow-y-auto flex-1">
          {sections.map((section) => (
            <div key={section.title}>
              {!isSidebarCollapsed ? (
                <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-[var(--cl-text-muted)] uppercase tracking-wider">
                  {section.title}
                </div>
              ) : (
                <div className="hidden lg:block h-px bg-[var(--cl-border)] mx-2 my-2" />
              )}
              <div className="space-y-0.5">
                {section.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  const isAiAccent = item.accent === 'ai';

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelect(item.id)}
                      title={isSidebarCollapsed ? item.label : undefined}
                      aria-current={isActive ? 'page' : undefined}
                      className={`w-full flex items-center gap-2.5 rounded-[var(--cl-radius-md)] text-[13px] transition-colors cursor-pointer relative ${
                        isSidebarCollapsed
                          ? 'lg:justify-center px-2.5 py-2'
                          : 'px-2.5 py-2'
                      } ${
                        isActive
                          ? isAiAccent
                            ? 'bg-[var(--cl-ai-subtle)] text-[var(--cl-ai)] font-semibold'
                            : 'bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] font-semibold'
                          : 'text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] font-medium'
                      }`}
                    >
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className={`absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full ${
                            isAiAccent ? 'bg-[var(--cl-ai)]' : 'bg-[var(--cl-primary)]'
                          }`}
                        />
                      )}
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          isActive
                            ? isAiAccent
                              ? 'text-[var(--cl-ai)]'
                              : 'text-[var(--cl-primary)]'
                            : 'text-[var(--cl-text-muted)]'
                        }`}
                      />
                      <span
                        className={`truncate ${isSidebarCollapsed ? 'lg:hidden' : ''}`}
                      >
                        {item.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Honest Cryptographic Integrity Footer */}
        <div className="p-2.5 border-t border-[var(--cl-border)] bg-[var(--cl-bg-elevated)]">
          {isSidebarCollapsed ? (
            <div className="hidden lg:flex flex-col items-center gap-2 py-1">
              <button
                type="button"
                onClick={() => handleSelect('security')}
                title="AES-256-GCM Encrypted Vault & Local SHA-256 Audit"
                aria-label="Open security settings"
                className="w-9 h-9 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-[var(--cl-primary)] flex items-center justify-center cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface)] border border-[var(--cl-border)] space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold">
                <span className="flex items-center gap-1.5 text-[var(--cl-primary)]">
                  <span className="h-2 w-2 rounded-full bg-[var(--cl-primary)]" />
                  Ledger Integrity
                </span>
                <span className="font-mono text-[11px] text-[var(--cl-text-muted)]">v3.0</span>
              </div>

              <div className="space-y-1 text-[11px] text-[var(--cl-text-muted)] font-mono">
                <div className="flex justify-between">
                  <span>Vault:</span>
                  <span className="text-[var(--cl-text-secondary)]">AES-256-GCM</span>
                </div>
                <div className="flex justify-between">
                  <span>Audit Chain:</span>
                  <span className="text-[var(--cl-primary)]">SHA-256 Local</span>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-[var(--cl-border)] text-[11px] text-[var(--cl-text-muted)]">
                <button
                  type="button"
                  onClick={() => handleSelect('terms')}
                  className="hover:text-[var(--cl-text)] transition-colors cursor-pointer"
                >
                  Terms
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => handleSelect('privacy')}
                  className="hover:text-[var(--cl-text)] transition-colors cursor-pointer"
                >
                  Privacy
                </button>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => handleSelect('security')}
                  className="hover:text-[var(--cl-text)] transition-colors cursor-pointer"
                >
                  Security
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>
    </>
  );
};
