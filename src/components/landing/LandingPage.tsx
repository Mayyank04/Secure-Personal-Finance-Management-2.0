import React, { useState } from 'react';
import {
  ShieldCheck,
  ArrowRight,
  Lock,
  Layers,
  Activity,
  FileLock2,
  Sun,
  Moon,
  Eye,
  EyeOff,
  ChevronDown,
  FlaskConical,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { Button, StatusBadge } from '../ui';

interface LandingPageProps {
  onEnterApp: () => void;
  onOpenTerms?: () => void;
  onOpenPrivacy?: () => void;
}

type PreviewCurrency = 'INR' | 'USD' | 'EUR' | 'GBP';
type FeatureTabId = 'ledger' | 'ai' | 'audit' | 'privacy';

const PREVIEW_RATES: Record<
  PreviewCurrency,
  {
    symbol: string;
    netWorth: string;
    inflow: string;
    outflow: string;
    savingsRate: string;
    utility: string;
    groceries: string;
  }
> = {
  INR: {
    symbol: '₹',
    netWorth: '₹2,48,560.00',
    inflow: '₹92,000.00',
    outflow: '₹38,420.00',
    savingsRate: '58.2%',
    utility: '₹4,250.00',
    groceries: '₹6,180.00',
  },
  USD: {
    symbol: '$',
    netWorth: '$14,820.50',
    inflow: '$5,400.00',
    outflow: '$2,285.00',
    savingsRate: '57.7%',
    utility: '$185.00',
    groceries: '$412.50',
  },
  EUR: {
    symbol: '€',
    netWorth: '€13,640.25',
    inflow: '€4,950.00',
    outflow: '€2,110.00',
    savingsRate: '57.4%',
    utility: '€165.00',
    groceries: '€380.00',
  },
  GBP: {
    symbol: '£',
    netWorth: '£11,790.00',
    inflow: '£4,250.00',
    outflow: '£1,840.00',
    savingsRate: '56.7%',
    utility: '£145.00',
    groceries: '£325.00',
  },
};

const FEATURE_TABS: Array<{
  id: FeatureTabId;
  label: string;
  shortLabel: string;
  icon: React.FC<{ className?: string }>;
  title: string;
  summary: string;
  details: Array<{ label: string; value: string }>;
  highlights: string[];
}> = [
  {
    id: 'ledger',
    label: 'Accounts & Atomic Ledger',
    shortLabel: 'Ledger',
    icon: Layers,
    title: 'Exact-precision accounts, budgets, bills, and CSV imports',
    summary:
      'Track checking, cash, credit cards, UPI wallets, and investment balances in PostgreSQL NUMERIC(18,2) minor-unit arithmetic with atomic balance locking and idempotent writes.',
    details: [
      { label: 'Storage Precision', value: 'NUMERIC(18,2) exact decimal' },
      { label: 'Write Integrity', value: 'SELECT FOR UPDATE + Idempotency Key' },
      { label: 'Supported Flows', value: 'Accounts, Transactions, Budgets, Goals, Bills, Loans' },
      { label: 'Statement Ingestion', value: 'CSV column mapper + duplicate guard' },
    ],
    highlights: [
      'Account balances reconcile directly against persisted transaction records.',
      'Supports INR, USD, EUR, and GBP with tabular monospace alignment.',
      'No simulated live bank connections are presented as real bank feeds.',
    ],
  },
  {
    id: 'ai',
    label: 'Explainable AI & Forecasting',
    shortLabel: 'AI Insights',
    icon: Activity,
    title: 'Statistical anomaly detection and PII-redacted assistant',
    summary:
      'Outlier detection runs locally using modified Z-score and median absolute deviation calculations so every alert explains its statistical threshold. Optional Gemini queries redact personal identifiers before leaving the server.',
    details: [
      { label: 'Outlier Method', value: 'Modified Z-Score & MAD (deterministic)' },
      { label: 'Forecast Horizons', value: '7-day, 30-day, and 90-day projections' },
      { label: 'PII Protection', value: 'Email, card, phone, PAN, UPI redaction' },
      { label: 'Consent Control', value: 'Per-feature consent toggles (403 gated)' },
    ],
    highlights: [
      'Separates observed historical figures from forward-looking estimates.',
      'Works offline or without external LLM keys using deterministic local analysis.',
      'Consent withdrawal immediately blocks external AI and OCR processing.',
    ],
  },
  {
    id: 'audit',
    label: 'SHA-256 Merkle Audit Trail',
    shortLabel: 'Audit Chain',
    icon: KeyRound,
    title: 'Local tamper-evident hash chain for every financial mutation',
    summary:
      'Each ledger event computes a SHA-256 digest anchored into sequential Merkle blocks scoped to your tenant account. Verify individual transactions or audit the entire block chain on demand.',
    details: [
      { label: 'Digest Algorithm', value: 'SHA-256 canonical payload hashing' },
      { label: 'Verification Proof', value: 'Per-block Merkle root recalculation' },
      { label: 'On-Chain PII', value: 'Zero cleartext merchants or emails stored in hashes' },
      { label: 'Architecture Scope', value: 'Local cryptographic ledger (not a public blockchain)' },
    ],
    highlights: [
      'Detects retroactive balance or transaction tampering immediately.',
      'Isolated per tenant with ownership verification on every audit query.',
      'Transparently documented as a local hash chain, not a decentralized network.',
    ],
  },
  {
    id: 'privacy',
    label: 'Encryption, Retention & Export',
    shortLabel: 'Privacy',
    icon: FileLock2,
    title: 'Field-level AES-256-GCM encryption and full data control',
    summary:
      'Sensitive KYC records, MFA secrets, and uploaded receipt binaries are encrypted at rest with domain-separated HKDF keys. Export your complete records via expiring download tickets or delete your account completely.',
    details: [
      { label: 'At-Rest Cipher', value: 'AES-256-GCM (HKDF-SHA256 key derivation)' },
      { label: 'Upload Validation', value: 'Magic-byte inspection (blocks SVG/HTML)' },
      { label: 'Data Retention', value: 'Configurable 30–3,650 day purge policy' },
      { label: 'Account Deletion', value: 'Cascading purge of records & private files' },
    ],
    highlights: [
      'Expiring HMAC-signed 60-second tickets protect private file downloads.',
      'Zero raw passwords, MFA secrets, or recovery hashes appear in exports.',
      'Session cookies are HttpOnly + SameSite=Lax with double-submit CSRF.',
    ],
  },
];

const SECURITY_SPECS: Array<{ control: string; implementation: string; scope: string }> = [
  {
    control: 'Password Hashing',
    implementation: 'Argon2id (RFC 9106, m=19456, t=2, p=1) with PBKDF2 auto-upgrade',
    scope: 'Auth Controller',
  },
  {
    control: 'Session Transport',
    implementation: 'HttpOnly, SameSite=Lax cookies + double-submit X-CSRF-Token',
    scope: 'Zero localStorage tokens',
  },
  {
    control: 'Multi-Factor Auth',
    implementation: 'RFC 6238 TOTP (otpauth), atomic replay guard, 80-bit recovery codes',
    scope: 'AES-256-GCM secrets',
  },
  {
    control: 'Tenant Isolation',
    implementation: 'PostgreSQL Row-Level Security (RLS) + server-side userId predicates',
    scope: 'All financial tables',
  },
  {
    control: 'Monetary Arithmetic',
    implementation: 'PostgreSQL NUMERIC(18,2) + exact minor-unit conversion library',
    scope: 'Zero float drift',
  },
  {
    control: 'AI Data Boundary',
    implementation: 'Automated PII redaction pipeline + explicit consent enforcement',
    scope: 'Gemini & OCR calls',
  },
];

const FAQ_ITEMS: Array<{ id: string; question: string; answer: string }> = [
  {
    id: 'demo-isolation',
    question: 'How is the Isolated Demo different from creating my own account?',
    answer:
      'The Isolated Demo launches a dedicated sandbox user pre-populated with synthetic transactions, budgets, and goals so you can test the interface without entering personal data. Personal accounts start completely empty with zero fabricated data and are isolated from the demo dataset via tenant ownership checks and PostgreSQL Row-Level Security.',
  },
  {
    id: 'bank-connections',
    question: 'Does CipherLedger connect directly to my live bank account?',
    answer:
      'No. CipherLedger does not claim live bank aggregation. You record accounts and transactions manually, upload bank CSV statements through the column-mapped importer, or use the clearly labeled synthetic sandbox importer for testing.',
  },
  {
    id: 'blockchain-scope',
    question: 'Is the audit ledger a public cryptocurrency or decentralized blockchain?',
    answer:
      'No. CipherLedger uses a local, append-only SHA-256 hash chain and Merkle root verification engine stored in your application database. It detects unauthorized database modifications without publishing personal data to any public network.',
  },
  {
    id: 'ai-privacy',
    question: 'What information is sent if I use the AI assistant?',
    answer:
      'AI personalization is governed by your explicit privacy settings. When enabled, emails, phone numbers, card numbers, UPI handles, PAN/Aadhaar patterns, and raw merchant identifiers are redacted before any optional external Gemini request is dispatched. Deterministic anomaly detection and cash-flow math run locally on the server.',
  },
  {
    id: 'account-recovery',
    question: 'How do email verification, MFA, and password resets work?',
    answer:
      'Verification and password reset links use single-use cryptographically hashed tokens stored with expiration timestamps. Completing a password reset revokes all active sessions across every device. Optional TOTP MFA works with standard authenticator apps and issues eight single-use recovery codes.',
  },
];

export const LandingPage: React.FC<LandingPageProps> = ({
  onEnterApp,
  onOpenTerms,
  onOpenPrivacy,
}) => {
  const { openAuthModal, enterDemoMode, isAuthenticated } = useAuth();
  const { resolvedTheme, toggleTheme } = useTheme();

  const [previewCurrency, setPreviewCurrency] = useState<PreviewCurrency>('INR');
  const [previewMasked, setPreviewMasked] = useState<boolean>(false);
  const [activeFeature, setActiveFeature] = useState<FeatureTabId>('ledger');
  const [openFaqId, setOpenFaqId] = useState<string | null>('demo-isolation');
  const [isEnteringDemo, setIsEnteringDemo] = useState<boolean>(false);
  const [demoError, setDemoError] = useState<string | null>(null);

  const previewData = PREVIEW_RATES[previewCurrency];
  const currentFeature =
    FEATURE_TABS.find((t) => t.id === activeFeature) || FEATURE_TABS[0];

  const handleLaunchDemo = async () => {
    if (isEnteringDemo) return;
    setDemoError(null);
    setIsEnteringDemo(true);
    try {
      await enterDemoMode();
    } catch (err: unknown) {
      const msg =
        (err as { message?: string })?.message ||
        'The isolated demo sandbox is currently unavailable. Please create a free personal account instead.';
      setDemoError(msg);
    } finally {
      setIsEnteringDemo(false);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--cl-bg)] text-[var(--cl-text)] flex flex-col">
      {/* Sticky selective glass navigation */}
      <header className="border-b border-[var(--cl-border)] cl-glass sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary)] text-[var(--cl-primary-fg)] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4 stroke-[2.4]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-sm tracking-tight text-[var(--cl-text)] truncate">
                  CipherLedger
                </span>
                <span className="hidden sm:inline-block px-1.5 py-0.5 rounded-[var(--cl-radius-sm)] text-[10px] font-mono font-semibold text-[var(--cl-primary)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)]">
                  3.0
                </span>
              </div>
              <p className="text-[11px] text-[var(--cl-text-muted)] hidden sm:block">
                Personal Finance Operating System
              </p>
            </div>
          </div>

          <nav
            aria-label="Landing sections"
            className="hidden md:flex items-center gap-6 text-xs font-medium text-[var(--cl-text-secondary)]"
          >
            <a
              href="#capabilities"
              className="hover:text-[var(--cl-text)] transition-colors"
            >
              Capabilities
            </a>
            <a
              href="#security"
              className="hover:text-[var(--cl-text)] transition-colors"
            >
              Security Model
            </a>
            <a href="#faq" className="hover:text-[var(--cl-text)] transition-colors">
              FAQ
            </a>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={
                resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
              }
              data-testid="landing-theme-toggle"
              className="p-2 rounded-[var(--cl-radius-md)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] transition-colors cursor-pointer"
            >
              {resolvedTheme === 'dark' ? (
                <Sun className="w-4 h-4" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => (isAuthenticated ? onEnterApp() : openAuthModal('login'))}
            >
              Sign In
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => (isAuthenticated ? onEnterApp() : openAuthModal('signup'))}
              rightIcon={<ArrowRight className="w-3.5 h-3.5" />}
            >
              <span className="hidden sm:inline">Create Account</span>
              <span className="sm:hidden">Start</span>
            </Button>
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="flex-1 focus:outline-none">
        {/* Asymmetric Split Hero */}
        <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-12 pb-16 lg:pt-20 lg:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
            {/* Editorial Copy + Real CTAs */}
            <div className="lg:col-span-7 space-y-6">
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-border)] text-[11px] font-mono text-[var(--cl-text-secondary)]">
                <Lock className="w-3 h-3 text-[var(--cl-primary)]" />
                <span>PostgreSQL NUMERIC(18,2) · Argon2id · SHA-256 Audit Ledger</span>
              </div>

              <h1 className="text-3xl sm:text-4xl lg:text-[44px] font-bold tracking-tight leading-[1.12] text-[var(--cl-text)]">
                Understand your money. Verify every record.
              </h1>

              <p className="text-sm sm:text-base text-[var(--cl-text-secondary)] leading-relaxed max-w-2xl">
                CipherLedger brings accounts, transactions, budgets, recurring obligations, and
                explainable spending analysis into one private workspace backed by row-level
                tenant isolation and tamper-evident SHA-256 hashing.
              </p>

              {/* Primary CTA row */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button
                  variant="primary"
                  size="lg"
                  onClick={() => (isAuthenticated ? onEnterApp() : openAuthModal('signup'))}
                  rightIcon={<ArrowRight className="w-4 h-4" />}
                  data-testid="landing-create-account-btn"
                >
                  Create Free Account
                </Button>
                <Button
                  variant="secondary"
                  size="lg"
                  onClick={() => (isAuthenticated ? onEnterApp() : openAuthModal('login'))}
                  data-testid="landing-signin-btn"
                >
                  Sign In
                </Button>
                <Button
                  variant="ghost"
                  size="lg"
                  isLoading={isEnteringDemo}
                  onClick={handleLaunchDemo}
                  leftIcon={<FlaskConical className="w-4 h-4 text-[var(--cl-warning)]" />}
                  data-testid="landing-demo-btn"
                >
                  Explore Isolated Demo
                </Button>
              </div>

              <p className="text-xs text-[var(--cl-text-muted)]">
                Personal accounts start clean with zero synthetic data. Demo mode runs in a
                clearly labeled, isolated sandbox account.
              </p>

              {demoError && (
                <div
                  role="alert"
                  className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-xs text-[var(--cl-expense)] flex items-start gap-2.5 max-w-xl"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{demoError}</span>
                </div>
              )}

              {/* Factual engineering baseline bar (zero fabricated metrics) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-4 border-t border-[var(--cl-border)]">
                <div className="space-y-0.5">
                  <p className="text-[11px] font-mono uppercase tracking-wider text-[var(--cl-text-muted)]">
                    Authentication
                  </p>
                  <p className="text-xs font-semibold text-[var(--cl-text)]">
                    Argon2id + HttpOnly + TOTP
                  </p>
                </div>
                <div className="space-y-0.5">
                  <p className="text-[11px] font-mono uppercase tracking-wider text-[var(--cl-text-muted)]">
                    Data Isolation
                  </p>
                  <p className="text-xs font-semibold text-[var(--cl-text)]">
                    PostgreSQL RLS + AES-256-GCM
                  </p>
                </div>
                <div className="space-y-0.5">
                  <p className="text-[11px] font-mono uppercase tracking-wider text-[var(--cl-text-muted)]">
                    AI Boundary
                  </p>
                  <p className="text-xs font-semibold text-[var(--cl-text)]">
                    Automated PII Redaction
                  </p>
                </div>
              </div>
            </div>

            {/* Interactive Illustrative Preview Surface */}
            <div className="lg:col-span-5">
              <div
                aria-label="Illustrative CipherLedger ledger preview"
                className="rounded-[var(--cl-radius-xl)] bg-[var(--cl-surface)] border border-[var(--cl-border-strong)] overflow-hidden shadow-[var(--cl-shadow-md)]"
              >
                <div className="px-4 py-3 bg-[var(--cl-surface-2)] border-b border-[var(--cl-border)] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <StatusBadge tone="neutral" className="whitespace-nowrap">
                      Illustrative Preview
                    </StatusBadge>
                    <span className="hidden sm:inline text-[11px] font-mono text-[var(--cl-text-muted)] truncate">
                      Synthetic Data
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <div
                      role="group"
                      aria-label="Preview currency"
                      className="inline-flex rounded-[var(--cl-radius-sm)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] p-0.5"
                    >
                      {(['INR', 'USD', 'EUR', 'GBP'] as PreviewCurrency[]).map((code) => (
                        <button
                          key={code}
                          type="button"
                          onClick={() => setPreviewCurrency(code)}
                          aria-pressed={previewCurrency === code}
                          className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded-[4px] transition-colors cursor-pointer ${
                            previewCurrency === code
                              ? 'bg-[var(--cl-primary)] text-[var(--cl-primary-fg)]'
                              : 'text-[var(--cl-text-muted)] hover:text-[var(--cl-text)]'
                          }`}
                        >
                          {code}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => setPreviewMasked((m) => !m)}
                      aria-label={previewMasked ? 'Reveal sample amounts' : 'Mask sample amounts'}
                      aria-pressed={previewMasked}
                      title="Try Privacy Mask"
                      className="p-1.5 rounded-[var(--cl-radius-sm)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-bg-elevated)] transition-colors cursor-pointer"
                    >
                      {previewMasked ? (
                        <EyeOff className="w-3.5 h-3.5 text-[var(--cl-warning)]" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="p-5 space-y-5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-[11px] font-mono uppercase tracking-wider text-[var(--cl-text-muted)]">
                        Reconciled Net Worth
                      </p>
                      <p
                        className="text-2xl sm:text-3xl font-bold font-mono tabular-nums text-[var(--cl-text)] mt-1"
                        data-testid="landing-preview-balance"
                      >
                        {previewMasked ? '••••••' : previewData.netWorth}
                      </p>
                    </div>
                    <StatusBadge tone="positive">
                      Savings {previewData.savingsRate}
                    </StatusBadge>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                      <p className="text-[11px] text-[var(--cl-text-muted)]">Monthly Inflow</p>
                      <p className="text-sm font-semibold font-mono tabular-nums text-[var(--cl-primary)] mt-0.5">
                        {previewMasked ? '••••••' : previewData.inflow}
                      </p>
                    </div>
                    <div className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                      <p className="text-[11px] text-[var(--cl-text-muted)]">Monthly Outflow</p>
                      <p className="text-sm font-semibold font-mono tabular-nums text-[var(--cl-expense)] mt-0.5">
                        {previewMasked ? '••••••' : previewData.outflow}
                      </p>
                    </div>
                  </div>

                  {/* Sample ledger rows */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-mono text-[var(--cl-text-muted)] uppercase tracking-wider">
                      <span>Recent Ledger Entries (Sample)</span>
                      <span>Integrity</span>
                    </div>
                    <div className="divide-y divide-[var(--cl-border)] rounded-[var(--cl-radius-md)] border border-[var(--cl-border)] bg-[var(--cl-bg-elevated)]">
                      {[
                        {
                          label: 'Monthly Salary Credit',
                          cat: 'Salary',
                          amount: previewData.inflow,
                          positive: true,
                          hash: 'a4f9…21c8',
                        },
                        {
                          label: 'City Utility & Fiber',
                          cat: 'Utilities',
                          amount: previewData.utility,
                          positive: false,
                          hash: '8e12…7d04',
                        },
                        {
                          label: 'Fresh Market Groceries',
                          cat: 'Groceries',
                          amount: previewData.groceries,
                          positive: false,
                          hash: 'c703…9b51',
                        },
                      ].map((row) => (
                        <div
                          key={row.label}
                          className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-[var(--cl-text)] truncate">
                              {row.label}
                            </p>
                            <p className="text-[11px] text-[var(--cl-text-muted)]">
                              {row.cat} · <span className="font-mono">SHA {row.hash}</span>
                            </p>
                          </div>
                          <span
                            className={`font-mono tabular-nums font-semibold shrink-0 ${
                              row.positive
                                ? 'text-[var(--cl-primary)]'
                                : 'text-[var(--cl-text)]'
                            }`}
                          >
                            {previewMasked
                              ? '••••'
                              : `${row.positive ? '+' : '-'}${row.amount}`}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Interactive Feature Previews (Split Tab Architecture) */}
        <section
          id="capabilities"
          className="border-t border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] py-16 lg:py-20"
        >
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
            <div className="max-w-2xl space-y-2">
              <p className="text-xs font-mono uppercase tracking-wider text-[var(--cl-primary)]">
                Platform Capabilities
              </p>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--cl-text)]">
                Built around verifiable accounting, not guesswork
              </h2>
              <p className="text-sm text-[var(--cl-text-secondary)]">
                Inspect each module implemented in the current release.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Tab selector */}
              <div
                role="tablist"
                aria-label="CipherLedger capabilities"
                className="lg:col-span-4 flex lg:flex-col gap-2 overflow-x-auto pb-1 lg:pb-0"
              >
                {FEATURE_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const active = tab.id === activeFeature;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      id={`tab-${tab.id}`}
                      aria-selected={active}
                      aria-controls={`panel-${tab.id}`}
                      onClick={() => setActiveFeature(tab.id)}
                      className={`flex items-center gap-3 px-4 py-3 rounded-[var(--cl-radius-md)] border text-left transition-colors shrink-0 lg:shrink cursor-pointer ${
                        active
                          ? 'bg-[var(--cl-surface)] border-[var(--cl-primary-border)] text-[var(--cl-text)]'
                          : 'bg-transparent border-[var(--cl-border)] text-[var(--cl-text-secondary)] hover:bg-[var(--cl-surface)] hover:text-[var(--cl-text)]'
                      }`}
                    >
                      <span
                        className={`w-8 h-8 rounded-[var(--cl-radius-sm)] flex items-center justify-center shrink-0 ${
                          active
                            ? 'bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)]'
                            : 'bg-[var(--cl-surface-2)] text-[var(--cl-text-muted)]'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <span className="text-xs font-semibold block truncate">
                          {tab.label}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Active Feature Panel */}
              <div
                role="tabpanel"
                id={`panel-${currentFeature.id}`}
                aria-labelledby={`tab-${currentFeature.id}`}
                className="lg:col-span-8 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-border)] p-6 sm:p-8 space-y-6"
              >
                <div className="space-y-2">
                  <h3 className="text-lg sm:text-xl font-semibold text-[var(--cl-text)]">
                    {currentFeature.title}
                  </h3>
                  <p className="text-sm text-[var(--cl-text-secondary)] leading-relaxed">
                    {currentFeature.summary}
                  </p>
                </div>

                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {currentFeature.details.map((item) => (
                    <div
                      key={item.label}
                      className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]"
                    >
                      <dt className="text-[11px] font-mono uppercase tracking-wider text-[var(--cl-text-muted)]">
                        {item.label}
                      </dt>
                      <dd className="text-xs font-semibold text-[var(--cl-text)] mt-1">
                        {item.value}
                      </dd>
                    </div>
                  ))}
                </dl>

                <ul className="space-y-2 pt-2 border-t border-[var(--cl-border)]">
                  {currentFeature.highlights.map((line) => (
                    <li
                      key={line}
                      className="flex items-start gap-2.5 text-xs text-[var(--cl-text-secondary)]"
                    >
                      <CheckCircle2 className="w-4 h-4 text-[var(--cl-primary)] shrink-0 mt-0.5" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* Security & Cryptographic Architecture Ledger */}
        <section id="security" className="border-t border-[var(--cl-border)] py-16 lg:py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-5 space-y-4">
              <p className="text-xs font-mono uppercase tracking-wider text-[var(--cl-primary)]">
                Security Architecture
              </p>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--cl-text)]">
                Documented controls without unverified compliance claims
              </h2>
              <p className="text-sm text-[var(--cl-text-secondary)] leading-relaxed">
                Every security boundary listed here corresponds directly to implemented,
                regression-tested middleware, cryptographic utilities, and PostgreSQL schema
                policies. CipherLedger makes no uncertified SOC-2 or banking-license claims.
              </p>
              <div className="pt-2">
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => (isAuthenticated ? onEnterApp() : openAuthModal('signup'))}
                >
                  Create an Isolated Account
                </Button>
              </div>
            </div>

            <div className="lg:col-span-7 rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-border)] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--cl-border)] bg-[var(--cl-surface-2)] text-[11px] font-mono uppercase tracking-wider text-[var(--cl-text-muted)]">
                      <th className="py-3 px-4 font-semibold">Control</th>
                      <th className="py-3 px-4 font-semibold">Implementation</th>
                      <th className="py-3 px-4 font-semibold hidden sm:table-cell">Boundary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--cl-border)] text-xs">
                    {SECURITY_SPECS.map((spec) => (
                      <tr key={spec.control}>
                        <td className="py-3.5 px-4 font-semibold text-[var(--cl-text)] whitespace-nowrap">
                          {spec.control}
                        </td>
                        <td className="py-3.5 px-4 text-[var(--cl-text-secondary)]">
                          {spec.implementation}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[11px] text-[var(--cl-primary)] hidden sm:table-cell whitespace-nowrap">
                          {spec.scope}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>

        {/* Accessible FAQ Accordion */}
        <section
          id="faq"
          className="border-t border-[var(--cl-border)] bg-[var(--cl-bg-elevated)] py-16 lg:py-20"
        >
          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
            <div className="space-y-2">
              <p className="text-xs font-mono uppercase tracking-wider text-[var(--cl-primary)]">
                Frequently Asked Questions
              </p>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--cl-text)]">
                Plain answers about how CipherLedger operates
              </h2>
            </div>

            <div className="divide-y divide-[var(--cl-border)] rounded-[var(--cl-radius-lg)] bg-[var(--cl-surface)] border border-[var(--cl-border)] overflow-hidden">
              {FAQ_ITEMS.map((item) => {
                const isOpen = openFaqId === item.id;
                return (
                  <div key={item.id}>
                    <button
                      type="button"
                      id={`faq-btn-${item.id}`}
                      aria-expanded={isOpen}
                      aria-controls={`faq-panel-${item.id}`}
                      onClick={() => setOpenFaqId(isOpen ? null : item.id)}
                      className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left hover:bg-[var(--cl-surface-2)] transition-colors cursor-pointer"
                    >
                      <span className="text-sm font-semibold text-[var(--cl-text)]">
                        {item.question}
                      </span>
                      <ChevronDown
                        className={`w-4 h-4 text-[var(--cl-text-muted)] shrink-0 transition-transform duration-150 ${
                          isOpen ? 'rotate-180 text-[var(--cl-primary)]' : ''
                        }`}
                      />
                    </button>
                    {isOpen && (
                      <div
                        id={`faq-panel-${item.id}`}
                        role="region"
                        aria-labelledby={`faq-btn-${item.id}`}
                        className="px-5 pb-4 text-xs sm:text-sm text-[var(--cl-text-secondary)] leading-relaxed"
                      >
                        {item.answer}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Quiet Closing Call to Action */}
        <section className="border-t border-[var(--cl-border)] py-14">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="space-y-1.5">
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--cl-text)]">
                Ready to inspect or start your personal ledger?
              </h2>
              <p className="text-sm text-[var(--cl-text-secondary)]">
                Set up your currency, privacy preferences, and first account in under two minutes.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="primary"
                size="lg"
                onClick={() => (isAuthenticated ? onEnterApp() : openAuthModal('signup'))}
                rightIcon={<ArrowRight className="w-4 h-4" />}
              >
                Create Free Account
              </Button>
              <Button
                variant="secondary"
                size="lg"
                isLoading={isEnteringDemo}
                onClick={handleLaunchDemo}
              >
                Explore Isolated Demo
              </Button>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[var(--cl-border)] py-6 bg-[var(--cl-surface)]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[var(--cl-text-muted)]">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-[var(--cl-text)]">CipherLedger AI</span>
            <span aria-hidden="true">·</span>
            <span>Secure Personal Finance Management System</span>
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={onOpenTerms}
              className="text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] transition-colors cursor-pointer"
            >
              Terms of Service
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={onOpenPrivacy}
              className="text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] transition-colors cursor-pointer"
            >
              Privacy Policy
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => (isAuthenticated ? onEnterApp() : openAuthModal('login'))}
              className="text-[var(--cl-primary)] font-semibold hover:underline cursor-pointer"
            >
              Sign In
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
