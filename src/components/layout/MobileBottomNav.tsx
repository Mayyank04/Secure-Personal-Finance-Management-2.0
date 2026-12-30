import React, { useState } from 'react';
import {
  LayoutDashboard,
  Wallet,
  Plus,
  BrainCircuit,
  Menu,
  Camera,
  Mic,
  Bot,
  PlusCircle,
  X,
} from 'lucide-react';
import { useAuth, NavigationTab } from '../../context/AuthContext';

interface MobileBottomNavProps {
  onOpenDrawer: () => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({ onOpenDrawer }) => {
  const {
    activeTab,
    setActiveTab,
    setIsAddTxModalOpen,
    setIsReceiptModalOpen,
    setIsVoiceModalOpen,
    setIsChatOpen,
  } = useAuth();
  const [quickSheetOpen, setQuickSheetOpen] = useState(false);

  const navigate = (tab: NavigationTab) => {
    setQuickSheetOpen(false);
    setActiveTab(tab);
  };

  return (
    <>
      {/* Quick Action Bottom Sheet (< lg) */}
      {quickSheetOpen && (
        <div
          className="fixed inset-0 z-40 lg:hidden bg-black/60 backdrop-blur-xs flex items-end justify-center p-3 pb-24"
          onClick={(e) => {
            if (e.target === e.currentTarget) setQuickSheetOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-label="Quick actions"
            className="w-full max-w-md cl-glass-strong border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-xl)] shadow-[var(--cl-shadow-lg)] p-4 space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--cl-text-secondary)]">
                Quick Actions
              </span>
              <button
                type="button"
                onClick={() => setQuickSheetOpen(false)}
                aria-label="Close quick actions"
                className="p-1.5 rounded-[var(--cl-radius-sm)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setQuickSheetOpen(false);
                  setActiveTab('transactions');
                  setIsAddTxModalOpen(true);
                }}
                className="flex flex-col items-start gap-2 p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-left cursor-pointer"
              >
                <PlusCircle className="w-5 h-5 text-[var(--cl-primary)]" />
                <div>
                  <div className="text-xs font-semibold text-[var(--cl-text)]">Add Entry</div>
                  <div className="text-[11px] text-[var(--cl-text-muted)]">Income or expense</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setQuickSheetOpen(false);
                  setIsReceiptModalOpen(true);
                }}
                className="flex flex-col items-start gap-2 p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-left cursor-pointer"
              >
                <Camera className="w-5 h-5 text-[var(--cl-primary)]" />
                <div>
                  <div className="text-xs font-semibold text-[var(--cl-text)]">Scan Receipt</div>
                  <div className="text-[11px] text-[var(--cl-text-muted)]">OCR extraction</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setQuickSheetOpen(false);
                  setIsVoiceModalOpen(true);
                }}
                className="flex flex-col items-start gap-2 p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-left cursor-pointer"
              >
                <Mic className="w-5 h-5 text-[var(--cl-ai)]" />
                <div>
                  <div className="text-xs font-semibold text-[var(--cl-text)]">Voice Entry</div>
                  <div className="text-[11px] text-[var(--cl-text-muted)]">Spoken expense</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setQuickSheetOpen(false);
                  setIsChatOpen(true);
                }}
                className="flex flex-col items-start gap-2 p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-ai-subtle)] border border-[var(--cl-ai-border)] text-left cursor-pointer"
              >
                <Bot className="w-5 h-5 text-[var(--cl-ai)]" />
                <div>
                  <div className="text-xs font-semibold text-[var(--cl-text)]">Ask AI</div>
                  <div className="text-[11px] text-[var(--cl-text-muted)]">Ledger assistant</div>
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Glass Mobile Bottom Navigation Dock */}
      <nav
        aria-label="Mobile navigation"
        data-testid="mobile-bottom-nav"
        className="lg:hidden fixed bottom-3 inset-x-3 z-40 mx-auto max-w-md cl-glass-strong border border-[var(--cl-border-strong)] rounded-2xl shadow-[var(--cl-shadow-lg)] px-2 py-1.5"
      >
        <div className="grid grid-cols-5 items-center gap-1">
          <button
            type="button"
            onClick={() => navigate('dashboard')}
            aria-current={activeTab === 'dashboard' ? 'page' : undefined}
            className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium transition-colors cursor-pointer ${
              activeTab === 'dashboard'
                ? 'text-[var(--cl-primary)] bg-[var(--cl-primary-subtle)]'
                : 'text-[var(--cl-text-secondary)]'
            }`}
          >
            <LayoutDashboard className="w-4 h-4" />
            <span>Home</span>
          </button>

          <button
            type="button"
            onClick={() => navigate('accounts')}
            aria-current={activeTab === 'accounts' ? 'page' : undefined}
            className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium transition-colors cursor-pointer ${
              activeTab === 'accounts'
                ? 'text-[var(--cl-primary)] bg-[var(--cl-primary-subtle)]'
                : 'text-[var(--cl-text-secondary)]'
            }`}
          >
            <Wallet className="w-4 h-4" />
            <span>Wallet</span>
          </button>

          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setQuickSheetOpen((v) => !v)}
              aria-label="Open quick actions"
              aria-expanded={quickSheetOpen}
              className="w-11 h-11 rounded-xl bg-[var(--cl-primary)] text-[var(--cl-primary-fg)] hover:bg-[var(--cl-primary-hover)] flex items-center justify-center shadow-md transition-transform active:scale-95 cursor-pointer"
            >
              <Plus
                className={`w-5 h-5 stroke-[2.5] transition-transform ${
                  quickSheetOpen ? 'rotate-45' : ''
                }`}
              />
            </button>
          </div>

          <button
            type="button"
            onClick={() => navigate('insights')}
            aria-current={activeTab === 'insights' ? 'page' : undefined}
            className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium transition-colors cursor-pointer ${
              activeTab === 'insights'
                ? 'text-[var(--cl-ai)] bg-[var(--cl-ai-subtle)]'
                : 'text-[var(--cl-text-secondary)]'
            }`}
          >
            <BrainCircuit className="w-4 h-4" />
            <span>Insights</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setQuickSheetOpen(false);
              onOpenDrawer();
            }}
            aria-label="More views"
            className="flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] transition-colors cursor-pointer"
          >
            <Menu className="w-4 h-4" />
            <span>More</span>
          </button>
        </div>
      </nav>
    </>
  );
};
