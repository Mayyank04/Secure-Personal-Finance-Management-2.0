import React, { useState, useRef, useEffect } from 'react';
import {
  ShieldCheck,
  Bell,
  FileText,
  LogOut,
  Settings,
  ChevronDown,
  Layers,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Shield,
  Menu,
  Search,
  Plus,
  Sun,
  Moon,
  Eye,
  EyeOff,
  Bot,
} from 'lucide-react';
import { useAuth, NavigationTab } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { formatTime } from '../../lib/utils';
import { GlobalQuickActionMenu } from './GlobalQuickActionMenu';
import { CurrencyConverterModal } from '../currency/CurrencyConverterModal';

interface NavbarProps {
  onToggleSidebar?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({ onToggleSidebar }) => {
  const {
    user,
    currency,
    setCurrency,
    setActiveTab,
    notifications,
    unreadNotifsCount,
    markNotifAsRead,
    markAllNotifsAsRead,
    isChatOpen,
    setIsChatOpen,
    setIsCommandMenuOpen,
    isCurrencyModalOpen,
    setIsCurrencyModalOpen,
    setIsAuthModalOpen,
    setAuthModalMode,
    logout,
  } = useAuth();

  const {
    resolvedTheme,
    toggleTheme,
    isPrivacyMasked,
    togglePrivacyMasked,
    pushToast,
  } = useTheme();

  const [showNotifs, setShowNotifs] = useState<boolean>(false);
  const [showUserMenu, setShowUserMenu] = useState<boolean>(false);
  const [showQuickActions, setShowQuickActions] = useState<boolean>(false);
  const notifRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(event.target as Node)) {
        setShowNotifs(false);
      }
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setShowUserMenu(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowNotifs(false);
        setShowUserMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleEscape);
    };
  }, []);

  return (
    <header className="sticky top-0 z-40 w-full cl-glass border-b border-[var(--cl-border)]">
      <div className="flex items-center justify-between h-16 px-2.5 sm:px-5 lg:px-6 gap-1.5 sm:gap-2">
        {/* Left: Mobile Drawer Trigger + Brand */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onToggleSidebar}
            aria-label="Open navigation menu"
            className="lg:hidden p-1.5 sm:p-2 rounded-[var(--cl-radius-md)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors cursor-pointer shrink-0"
          >
            <Menu className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('dashboard')}
            className="flex items-center gap-2 text-left cursor-pointer shrink-0"
          >
            <div className="flex items-center justify-center w-8 h-8 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary)] text-[var(--cl-primary-fg)] shrink-0">
              <ShieldCheck className="w-4 h-4 stroke-[2.4]" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-[var(--cl-text)] text-sm tracking-tight whitespace-nowrap">
                  CipherLedger
                </span>
                <span className="hidden sm:inline-flex px-1.5 py-0.5 rounded-[var(--cl-radius-sm)] text-[10px] font-mono font-semibold bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] border border-[var(--cl-primary-border)]">
                  3.0
                </span>
              </div>
              <p className="text-[11px] text-[var(--cl-text-muted)] hidden xl:block leading-tight">
                Personal Finance OS
              </p>
            </div>
          </button>
        </div>

        {/* Center: Command Palette Search Trigger (Desktop lg+ so tablet 768px stays spacious) */}
        <div className="hidden lg:flex items-center gap-2 flex-1 max-w-md mx-2">
          <button
            type="button"
            onClick={() => setIsCommandMenuOpen(true)}
            className="w-full h-9 flex items-center gap-2.5 px-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] hover:bg-[var(--cl-surface-2)] border border-[var(--cl-border)] hover:border-[var(--cl-border-strong)] text-xs text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] transition-colors cursor-pointer"
          >
            <Search className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="flex-1 text-left truncate">Search accounts, transactions, or commands...</span>
            <kbd
              aria-hidden="true"
              className="px-1.5 py-0.5 rounded bg-[var(--cl-surface)] border border-[var(--cl-border)] text-[10px] font-mono text-[var(--cl-text-secondary)] font-semibold"
            >
              ⌘K
            </kbd>
          </button>
        </div>

        {/* Right: Actions & Controls */}
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {/* Mobile & Tablet Search Button */}
          <button
            type="button"
            onClick={() => setIsCommandMenuOpen(true)}
            aria-label="Search commands"
            className="lg:hidden p-2 rounded-[var(--cl-radius-md)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors cursor-pointer"
          >
            <Search className="w-4 h-4" />
          </button>

          {/* Desktop Quick Actions (+) */}
          <div className="relative hidden sm:block">
            <button
              type="button"
              onClick={() => setShowQuickActions((v) => !v)}
              aria-label="Quick Add — Open quick actions"
              aria-expanded={showQuickActions}
              className="h-9 px-2.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary)] hover:bg-[var(--cl-primary-hover)] text-[var(--cl-primary-fg)] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" aria-hidden="true" />
              <span className="hidden xl:inline">Quick Add</span>
            </button>
            <GlobalQuickActionMenu
              isOpen={showQuickActions}
              onClose={() => setShowQuickActions(false)}
              onOpenCurrencyModal={() => setIsCurrencyModalOpen(true)}
            />
          </div>

          {/* Privacy Mask Toggle (sm+ in header; also available in Command Palette & Settings on mobile) */}
          <button
            type="button"
            onClick={() => {
              togglePrivacyMasked();
              pushToast({
                title: isPrivacyMasked ? 'Amounts visible' : 'Privacy mode enabled',
                description: isPrivacyMasked
                  ? 'Monetary balances are now visible.'
                  : 'Monetary figures are hidden across supported cards.',
                variant: 'info',
              });
            }}
            title={isPrivacyMasked ? 'Show monetary values' : 'Hide monetary values'}
            aria-label={isPrivacyMasked ? 'Show monetary values' : 'Hide monetary values'}
            aria-pressed={isPrivacyMasked}
            className={`hidden sm:inline-flex p-2 rounded-[var(--cl-radius-md)] border transition-colors cursor-pointer ${isPrivacyMasked
              ? 'bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] border-[var(--cl-primary-border)]'
              : 'border-transparent text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)]'
              }`}
          >
            {isPrivacyMasked ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>

          {/* Dark / Light Theme Switcher */}
          <button
            type="button"
            onClick={toggleTheme}
            title={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            aria-label={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            data-testid="theme-toggle-btn"
            className="p-2 rounded-[var(--cl-radius-md)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors cursor-pointer"
          >
            {resolvedTheme === 'dark' ? (
              <Sun className="w-4 h-4" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>

          {/* Currency Selector */}
          <div className="relative hidden sm:block">
            <select
              aria-label="Display currency"
              value={currency}
              onChange={(e) => setCurrency(e.target.value as 'INR' | 'USD' | 'EUR' | 'GBP')}
              className="appearance-none h-9 bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] hover:border-[var(--cl-border-strong)] rounded-[var(--cl-radius-md)] pl-2.5 pr-7 text-xs font-mono font-medium text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)] cursor-pointer"
            >
              <option value="INR">₹ INR</option>
              <option value="USD">$ USD</option>
              <option value="EUR">€ EUR</option>
              <option value="GBP">£ GBP</option>
            </select>
            <ChevronDown className="w-3 h-3 text-[var(--cl-text-muted)] absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>

          {/* AI Assistant Drawer Toggle (sm+ in header; accessible on narrow mobile via floating dock + sheet) */}
          <button
            type="button"
            onClick={() => setIsChatOpen(!isChatOpen)}
            aria-label="Ask AI — Financial Assistant"
            aria-pressed={isChatOpen}
            className={`hidden sm:flex h-9 px-3 rounded-[var(--cl-radius-md)] text-xs font-semibold items-center gap-1.5 border transition-colors cursor-pointer ${isChatOpen
              ? 'bg-[var(--cl-ai)] text-[var(--cl-ai-fg)] border-transparent'
              : 'bg-[var(--cl-ai-subtle)] text-[var(--cl-ai)] border-[var(--cl-ai-border)] hover:bg-[var(--cl-ai)] hover:text-[var(--cl-ai-fg)]'
              }`}
          >
            <Bot className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Ask AI</span>
          </button>

          {/* Notifications Tray */}
          <div className="relative" ref={notifRef}>
            <button
              type="button"
              onClick={() => setShowNotifs((v) => !v)}
              aria-label="Notifications"
              aria-expanded={showNotifs}
              className="relative p-2 rounded-[var(--cl-radius-md)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors cursor-pointer"
            >
              <Bell className="w-4 h-4" />
              {unreadNotifsCount > 0 && (
                <span
                  aria-label={`${unreadNotifsCount} unread notifications`}
                  className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[var(--cl-primary)] ring-2 ring-[var(--cl-surface)]"
                />
              )}
            </button>

            {showNotifs && (
              <div
                role="dialog"
                aria-label="Notifications panel"
                className="absolute right-0 mt-2 w-80 sm:w-96 rounded-[var(--cl-radius-lg)] cl-glass-strong border border-[var(--cl-border-strong)] shadow-[var(--cl-shadow-lg)] overflow-hidden z-50"
              >
                <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--cl-border)] bg-[var(--cl-bg-elevated)]">
                  <div className="flex items-center gap-2">
                    <Bell className="w-4 h-4 text-[var(--cl-primary)]" />
                    <span className="text-xs font-semibold text-[var(--cl-text)]">
                      Notifications
                    </span>
                    {unreadNotifsCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded-[var(--cl-radius-sm)] text-[10px] font-mono font-semibold bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] border border-[var(--cl-primary-border)]">
                        {unreadNotifsCount}
                      </span>
                    )}
                  </div>
                  {unreadNotifsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => markAllNotifsAsRead()}
                      className="text-[11px] font-medium text-[var(--cl-primary)] hover:underline cursor-pointer"
                    >
                      Mark all read
                    </button>
                  )}
                </div>

                <div className="max-h-80 overflow-y-auto divide-y divide-[var(--cl-border)]">
                  {!notifications || notifications.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[var(--cl-text-muted)]">
                      All caught up. No active alerts.
                    </div>
                  ) : (
                    notifications.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          markNotifAsRead(n.id);
                          if (n.actionUrl) {
                            setActiveTab(n.actionUrl as NavigationTab);
                            setShowNotifs(false);
                          }
                        }}
                        className={`w-full p-3.5 text-left transition-colors cursor-pointer hover:bg-[var(--cl-surface-2)] flex items-start gap-3 ${!n.isRead ? 'bg-[var(--cl-primary-subtle)]/40' : ''
                          }`}
                      >
                        <div className="mt-0.5 shrink-0">
                          {n.type === 'UNUSUAL_SPENDING' ? (
                            <AlertTriangle className="w-4 h-4 text-[var(--cl-warning)]" />
                          ) : n.type === 'BLOCKCHAIN_VERIFICATION' ? (
                            <Lock className="w-4 h-4 text-[var(--cl-primary)]" />
                          ) : (
                            <CheckCircle2 className="w-4 h-4 text-[var(--cl-primary)]" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--cl-text)] truncate">
                              {n.title}
                            </span>
                            <span className="text-[10px] font-mono text-[var(--cl-text-muted)] shrink-0">
                              {formatTime(n.timestamp)}
                            </span>
                          </div>
                          <p className="text-xs text-[var(--cl-text-secondary)] mt-0.5 line-clamp-2">
                            {n.message}
                          </p>
                        </div>
                      </button>
                    ))
                  )}
                </div>

                <div className="p-2.5 border-t border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('reports');
                      setShowNotifs(false);
                    }}
                    className="text-xs font-medium text-[var(--cl-primary)] hover:underline cursor-pointer"
                  >
                    Manage Reports &amp; Notifications →
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* User Account Menu */}
          <div className="relative" ref={userMenuRef}>
            {user ? (
              <button
                type="button"
                onClick={() => setShowUserMenu((v) => !v)}
                aria-expanded={showUserMenu}
                aria-haspopup="menu"
                className="flex items-center gap-2 p-1 rounded-[var(--cl-radius-md)] hover:bg-[var(--cl-surface-2)] transition-colors border border-transparent hover:border-[var(--cl-border)] cursor-pointer"
              >
                <span className="sr-only">Account menu</span>
                <div
                  aria-hidden="true"
                  className="w-7 h-7 rounded-[var(--cl-radius-sm)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] flex items-center justify-center text-xs font-bold text-[var(--cl-primary)]"
                >
                  {user.name.slice(0, 2).toUpperCase()}
                </div>
                <div className="hidden xl:block text-left pr-1">
                  <div className="text-xs font-semibold text-[var(--cl-text)] leading-tight max-w-[120px] truncate">
                    {user.name}
                  </div>
                  <div className="text-[10px] text-[var(--cl-text-muted)] font-mono">
                    {user.mfaEnabled ? 'MFA Active' : 'Session Active'}
                  </div>
                </div>
                <ChevronDown
                  aria-hidden="true"
                  className="w-3.5 h-3.5 text-[var(--cl-text-muted)] hidden sm:block"
                />
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setAuthModalMode('login');
                    setIsAuthModalOpen(true);
                  }}
                  className="px-3 py-1.5 rounded-[var(--cl-radius-md)] text-xs font-medium text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors cursor-pointer"
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthModalMode('signup');
                    setIsAuthModalOpen(true);
                  }}
                  className="px-3 py-1.5 rounded-[var(--cl-radius-md)] text-xs font-semibold bg-[var(--cl-primary)] text-[var(--cl-primary-fg)] hover:bg-[var(--cl-primary-hover)] transition-colors cursor-pointer"
                >
                  Register
                </button>
              </div>
            )}

            {showUserMenu && user && (
              <div
                role="menu"
                className="absolute right-0 mt-2 w-64 rounded-[var(--cl-radius-lg)] cl-glass-strong border border-[var(--cl-border-strong)] shadow-[var(--cl-shadow-lg)] p-1.5 z-50"
              >
                <div className="px-3 py-2.5 border-b border-[var(--cl-border)] mb-1">
                  <p className="text-xs font-semibold text-[var(--cl-text)] truncate">{user.name}</p>
                  <p className="text-[11px] text-[var(--cl-text-muted)] font-mono truncate">
                    {user.email}
                  </p>
                  <div className="flex items-center gap-1.5 mt-2">
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] border border-[var(--cl-primary-border)]">
                      MFA: {user.mfaEnabled ? 'ON' : 'OFF'}
                    </span>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-[var(--cl-ai-subtle)] text-[var(--cl-ai)] border border-[var(--cl-ai-border)]">
                      {user.role}
                    </span>
                  </div>
                </div>

                <div className="space-y-0.5 text-xs">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActiveTab('security');
                      setShowUserMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[var(--cl-radius-md)] text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors text-left cursor-pointer"
                  >
                    <Shield className="w-4 h-4 text-[var(--cl-primary)]" />
                    <span>Security &amp; Privacy</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActiveTab('blockchain');
                      setShowUserMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[var(--cl-radius-md)] text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors text-left cursor-pointer"
                  >
                    <Layers className="w-4 h-4 text-[var(--cl-ai)]" />
                    <span>Audit Chain Explorer</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActiveTab('settings');
                      setShowUserMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[var(--cl-radius-md)] text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors text-left cursor-pointer"
                  >
                    <Settings className="w-4 h-4 text-[var(--cl-text-muted)]" />
                    <span>Settings</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActiveTab('terms');
                      setShowUserMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[var(--cl-radius-md)] text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors text-left cursor-pointer"
                  >
                    <FileText className="w-4 h-4 text-[var(--cl-text-muted)]" />
                    <span>Terms of Service</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActiveTab('privacy');
                      setShowUserMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[var(--cl-radius-md)] text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors text-left cursor-pointer"
                  >
                    <Lock className="w-4 h-4 text-[var(--cl-text-muted)]" />
                    <span>Privacy Policy</span>
                  </button>
                </div>

                <div className="border-t border-[var(--cl-border)] mt-1 pt-1">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      logout();
                      setShowUserMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-[var(--cl-radius-md)] text-[var(--cl-expense)] hover:bg-[var(--cl-expense-subtle)] transition-colors text-left text-xs font-medium cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <CurrencyConverterModal
        isOpen={isCurrencyModalOpen}
        onClose={() => setIsCurrencyModalOpen(false)}
        defaultCurrency={currency}
      />
    </header>
  );
};
