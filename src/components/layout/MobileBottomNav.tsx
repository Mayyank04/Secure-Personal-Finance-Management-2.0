import React, { useRef, useState } from 'react';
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
import { useFocusTrap } from '../../hooks/useFocusTrap';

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
  const sheetRef = useRef<HTMLDivElement>(null);

  useFocusTrap(sheetRef, quickSheetOpen, () => setQuickSheetOpen(false));

  const navigate = (tab: NavigationTab) => {
    setQuickSheetOpen(false);
    setActiveTab(tab);
  };

  return (
    <>
      {/* Quick Action Bottom Sheet (< lg) */}
      {quickSheetOpen && (
        <div
          className="fixed inset-0 z-40 lg:hidden bg-black/60 backdrop-blur-xs flex items-end justify-center p-3 cl-safe-sheet-bottom"
          onClick={(e) => {
            if (e.target === e.currentTarget) setQuickSheetOpen(false);
          }}
        >
          <div
            ref={sheetRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="quick-actions-sheet-title"
            data-testid="mobile-quick-actions-sheet"
            className="w-full max-w-md cl-glass-strong border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-xl)] shadow-[var(--cl-shadow-lg)] p-4 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h2
                id="quick-actions-sheet-title"
                className="text-xs font-semibold uppercase tracking-wider text-[var(--cl-text-secondary)]"
              >
                Quick Actions
              </h2>
              <button
                type="button"
                onClick={() => setQuickSheetOpen(false)}
                aria-label="Close quick actions"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[var(--cl-radius-md)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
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
                className="min-h-[72px] flex flex-col items-start justify-center gap-1.5 p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-left cursor-pointer"
              >
                <PlusCircle className="w-5 h-5 text-[var(--cl-primary)]" aria-hidden="true" />
                <div>
                  <div className="text-xs font-semibold text-[var(--cl-text)]">Add Entry</div>
                  <div className="text-[11px] text-[var(--cl-text-secondary)]">
                    Income or expense
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setQuickSheetOpen(false);
                  setIsReceiptModalOpen(true);
                }}
                className="min-h-[72px] flex flex-col items-start justify-center gap-1.5 p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-left cursor-pointer"
              >
                <Camera className="w-5 h-5 text-[var(--cl-primary)]" aria-hidden="true" />
                <div>
                  <div className="text-xs font-semibold text-[var(--cl-text)]">Scan Receipt</div>
                  <div className="text-[11px] text-[var(--cl-text-secondary)]">OCR extraction</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setQuickSheetOpen(false);
                  setIsVoiceModalOpen(true);
                }}
                className="min-h-[72px] flex flex-col items-start justify-center gap-1.5 p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-left cursor-pointer"
              >
                <Mic className="w-5 h-5 text-[var(--cl-ai)]" aria-hidden="true" />
                <div>
                  <div className="text-xs font-semibold text-[var(--cl-text)]">Voice Entry</div>
                  <div className="text-[11px] text-[var(--cl-text-secondary)]">Spoken expense</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setQuickSheetOpen(false);
                  setIsChatOpen(true);
                }}
                className="min-h-[72px] flex flex-col items-start justify-center gap-1.5 p-3.5 rounded-[var(--cl-radius-lg)] bg-[var(--cl-ai-subtle)] border border-[var(--cl-ai-border)] text-left cursor-pointer"
              >
                <Bot className="w-5 h-5 text-[var(--cl-ai)]" aria-hidden="true" />
                <div>
                  <div className="text-xs font-semibold text-[var(--cl-text)]">Ask AI</div>
                  <div className="text-[11px] text-[var(--cl-text-secondary)]">
                    Ledger assistant
                  </div>
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Glass Mobile Bottom Navigation Dock with Safe-Area Handling */}
      <nav
        aria-label="Mobile navigation"
        data-testid="mobile-bottom-nav"
        className="lg:hidden fixed inset-x-3 cl-safe-bottom-nav z-40 mx-auto max-w-md cl-glass-strong border border-[var(--cl-border-strong)] rounded-2xl shadow-[var(--cl-shadow-lg)] px-2 py-1.5"
      >
        <div className="grid grid-cols-5 items-center gap-1">
          <button
            type="button"
            onClick={() => navigate('dashboard')}
            aria-current={activeTab === 'dashboard' ? 'page' : undefined}
            className={`min-h-[44px] min-w-[44px] flex flex-col items-center justify-center gap-0.5 py-1 rounded-xl text-[11px] font-medium transition-colors cursor-pointer ${
              activeTab === 'dashboard'
                ? 'text-[var(--cl-primary)] bg-[var(--cl-primary-subtle)]'
                : 'text-[var(--cl-text-secondary)]'
            }`}
          >
            <LayoutDashboard className="w-4 h-4" aria-hidden="true" />
            <span>Home</span>
          </button>

          <button
            type="button"
            onClick={() => navigate('accounts')}
            aria-current={activeTab === 'accounts' ? 'page' : undefined}
            className={`min-h-[44px] min-w-[44px] flex flex-col items-center justify-center gap-0.5 py-1 rounded-xl text-[11px] font-medium transition-colors cursor-pointer ${
              activeTab === 'accounts'
                ? 'text-[var(--cl-primary)] bg-[var(--cl-primary-subtle)]'
                : 'text-[var(--cl-text-secondary)]'
            }`}
          >
            <Wallet className="w-4 h-4" aria-hidden="true" />
            <span>Wallet</span>
          </button>

          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setQuickSheetOpen((v) => !v)}
              aria-label="Open quick actions"
              aria-expanded={quickSheetOpen}
              data-testid="mobile-quick-actions-btn"
              className="w-11 h-11 min-h-[44px] min-w-[44px] rounded-xl bg-[var(--cl-primary)] text-[var(--cl-primary-fg)] hover:bg-[var(--cl-primary-hover)] flex items-center justify-center shadow-md transition-transform active:scale-95 cursor-pointer"
            >
              <Plus
                aria-hidden="true"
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
            className={`min-h-[44px] min-w-[44px] flex flex-col items-center justify-center gap-0.5 py-1 rounded-xl text-[11px] font-medium transition-colors cursor-pointer ${
              activeTab === 'insights'
                ? 'text-[var(--cl-ai)] bg-[var(--cl-ai-subtle)]'
                : 'text-[var(--cl-text-secondary)]'
            }`}
          >
            <BrainCircuit className="w-4 h-4" aria-hidden="true" />
            <span>Insights</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setQuickSheetOpen(false);
              onOpenDrawer();
            }}
            aria-label="More views"
            className="min-h-[44px] min-w-[44px] flex flex-col items-center justify-center gap-0.5 py-1 rounded-xl text-[11px] font-medium text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] transition-colors cursor-pointer"
          >
            <Menu className="w-4 h-4" aria-hidden="true" />
            <span>More</span>
          </button>
        </div>
      </nav>
    </>
  );
};
