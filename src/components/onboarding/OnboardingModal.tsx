import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  ArrowRight,
  ArrowLeft,
  Check,
  Landmark,
  Wallet,
  Sliders,
  Lock,
  AlertTriangle,
  CheckCircle2,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { api } from '../../lib/api';
import type { AccountType } from '../../types';
import { Button, StatusBadge } from '../ui';

type CurrencyCode = 'INR' | 'USD' | 'EUR' | 'GBP';

interface OnboardingDraft {
  step: number;
  selectedCurrency: CurrencyCode;
  incomeRange: string;
  selectedCategories: string[];
  normalWarning: number;
  highWarning: number;
  aiConsent: boolean;
  blockchainConsent: boolean;
  analyticsConsent: boolean;
  addAccount: boolean;
  accountName: string;
  accountInstitution: string;
  accountType: AccountType;
  openingBalance: string;
  accountCreatedId: string | null;
  accountCreatedName: string | null;
  addBudget: boolean;
  monthlyBudgetAmount: string;
}

const CURRENCY_META: Record<
  CurrencyCode,
  { symbol: string; name: string; incomeRanges: string[]; defaultBudget: string }
> = {
  INR: {
    symbol: '₹',
    name: 'Indian Rupee',
    incomeRanges: [
      'Under ₹50,000 / mo',
      '₹50,000 – ₹1,00,000 / mo',
      '₹1,00,000 – ₹2,00,000 / mo',
      '₹2,00,000+ / mo',
    ],
    defaultBudget: '45000',
  },
  USD: {
    symbol: '$',
    name: 'US Dollar',
    incomeRanges: [
      'Under $3,000 / mo',
      '$3,000 – $6,000 / mo',
      '$6,000 – $10,000 / mo',
      '$10,000+ / mo',
    ],
    defaultBudget: '2800',
  },
  EUR: {
    symbol: '€',
    name: 'Euro',
    incomeRanges: [
      'Under €2,500 / mo',
      '€2,500 – €5,000 / mo',
      '€5,000 – €8,500 / mo',
      '€8,500+ / mo',
    ],
    defaultBudget: '2400',
  },
  GBP: {
    symbol: '£',
    name: 'British Pound',
    incomeRanges: [
      'Under £2,500 / mo',
      '£2,500 – £4,500 / mo',
      '£4,500 – £7,500 / mo',
      '£7,500+ / mo',
    ],
    defaultBudget: '2100',
  },
};

const ALL_CATEGORIES = [
  'Food',
  'Groceries',
  'Rent',
  'Utilities',
  'Transport',
  'Subscriptions',
  'Bills',
  'Shopping',
  'Healthcare',
  'Education',
  'Travel',
  'Entertainment',
  'Investment',
];

const DEFAULT_DRAFT: OnboardingDraft = {
  step: 1,
  selectedCurrency: 'INR',
  incomeRange: CURRENCY_META.INR.incomeRanges[1],
  selectedCategories: ['Food', 'Groceries', 'Rent', 'Transport', 'Utilities'],
  normalWarning: 75,
  highWarning: 90,
  aiConsent: true,
  blockchainConsent: true,
  analyticsConsent: true,
  addAccount: true,
  accountName: '',
  accountInstitution: '',
  accountType: 'BANK',
  openingBalance: '0',
  accountCreatedId: null,
  accountCreatedName: null,
  addBudget: false,
  monthlyBudgetAmount: '',
};

const STEP_LABELS = [
  'Currency & Categories',
  'Privacy & Alerts',
  'First Account',
  'First Budget & Finish',
];

export const OnboardingModal: React.FC = () => {
  const {
    user,
    profile,
    isOnboardingOpen,
    setIsOnboardingOpen,
    setCurrency,
    refreshProfile,
  } = useAuth();
  const { pushToast } = useTheme();

  const draftKey = user?.id ? `cl_onboarding_draft_${user.id}` : 'cl_onboarding_draft_anon';

  const [draft, setDraft] = useState<OnboardingDraft>(() => {
    const initialCurrency = (profile?.preferredCurrency as CurrencyCode) || 'INR';
    return {
      ...DEFAULT_DRAFT,
      selectedCurrency: initialCurrency,
      incomeRange: CURRENCY_META[initialCurrency].incomeRanges[1],
    };
  });
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [stepError, setStepError] = useState<string | null>(null);

  // Restore persisted onboarding progress for this user so page reloads resume cleanly
  useEffect(() => {
    if (!isOnboardingOpen || !user?.id) return;
    try {
      const raw = window.sessionStorage.getItem(draftKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<OnboardingDraft>;
        setDraft((prev) => ({
          ...prev,
          ...parsed,
          step:
            typeof parsed.step === 'number' && parsed.step >= 1 && parsed.step <= 4
              ? parsed.step
              : prev.step,
        }));
        return;
      }
    } catch {
      // ignore parse errors
    }
    const preferred = (profile?.preferredCurrency as CurrencyCode) || 'INR';
    setDraft({
      ...DEFAULT_DRAFT,
      selectedCurrency: preferred,
      incomeRange: CURRENCY_META[preferred].incomeRanges[1],
    });
  }, [isOnboardingOpen, user?.id, draftKey, profile?.preferredCurrency]);

  if (!isOnboardingOpen) return null;

  const meta = CURRENCY_META[draft.selectedCurrency];

  const updateDraft = (patch: Partial<OnboardingDraft>) => {
    setStepError(null);
    setDraft((prev) => {
      const next = { ...prev, ...patch };
      if (user?.id) {
        try {
          window.sessionStorage.setItem(draftKey, JSON.stringify(next));
        } catch {
          // ignore storage errors
        }
      }
      return next;
    });
  };

  const handleCurrencyChange = (nextCurrency: CurrencyCode) => {
    updateDraft({
      selectedCurrency: nextCurrency,
      incomeRange: CURRENCY_META[nextCurrency].incomeRanges[1],
    });
  };

  const toggleCategory = (cat: string) => {
    const exists = draft.selectedCategories.includes(cat);
    if (exists) {
      if (draft.selectedCategories.length <= 1) {
        setStepError('Select at least one expense category.');
        return;
      }
      updateDraft({
        selectedCategories: draft.selectedCategories.filter((c) => c !== cat),
      });
    } else {
      updateDraft({
        selectedCategories: [...draft.selectedCategories, cat],
      });
    }
  };

  const handleStepNext = async () => {
    setStepError(null);

    if (draft.step === 2) {
      if (draft.normalWarning >= draft.highWarning) {
        setStepError('Early warning threshold must be lower than high alert threshold.');
        return;
      }
      updateDraft({ step: 3 });
      return;
    }

    if (draft.step === 3) {
      if (draft.addAccount && !draft.accountCreatedId) {
        if (!draft.accountName.trim()) {
          setStepError('Enter an account name or choose "Skip for now".');
          return;
        }
        if (!draft.accountInstitution.trim()) {
          setStepError('Enter your bank or wallet institution name.');
          return;
        }
        const parsedBalance = Number(draft.openingBalance);
        if (!Number.isFinite(parsedBalance) || parsedBalance < 0) {
          setStepError('Opening balance must be zero or a positive number.');
          return;
        }

        setIsSaving(true);
        try {
          const res = await api.createAccount({
            name: draft.accountName.trim(),
            institution: draft.accountInstitution.trim(),
            accountType: draft.accountType,
            currency: draft.selectedCurrency,
            openingBalance: parsedBalance,
          });
          updateDraft({
            accountCreatedId: res.account?.id || 'created',
            accountCreatedName: res.account?.name || draft.accountName.trim(),
            step: 4,
          });
        } catch (err: unknown) {
          setStepError(
            (err as { message?: string })?.message ||
              'Failed to save your first account. Please try again.'
          );
        } finally {
          setIsSaving(false);
        }
        return;
      }
      updateDraft({ step: 4 });
      return;
    }

    updateDraft({ step: Math.min(4, draft.step + 1) });
  };

  const handleFinish = async () => {
    setStepError(null);

    let budgetNum: number | null = null;
    if (draft.addBudget) {
      const parsed = Number(draft.monthlyBudgetAmount);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setStepError('Enter a monthly budget limit greater than 0, or skip this step.');
        return;
      }
      budgetNum = parsed;
    }

    setIsSaving(true);
    try {
      if (budgetNum !== null) {
        const currentMonth = new Date().toISOString().slice(0, 7);
        await api.createBudget({
          month: currentMonth,
          totalBudget: budgetNum,
          rolloverEnabled: false,
          alertThresholds: {
            normal: draft.normalWarning,
            high: draft.highWarning,
            exceeded: 100,
          },
        });
      }

      await api.saveOnboarding({
        preferredCurrency: draft.selectedCurrency,
        monthlyIncomeRange: draft.incomeRange,
        majorCategories: draft.selectedCategories,
        budgetThresholds: {
          normalWarning: draft.normalWarning,
          highWarning: draft.highWarning,
          critical: 100,
        },
        privacySettings: {
          aiPersonalizationConsent: draft.aiConsent,
          dataSharingConsent: false,
          analyticsPermission: draft.analyticsConsent,
          blockchainAuditConsent: draft.blockchainConsent,
        },
      });

      setCurrency(draft.selectedCurrency);
      await refreshProfile();
      try {
        window.sessionStorage.removeItem(draftKey);
      } catch {
        // ignore
      }
      setIsOnboardingOpen(false);
      pushToast({
        title: 'Workspace configured',
        description: draft.accountCreatedName
          ? `Ready with ${draft.accountCreatedName} (${draft.selectedCurrency}).`
          : `Preferences saved for ${draft.selectedCurrency}.`,
        variant: 'success',
      });
    } catch (err: unknown) {
      setStepError(
        (err as { message?: string })?.message ||
          'Could not save onboarding settings. Please retry.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleSkipSetup = () => {
    try {
      if (user?.id) {
        window.sessionStorage.setItem(`cl_onboarding_skipped_${user.id}`, '1');
      }
    } catch {
      // ignore
    }
    setIsOnboardingOpen(false);
  };

  const inputClassName =
    'w-full bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-md)] px-3.5 py-2.5 text-sm text-[var(--cl-text)] placeholder:text-[var(--cl-text-muted)] focus:outline-none focus:border-[var(--cl-primary)] focus:ring-2 focus:ring-[var(--cl-primary-subtle)] disabled:opacity-50 transition-colors';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      data-testid="onboarding-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm overflow-y-auto"
    >
      <div className="relative w-full max-w-2xl bg-[var(--cl-surface)] border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-xl)] shadow-[var(--cl-shadow-lg)] overflow-hidden flex flex-col max-h-[92vh]">
        {/* Progress bar */}
        <div
          className="w-full bg-[var(--cl-bg-elevated)] h-1.5 flex gap-1 px-1 pt-0.5"
          aria-hidden="true"
        >
          {[1, 2, 3, 4].map((s) => (
            <div
              key={s}
              className={`flex-1 rounded-full transition-colors duration-200 ${
                s <= draft.step ? 'bg-[var(--cl-primary)]' : 'bg-[var(--cl-border-strong)]'
              }`}
            />
          ))}
        </div>

        {/* Header */}
        <div className="px-6 py-4 border-b border-[var(--cl-border)] bg-[var(--cl-surface-2)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-[var(--cl-primary)] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="onboarding-title"
                className="text-sm font-semibold text-[var(--cl-text)] truncate"
              >
                Workspace Setup
              </h2>
              <p
                className="text-xs text-[var(--cl-text-muted)]"
                data-testid="onboarding-step-indicator"
              >
                Step {draft.step} of 4 · {STEP_LABELS[draft.step - 1]}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSkipSetup}
            disabled={isSaving}
            aria-label="Skip guided setup for this session"
            className="text-xs text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] inline-flex items-center gap-1 px-2 py-1 rounded-[var(--cl-radius-sm)] hover:bg-[var(--cl-bg-elevated)] transition-colors cursor-pointer shrink-0"
          >
            <span>Skip</span>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {stepError && (
            <div
              role="alert"
              className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-[var(--cl-expense)] text-xs flex items-start gap-2.5"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{stepError}</span>
            </div>
          )}

          {/* STEP 1: Currency, Income & Categories */}
          {draft.step === 1 && (
            <div className="space-y-6">
              <div className="space-y-2.5">
                <h3 className="text-sm font-semibold text-[var(--cl-text)]">
                  Primary Operating Currency
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {(['INR', 'USD', 'EUR', 'GBP'] as CurrencyCode[]).map((code) => {
                    const active = draft.selectedCurrency === code;
                    return (
                      <button
                        key={code}
                        type="button"
                        onClick={() => handleCurrencyChange(code)}
                        aria-pressed={active}
                        data-testid={`onboarding-currency-${code}`}
                        className={`p-3 rounded-[var(--cl-radius-md)] border text-left transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary-border)] text-[var(--cl-text)]'
                            : 'bg-[var(--cl-bg-elevated)] border-[var(--cl-border)] text-[var(--cl-text-secondary)] hover:border-[var(--cl-border-strong)]'
                        }`}
                      >
                        <span className="text-lg font-mono font-bold block text-[var(--cl-primary)]">
                          {CURRENCY_META[code].symbol}
                        </span>
                        <span className="text-xs font-semibold block mt-0.5">{code}</span>
                        <span className="text-[11px] text-[var(--cl-text-muted)] block truncate">
                          {CURRENCY_META[code].name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2.5">
                <h3 className="text-sm font-semibold text-[var(--cl-text)]">
                  Estimated Monthly Inflow
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {meta.incomeRanges.map((range) => {
                    const active = draft.incomeRange === range;
                    return (
                      <button
                        key={range}
                        type="button"
                        onClick={() => updateDraft({ incomeRange: range })}
                        aria-pressed={active}
                        className={`px-3.5 py-2.5 rounded-[var(--cl-radius-md)] border text-left text-xs flex items-center justify-between transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary-border)] text-[var(--cl-text)] font-semibold'
                            : 'bg-[var(--cl-bg-elevated)] border-[var(--cl-border)] text-[var(--cl-text-secondary)] hover:border-[var(--cl-border-strong)]'
                        }`}
                      >
                        <span className="font-mono">{range}</span>
                        {active && <Check className="w-3.5 h-3.5 text-[var(--cl-primary)]" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-[var(--cl-text)]">
                    Primary Expense Categories
                  </h3>
                  <span className="text-[11px] font-mono text-[var(--cl-text-muted)]">
                    {draft.selectedCategories.length} selected
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {ALL_CATEGORIES.map((cat) => {
                    const active = draft.selectedCategories.includes(cat);
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => toggleCategory(cat)}
                        aria-pressed={active}
                        className={`px-3 py-1.5 rounded-[var(--cl-radius-sm)] text-xs font-medium border transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                          active
                            ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary-border)] text-[var(--cl-primary)]'
                            : 'bg-[var(--cl-bg-elevated)] border-[var(--cl-border)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]'
                        }`}
                      >
                        {active && <Check className="w-3 h-3" />}
                        <span>{cat}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Privacy, AI Consent & Alert Thresholds */}
          {draft.step === 2 && (
            <div className="space-y-6">
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-[var(--cl-primary)]" />
                  <h3 className="text-sm font-semibold text-[var(--cl-text)]">
                    Data & AI Processing Consent
                  </h3>
                </div>
                <p className="text-xs text-[var(--cl-text-secondary)]">
                  You can change or withdraw any consent scope later in Security & Privacy.
                </p>

                <label className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex items-start justify-between gap-4 cursor-pointer">
                  <div>
                    <span className="text-xs font-semibold text-[var(--cl-text)] block">
                      AI Insights & Outlier Detection
                    </span>
                    <span className="text-[11px] text-[var(--cl-text-muted)] block mt-0.5">
                      Enables statistical anomaly checks and PII-redacted assistant queries.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.aiConsent}
                    onChange={(e) => updateDraft({ aiConsent: e.target.checked })}
                    className="mt-1 w-4 h-4 accent-[var(--cl-primary)] cursor-pointer shrink-0"
                  />
                </label>

                <label className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex items-start justify-between gap-4 cursor-pointer">
                  <div>
                    <span className="text-xs font-semibold text-[var(--cl-text)] block">
                      Local SHA-256 Audit Chain
                    </span>
                    <span className="text-[11px] text-[var(--cl-text-muted)] block mt-0.5">
                      Computes one-way SHA-256 hashes per transaction for tamper verification. No
                      raw descriptions are published externally.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.blockchainConsent}
                    onChange={(e) => updateDraft({ blockchainConsent: e.target.checked })}
                    className="mt-1 w-4 h-4 accent-[var(--cl-primary)] cursor-pointer shrink-0"
                  />
                </label>

                <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex items-start justify-between gap-4 opacity-75">
                  <div>
                    <span className="text-xs font-semibold text-[var(--cl-text)] block">
                      Third-Party Advertising Data Sharing
                    </span>
                    <span className="text-[11px] text-[var(--cl-text-muted)] block mt-0.5">
                      Permanently disabled. CipherLedger never sells financial telemetry.
                    </span>
                  </div>
                  <StatusBadge tone="neutral">Disabled</StatusBadge>
                </div>
              </div>

              <div className="space-y-3 p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                <div className="flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-[var(--cl-primary)]" />
                  <h3 className="text-xs font-semibold text-[var(--cl-text)]">
                    Budget Alert Thresholds
                  </h3>
                </div>
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-[var(--cl-text-secondary)]">Early Caution</span>
                    <span className="font-mono font-semibold text-[var(--cl-text)]">
                      {draft.normalWarning}%
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Early caution budget threshold"
                    min={50}
                    max={85}
                    value={draft.normalWarning}
                    onChange={(e) => updateDraft({ normalWarning: Number(e.target.value) })}
                    className="w-full accent-[var(--cl-primary)]"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="text-[var(--cl-text-secondary)]">High Alert</span>
                    <span className="font-mono font-semibold text-[var(--cl-warning)]">
                      {draft.highWarning}%
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="High alert budget threshold"
                    min={75}
                    max={98}
                    value={draft.highWarning}
                    onChange={(e) => updateDraft({ highWarning: Number(e.target.value) })}
                    className="w-full accent-[var(--cl-warning)]"
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: First Financial Account (Real Backend Record, Optional) */}
          {draft.step === 3 && (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Landmark className="w-4 h-4 text-[var(--cl-primary)]" />
                    <h3 className="text-sm font-semibold text-[var(--cl-text)]">
                      Add Your First Financial Account
                    </h3>
                  </div>
                  <p className="text-xs text-[var(--cl-text-secondary)] mt-1">
                    Create a real starting account in your ledger, or skip and add accounts
                    later.
                  </p>
                </div>
                {!draft.accountCreatedId && (
                  <button
                    type="button"
                    onClick={() => updateDraft({ addAccount: !draft.addAccount })}
                    className="text-xs font-semibold text-[var(--cl-primary)] hover:underline shrink-0 cursor-pointer"
                  >
                    {draft.addAccount ? 'Skip for now' : 'Add account now'}
                  </button>
                )}
              </div>

              {draft.accountCreatedId ? (
                <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] flex items-center gap-3 text-xs">
                  <CheckCircle2 className="w-5 h-5 text-[var(--cl-primary)] shrink-0" />
                  <div>
                    <p className="font-semibold text-[var(--cl-text)]">
                      Account created: {draft.accountCreatedName}
                    </p>
                    <p className="text-[var(--cl-text-secondary)] mt-0.5">
                      Persisted in your isolated ledger in {draft.selectedCurrency}. Click
                      Continue to finish setup.
                    </p>
                  </div>
                </div>
              ) : draft.addAccount ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="onb-acc-name"
                      className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                    >
                      Account Name
                    </label>
                    <input
                      id="onb-acc-name"
                      type="text"
                      value={draft.accountName}
                      onChange={(e) => updateDraft({ accountName: e.target.value })}
                      placeholder="e.g. Primary Checking"
                      className={inputClassName}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="onb-acc-inst"
                      className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                    >
                      Bank or Institution
                    </label>
                    <input
                      id="onb-acc-inst"
                      type="text"
                      value={draft.accountInstitution}
                      onChange={(e) => updateDraft({ accountInstitution: e.target.value })}
                      placeholder="e.g. HDFC Bank / Chase"
                      className={inputClassName}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="onb-acc-type"
                      className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                    >
                      Account Type
                    </label>
                    <select
                      id="onb-acc-type"
                      value={draft.accountType}
                      onChange={(e) =>
                        updateDraft({ accountType: e.target.value as AccountType })
                      }
                      className={inputClassName}
                    >
                      <option value="BANK">Bank Account</option>
                      <option value="CASH">Cash Wallet</option>
                      <option value="UPI">UPI / Instant Wallet</option>
                      <option value="DEBIT_CARD">Debit Card</option>
                      <option value="CREDIT_CARD">Credit Card</option>
                      <option value="INVESTMENT">Investment Account</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="onb-acc-balance"
                      className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                    >
                      Opening Balance ({meta.symbol} {draft.selectedCurrency})
                    </label>
                    <input
                      id="onb-acc-balance"
                      type="number"
                      min="0"
                      step="0.01"
                      value={draft.openingBalance}
                      onChange={(e) => updateDraft({ openingBalance: e.target.value })}
                      placeholder="0.00"
                      className={`${inputClassName} font-mono tabular-nums`}
                    />
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-xs text-[var(--cl-text-secondary)]">
                  Skipped for now. Your dashboard will start with zero accounts until you create
                  one or import a CSV statement.
                </div>
              )}
            </div>
          )}

          {/* STEP 4: Optional First Monthly Budget & Honest Summary */}
          {draft.step === 4 && (
            <div className="space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Wallet className="w-4 h-4 text-[var(--cl-primary)]" />
                    <h3 className="text-sm font-semibold text-[var(--cl-text)]">
                      Optional Monthly Budget
                    </h3>
                  </div>
                  <p className="text-xs text-[var(--cl-text-secondary)] mt-1">
                    Set an overall spending cap for {new Date().toISOString().slice(0, 7)}, or
                    configure budgets later.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--cl-text)] cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={draft.addBudget}
                    onChange={(e) =>
                      updateDraft({
                        addBudget: e.target.checked,
                        monthlyBudgetAmount:
                          draft.monthlyBudgetAmount || meta.defaultBudget,
                      })
                    }
                    className="w-4 h-4 accent-[var(--cl-primary)] cursor-pointer"
                  />
                  <span>Set budget now</span>
                </label>
              </div>

              {draft.addBudget && (
                <div>
                  <label
                    htmlFor="onb-budget-limit"
                    className="block text-xs font-medium text-[var(--cl-text-secondary)] mb-1.5"
                  >
                    Monthly Spending Limit ({meta.symbol} {draft.selectedCurrency})
                  </label>
                  <input
                    id="onb-budget-limit"
                    type="number"
                    min="1"
                    step="1"
                    value={draft.monthlyBudgetAmount}
                    onChange={(e) => updateDraft({ monthlyBudgetAmount: e.target.value })}
                    placeholder={meta.defaultBudget}
                    className={`${inputClassName} font-mono tabular-nums`}
                  />
                </div>
              )}

              {/* Factual setup summary */}
              <div className="p-4 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] space-y-2.5 text-xs">
                <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--cl-text-muted)]">
                  Configuration Summary
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[var(--cl-text-secondary)]">
                  <div>
                    <span className="text-[var(--cl-text-muted)]">Currency: </span>
                    <span className="font-mono font-semibold text-[var(--cl-text)]">
                      {draft.selectedCurrency} ({meta.symbol})
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--cl-text-muted)]">Categories: </span>
                    <span className="font-semibold text-[var(--cl-text)]">
                      {draft.selectedCategories.length} selected
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--cl-text-muted)]">AI Insights: </span>
                    <span className="font-semibold text-[var(--cl-text)]">
                      {draft.aiConsent ? 'Enabled (PII Redacted)' : 'Disabled'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--cl-text-muted)]">First Account: </span>
                    <span className="font-semibold text-[var(--cl-text)]">
                      {draft.accountCreatedName || 'Not created yet'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 border-t border-[var(--cl-border)] bg-[var(--cl-surface-2)] flex items-center justify-between gap-3">
          {draft.step > 1 ? (
            <Button
              type="button"
              variant="ghost"
              size="md"
              disabled={isSaving}
              onClick={() => updateDraft({ step: draft.step - 1 })}
              leftIcon={<ArrowLeft className="w-4 h-4" />}
            >
              Back
            </Button>
          ) : (
            <span className="text-[11px] font-mono text-[var(--cl-text-muted)]">
              Progress saved in this session
            </span>
          )}

          {draft.step < 4 ? (
            <Button
              type="button"
              variant="primary"
              size="md"
              isLoading={isSaving}
              onClick={handleStepNext}
              rightIcon={<ArrowRight className="w-4 h-4" />}
              data-testid="onboarding-continue-btn"
            >
              {draft.step === 3 && draft.addAccount && !draft.accountCreatedId
                ? 'Save Account & Continue'
                : 'Continue'}
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="md"
              isLoading={isSaving}
              onClick={handleFinish}
              rightIcon={<CheckCircle2 className="w-4 h-4" />}
              data-testid="onboarding-finish-btn"
            >
              {isSaving ? 'Saving Preferences...' : 'Finish Setup'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};
