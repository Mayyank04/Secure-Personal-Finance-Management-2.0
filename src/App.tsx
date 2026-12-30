import React, { Suspense, lazy, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { Mail, CheckCircle2, AlertTriangle } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import { api } from './lib/api';
import { Navbar } from './components/layout/Navbar';
import { Sidebar } from './components/layout/Sidebar';
import { MobileBottomNav } from './components/layout/MobileBottomNav';
import { DemoBanner } from './components/layout/DemoBanner';
import { DashboardView } from './components/dashboard/DashboardView';
import { AccountsView } from './components/accounts/AccountsView';
import { TransactionsView } from './components/transactions/TransactionsView';
import { LandingPage } from './components/landing/LandingPage';
import { AiAssistantDrawer } from './components/chat/AiAssistantDrawer';
import { VerifyModal } from './components/common/VerifyModal';
import { ExplainModal } from './components/common/ExplainModal';
import { AuthModal } from './components/auth/AuthModal';
import { OnboardingModal } from './components/onboarding/OnboardingModal';
import { ReceiptScannerModal } from './components/transactions/ReceiptScannerModal';
import { VoiceExpenseModal } from './components/transactions/VoiceExpenseModal';
import { CommandMenu } from './components/common/CommandMenu';
import { ProductWalkthrough } from './components/common/ProductWalkthrough';
import { MetricCardsGridSkeleton, TableSkeleton } from './components/common/Skeleton';
import { OfflineBanner, ToastViewport } from './components/ui';
import { PwaStatusBar } from './components/pwa/PwaStatusBar';

// Code-split secondary modules to keep initial bundle lean
const CalendarView = lazy(() =>
  import('./components/calendar/CalendarView').then((m) => ({ default: m.CalendarView }))
);
const BillsView = lazy(() =>
  import('./components/bills/BillsView').then((m) => ({ default: m.BillsView }))
);
const SubscriptionsView = lazy(() =>
  import('./components/subscriptions/SubscriptionsView').then((m) => ({
    default: m.SubscriptionsView,
  }))
);
const DebtTrackerView = lazy(() =>
  import('./components/debt/DebtTrackerView').then((m) => ({ default: m.DebtTrackerView }))
);
const ReceiptsVaultView = lazy(() =>
  import('./components/receipts/ReceiptsVaultView').then((m) => ({ default: m.ReceiptsVaultView }))
);
const StatementImportView = lazy(() =>
  import('./components/import/StatementImportView').then((m) => ({
    default: m.StatementImportView,
  }))
);
const AiAssistantView = lazy(() =>
  import('./components/assistant/AiAssistantView').then((m) => ({ default: m.AiAssistantView }))
);
const BudgetsView = lazy(() =>
  import('./components/budgets/BudgetsView').then((m) => ({ default: m.BudgetsView }))
);
const GoalsView = lazy(() =>
  import('./components/goals/GoalsView').then((m) => ({ default: m.GoalsView }))
);
const InsightsView = lazy(() =>
  import('./components/insights/InsightsView').then((m) => ({ default: m.InsightsView }))
);
const BlockchainAuditView = lazy(() =>
  import('./components/blockchain/BlockchainAuditView').then((m) => ({
    default: m.BlockchainAuditView,
  }))
);
const SecurityPrivacyView = lazy(() =>
  import('./components/security/SecurityPrivacyView').then((m) => ({
    default: m.SecurityPrivacyView,
  }))
);
const AnalyticsView = lazy(() =>
  import('./components/analytics/AnalyticsView').then((m) => ({ default: m.AnalyticsView }))
);
const ReportsView = lazy(() =>
  import('./components/reports/ReportsView').then((m) => ({ default: m.ReportsView }))
);
const SettingsView = lazy(() =>
  import('./components/settings/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const KycView = lazy(() =>
  import('./components/kyc/KycView').then((m) => ({ default: m.KycView }))
);
const TermsOfServiceView = lazy(() =>
  import('./components/legal/TermsOfServiceView').then((m) => ({
    default: m.TermsOfServiceView,
  }))
);
const PrivacyPolicyView = lazy(() =>
  import('./components/legal/PrivacyPolicyView').then((m) => ({
    default: m.PrivacyPolicyView,
  }))
);

const ViewLoadingFallback: React.FC = () => (
  <div className="space-y-6" aria-busy="true" aria-label="Loading view">
    <MetricCardsGridSkeleton count={4} />
    <TableSkeleton rows={5} />
  </div>
);

const EmailVerificationNotice: React.FC = () => {
  const { user, isDemoMode, openAuthModal } = useAuth();
  const { pushToast } = useTheme();
  const [dismissed, setDismissed] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [sentMessage, setSentMessage] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);

  if (!user || user.isEmailVerified || isDemoMode || user.id === 'usr-demo-fintech-01' || dismissed) {
    return null;
  }

  const handleResend = async () => {
    if (isSending) return;
    setIsSending(true);
    setSendError(null);
    try {
      const res = await api.resendVerification();
      setSentMessage(res.message || 'Verification email dispatched.');
      pushToast({
        title: 'Verification requested',
        description: res.message || 'Check your inbox for the verification link.',
        variant: 'info',
      });
    } catch (err: unknown) {
      setSendError((err as { message?: string })?.message || 'Unable to resend verification email.');
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div
      role="status"
      data-testid="email-verification-banner"
      className="bg-[var(--cl-surface)] border-b border-[var(--cl-border)] px-4 sm:px-6 lg:px-8 py-2"
    >
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-[var(--cl-text-secondary)] min-w-0">
          {sentMessage ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--cl-primary)] shrink-0" />
          ) : sendError ? (
            <AlertTriangle className="w-3.5 h-3.5 text-[var(--cl-expense)] shrink-0" />
          ) : (
            <Mail className="w-3.5 h-3.5 text-[var(--cl-warning)] shrink-0" />
          )}
          <span className="truncate">
            {sendError ? (
              <span className="text-[var(--cl-expense)]">{sendError}</span>
            ) : sentMessage ? (
              <span className="text-[var(--cl-text)]">{sentMessage}</span>
            ) : (
              <>
                Email <span className="font-mono text-[var(--cl-text)]">{user.email}</span> is not
                yet verified.
              </>
            )}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isSending}
            onClick={handleResend}
            className="px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface-2)] hover:bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] text-[var(--cl-text)] font-medium transition-colors disabled:opacity-50 cursor-pointer"
          >
            {isSending ? 'Sending...' : 'Resend Link'}
          </button>
          <button
            type="button"
            onClick={() => openAuthModal('verify-email')}
            className="px-2.5 py-1 rounded-[var(--cl-radius-sm)] text-[var(--cl-primary)] font-semibold hover:underline cursor-pointer"
          >
            Enter Token
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss email verification reminder"
            className="text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] px-1 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
};

const AppContent: React.FC = () => {
  const {
    user,
    isAuthenticated,
    isLoading,
    isDemoMode,
    activeTab,
    setActiveTab,
    isReceiptModalOpen,
    setIsReceiptModalOpen,
    isVoiceModalOpen,
    setIsVoiceModalOpen,
    openAuthModal,
    verifyTxModalData,
    closeVerifyModal,
    explainModalData,
    closeExplainModal,
  } = useAuth();
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(false);
  const [isWalkthroughOpen, setIsWalkthroughOpen] = useState<boolean>(false);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[var(--cl-bg)] flex items-center justify-center text-[var(--cl-text)]">
        <div className="flex items-center gap-3 px-4 py-3 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-border)]">
          <div className="w-4 h-4 border-2 border-[var(--cl-primary)] border-t-transparent rounded-full animate-spin" />
          <span className="text-xs font-mono tracking-wider text-[var(--cl-text-secondary)]">
            INITIALIZING SECURE SESSION...
          </span>
        </div>
      </div>
    );
  }

  if (activeTab === 'terms') {
    return (
      <div className="cl-themed-scope min-h-screen bg-[var(--cl-bg)] text-[var(--cl-text)] p-4 sm:p-6 flex flex-col justify-between">
        <a href="#main-content" className="cl-skip-link">
          Skip to main content
        </a>
        <OfflineBanner />
        <PwaStatusBar />
        <main id="main-content" tabIndex={-1} className="focus:outline-none">
          <Suspense fallback={<ViewLoadingFallback />}>
            <TermsOfServiceView />
          </Suspense>
        </main>
        <ToastViewport />
      </div>
    );
  }

  if (activeTab === 'privacy') {
    return (
      <div className="cl-themed-scope min-h-screen bg-[var(--cl-bg)] text-[var(--cl-text)] p-4 sm:p-6 flex flex-col justify-between">
        <a href="#main-content" className="cl-skip-link">
          Skip to main content
        </a>
        <OfflineBanner />
        <PwaStatusBar />
        <main id="main-content" tabIndex={-1} className="focus:outline-none">
          <Suspense fallback={<ViewLoadingFallback />}>
            <PrivacyPolicyView />
          </Suspense>
        </main>
        <ToastViewport />
      </div>
    );
  }

  if (!isAuthenticated || activeTab === 'landing') {
    return (
      <div className="cl-themed-scope min-h-screen bg-[var(--cl-bg)] text-[var(--cl-text)]">
        <a href="#main-content" className="cl-skip-link">
          Skip to main content
        </a>
        <OfflineBanner />
        <PwaStatusBar />
        <LandingPage
          onEnterApp={() => {
            if (isAuthenticated) {
              setActiveTab('dashboard');
            } else {
              openAuthModal('login');
            }
          }}
          onOpenTerms={() => setActiveTab('terms')}
          onOpenPrivacy={() => setActiveTab('privacy')}
        />
        <AuthModal />
        <ToastViewport />
      </div>
    );
  }

  const renderActiveView = () => {
    switch (activeTab) {
      case 'dashboard':
        return <DashboardView />;
      case 'accounts':
        return <AccountsView />;
      case 'transactions':
        return <TransactionsView />;
      case 'calendar':
        return <CalendarView />;
      case 'bills':
        return <BillsView />;
      case 'subscriptions':
        return <SubscriptionsView />;
      case 'debt':
        return <DebtTrackerView />;
      case 'receipts':
        return <ReceiptsVaultView />;
      case 'import':
        return <StatementImportView />;
      case 'assistant':
        return <AiAssistantView />;
      case 'budgets':
        return <BudgetsView />;
      case 'goals':
        return <GoalsView />;
      case 'insights':
        return <InsightsView />;
      case 'blockchain':
        return <BlockchainAuditView />;
      case 'security':
        return <SecurityPrivacyView />;
      case 'analytics':
        return <AnalyticsView />;
      case 'reports':
        return <ReportsView />;
      case 'kyc':
        return <KycView />;
      case 'settings':
        return <SettingsView />;
      default:
        return <DashboardView />;
    }
  };

  return (
    <div className="cl-themed-scope min-h-screen bg-[var(--cl-bg)] text-[var(--cl-text)] flex flex-col">
      <a href="#main-content" className="cl-skip-link">
        Skip to main content
      </a>
      <OfflineBanner />
      <PwaStatusBar />
      {(isDemoMode || user?.id === 'usr-demo-fintech-01') && <DemoBanner />}

      <Navbar onToggleSidebar={() => setIsSidebarOpen((prev) => !prev)} />
      <EmailVerificationNotice />

      <div className="flex-1 flex w-full max-w-[1600px] mx-auto">
        <Sidebar isOpen={isSidebarOpen} onClose={() => setIsSidebarOpen(false)} />

        <div className="flex-1 min-w-0 flex flex-col">
          <main
            id="main-content"
            tabIndex={-1}
            className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 py-6 cl-safe-main-bottom focus:outline-none"
          >
            <Suspense fallback={<ViewLoadingFallback />}>{renderActiveView()}</Suspense>
          </main>

          <footer className="border-t border-[var(--cl-border)] bg-[var(--cl-surface)] py-4 px-4 sm:px-6 lg:px-8 mb-20 lg:mb-0">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-[var(--cl-text-muted)]">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[var(--cl-text)]">CipherLedger AI</span>
                <span aria-hidden="true">·</span>
                <span>Encrypted Personal Finance OS</span>
              </div>
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={() => setIsWalkthroughOpen(true)}
                  className="text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] transition-colors font-medium cursor-pointer"
                >
                  Guided Tour
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('terms')}
                  className="text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] transition-colors cursor-pointer"
                >
                  Terms of Service
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('privacy')}
                  className="text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] transition-colors cursor-pointer"
                >
                  Privacy Policy
                </button>
              </div>
            </div>
          </footer>
        </div>
      </div>

      <MobileBottomNav onOpenDrawer={() => setIsSidebarOpen(true)} />
      <ProductWalkthrough
        isOpen={isWalkthroughOpen}
        onClose={() => setIsWalkthroughOpen(false)}
      />
      <AiAssistantDrawer />
      <VerifyModal transaction={verifyTxModalData} onClose={closeVerifyModal} />
      <ExplainModal data={explainModalData} onClose={closeExplainModal} />
      <AuthModal />
      <OnboardingModal />
      <ReceiptScannerModal
        isOpen={isReceiptModalOpen}
        onClose={() => setIsReceiptModalOpen(false)}
        onTransactionCreated={() => {}}
      />
      <VoiceExpenseModal
        isOpen={isVoiceModalOpen}
        onClose={() => setIsVoiceModalOpen(false)}
        onTransactionCreated={() => {}}
      />
      <CommandMenu />
      <ToastViewport />
    </div>
  );
};

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <ThemeProvider>
        <AuthProvider>
          <AppContent />
        </AuthProvider>
      </ThemeProvider>
    </MotionConfig>
  );
}
