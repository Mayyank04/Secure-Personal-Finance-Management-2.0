import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Globe,
  Monitor,
  Moon,
  RefreshCw,
  Shield,
  ShieldCheck,
  Smartphone,
  Sun,
  User,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useTheme, type ThemePreference } from '../../context/ThemeContext';
import { api } from '../../lib/api';
import {
  applyPwaUpdate,
  getPwaState,
  subscribePwaState,
  triggerPwaInstall,
  type PwaState,
} from '../../lib/pwa';
import { Button, FinancialCard, StatusBadge } from '../ui';

export const SettingsView: React.FC = () => {
  const {
    currency,
    setCurrency,
    profile,
    user,
    setActiveTab,
    setIsCurrencyModalOpen,
    resetDemoDataset,
    isMfaEnabled,
    isDemoMode,
  } = useAuth();
  const { themePreference, setThemePreference, isPrivacyMasked, togglePrivacyMasked } = useTheme();

  const [pwa, setPwa] = useState<PwaState>(() => getPwaState());
  const [installNotice, setInstallNotice] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    return subscribePwaState(setPwa);
  }, []);

  const handleInstallPwa = async () => {
    const outcome = await triggerPwaInstall();
    if (outcome === 'accepted') {
      setInstallNotice('CipherLedger AI has been added to your device.');
    } else if (outcome === 'dismissed') {
      setInstallNotice('Install prompt dismissed. You can install anytime from your browser menu.');
    } else {
      setInstallNotice(
        pwa.isIos
          ? 'On iOS Safari, tap the Share button and select "Add to Home Screen".'
          : 'Use your browser address bar or menu ("Install app" / "Add to Home Screen").'
      );
    }
  };

  const handleExportFullBackup = async () => {
    try {
      setIsExporting(true);
      setErrorMessage(null);
      const data = await api.exportUserData();
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cipherledger-personal-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMessage('Personal financial export downloaded (sensitive secrets redacted).');
    } catch (e: unknown) {
      setErrorMessage(e instanceof Error ? e.message : 'Failed to export personal data.');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-6 pb-24 lg:pb-12" data-testid="settings-view">
      <div>
        <h1 className="text-xl font-bold text-[var(--cl-text)] tracking-tight">
          Workspace Settings & Device Configuration
        </h1>
        <p className="text-xs text-[var(--cl-text-secondary)] mt-1">
          Configure appearance, display currency, installable Progressive Web App options, and personal data exports.
        </p>
      </div>

      {statusMessage && (
        <div
          role="status"
          className="px-4 py-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-[var(--cl-primary)] text-xs flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span className="font-medium">{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="px-4 py-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-[var(--cl-expense)] text-xs font-medium"
        >
          {errorMessage}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          {/* Profile & Localization */}
          <FinancialCard
            title="Account Profile & Currency Localization"
            subtitle="Authoritative identity and default ledger presentation currency"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="settings-user-name"
                  className="block text-xs font-semibold text-[var(--cl-text-secondary)]"
                >
                  Account Holder
                </label>
                <div className="relative flex items-center">
                  <User
                    className="w-4 h-4 text-[var(--cl-text-muted)] absolute left-3 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="settings-user-name"
                    type="text"
                    readOnly
                    value={user?.name || 'Account Holder'}
                    className="w-full h-11 sm:h-10 pl-9 pr-3 text-xs rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-user-email"
                  className="block text-xs font-semibold text-[var(--cl-text-secondary)]"
                >
                  Registered Email
                </label>
                <input
                  id="settings-user-email"
                  type="email"
                  readOnly
                  value={user?.email || ''}
                  className="w-full h-11 sm:h-10 px-3 text-xs font-mono rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-[var(--cl-text)]"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-currency"
                  className="block text-xs font-semibold text-[var(--cl-text-secondary)]"
                >
                  Preferred Operating Currency
                </label>
                <select
                  id="settings-currency"
                  value={currency}
                  onChange={(e) => {
                    setCurrency(e.target.value as 'INR' | 'USD' | 'EUR' | 'GBP');
                    setStatusMessage(`Display currency updated to ${e.target.value}.`);
                  }}
                  className="w-full h-11 sm:h-10 px-3 text-xs font-mono rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] text-[var(--cl-text)] cursor-pointer"
                >
                  <option value="INR">INR — Indian Rupee (₹)</option>
                  <option value="USD">USD — US Dollar ($)</option>
                  <option value="EUR">EUR — Euro (€)</option>
                  <option value="GBP">GBP — British Pound (£)</option>
                </select>
              </div>

              <div className="flex items-end">
                <Button
                  variant="secondary"
                  size="md"
                  className="w-full min-h-[44px] sm:min-h-[40px]"
                  leftIcon={<Globe className="w-4 h-4" aria-hidden="true" />}
                  onClick={() => setIsCurrencyModalOpen(true)}
                >
                  Open Live FX Converter
                </Button>
              </div>
            </div>
          </FinancialCard>

          {/* Appearance & Accessibility Preferences */}
          <FinancialCard
            title="Appearance, Contrast & Privacy Masking"
            subtitle="WCAG 2.2 AA dark-first and light modes with reduced-motion respect"
          >
            <div className="space-y-4">
              <div>
                <span className="block text-xs font-semibold text-[var(--cl-text-secondary)] mb-2">
                  Color Theme
                </span>
                <div className="grid grid-cols-3 gap-2.5" role="group" aria-label="Color theme">
                  {(
                    [
                      { id: 'dark', label: 'Dark', icon: Moon },
                      { id: 'light', label: 'Light', icon: Sun },
                      { id: 'system', label: 'System', icon: Monitor },
                    ] as Array<{ id: ThemePreference; label: string; icon: React.ElementType }>
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = themePreference === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setThemePreference(opt.id)}
                        className={`min-h-[44px] px-3 py-2 rounded-[var(--cl-radius-md)] border text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--cl-primary)] text-[var(--cl-primary-fg)] border-transparent'
                            : 'bg-[var(--cl-bg-elevated)] text-[var(--cl-text-secondary)] border-[var(--cl-border-strong)] hover:text-[var(--cl-text)]'
                        }`}
                      >
                        <Icon className="w-4 h-4" aria-hidden="true" />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-[var(--cl-text)]">
                    Balance Privacy Masking
                  </div>
                  <p className="text-xs text-[var(--cl-text-secondary)]">
                    Obscures financial totals on screen when reviewing accounts in shared spaces.
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  className="min-h-[44px] sm:min-h-[36px] shrink-0"
                  leftIcon={
                    isPrivacyMasked ? (
                      <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                    )
                  }
                  onClick={togglePrivacyMasked}
                >
                  {isPrivacyMasked ? 'Reveal Balances' : 'Mask Balances'}
                </Button>
              </div>
            </div>
          </FinancialCard>

          {/* Installable Progressive Web App (PWA) & Offline Privacy Card */}
          <FinancialCard
            title="Installable App (PWA) & Offline Privacy Policy"
            subtitle="Install CipherLedger to your home screen or desktop without caching private ledger records"
            data-testid="pwa-install-card"
          >
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)]">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-[var(--cl-radius-md)] bg-[var(--cl-primary-subtle)] border border-[var(--cl-primary-border)] text-[var(--cl-primary)] flex items-center justify-center shrink-0">
                    <Smartphone className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-[var(--cl-text)]">
                        Progressive Web App
                      </span>
                      <StatusBadge tone={pwa.isStandalone ? 'positive' : 'info'}>
                        {pwa.isStandalone ? 'INSTALLED' : pwa.swRegistered ? 'READY' : 'WEB MODE'}
                      </StatusBadge>
                    </div>
                    <p className="text-xs text-[var(--cl-text-secondary)] mt-0.5">
                      {pwa.isStandalone
                        ? 'Running in standalone app mode.'
                        : pwa.canPromptInstall
                          ? 'Direct one-click installation is supported in your current browser.'
                          : pwa.isIos
                            ? 'iOS Safari: tap Share → "Add to Home Screen" to install.'
                            : 'Install via your browser address bar or menu ("Install CipherLedger").'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {pwa.updateAvailable && (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="min-h-[44px] sm:min-h-[36px]"
                      leftIcon={<RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
                      onClick={applyPwaUpdate}
                    >
                      Apply Update
                    </Button>
                  )}
                  {!pwa.isStandalone && (
                    <Button
                      variant="primary"
                      size="sm"
                      className="min-h-[44px] sm:min-h-[36px]"
                      onClick={handleInstallPwa}
                      data-testid="pwa-install-btn"
                    >
                      {pwa.canPromptInstall ? 'Install App' : 'Install Guide'}
                    </Button>
                  )}
                </div>
              </div>

              {installNotice && (
                <div
                  role="status"
                  className="px-3.5 py-2.5 rounded-[var(--cl-radius-sm)] bg-[var(--cl-info-subtle)] border border-[var(--cl-info-border)] text-[var(--cl-info)] text-xs"
                >
                  {installNotice}
                </div>
              )}

              <div className="p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-xs text-[var(--cl-text-secondary)] leading-relaxed space-y-1">
                <p className="font-semibold text-[var(--cl-text)] flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[var(--cl-primary)]" aria-hidden="true" />
                  Strict Zero-Financial-Cache Guarantee
                </p>
                <p>
                  The CipherLedger service worker caches only static interface assets (manifest, icons, and versioned UI bundles). Private financial API responses, balances, statements, receipts, and KYC documents are never written to service-worker cache storage and are cleared on sign-out.
                </p>
              </div>
            </div>
          </FinancialCard>
        </div>

        {/* Right Column */}
        <div className="space-y-6">
          <FinancialCard
            title="Account Security & MFA"
            subtitle="Manage TOTP, recovery codes, and active sessions"
          >
            <div className="space-y-3">
              <div className="p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] flex items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-[var(--cl-text)] block">
                    Two-Factor Authentication
                  </span>
                  <span className="text-[11px] font-mono text-[var(--cl-text-muted)]">
                    {isMfaEnabled ? 'RFC 6238 TOTP Active' : 'Not Enrolled'}
                  </span>
                </div>
                <StatusBadge tone={isMfaEnabled ? 'positive' : 'warning'}>
                  {isMfaEnabled ? 'ENABLED' : 'OFF'}
                </StatusBadge>
              </div>
              <Button
                variant="secondary"
                size="md"
                className="w-full min-h-[44px] sm:min-h-[40px]"
                leftIcon={<Shield className="w-4 h-4" aria-hidden="true" />}
                onClick={() => setActiveTab('security')}
              >
                Open Security & Privacy Center
              </Button>
            </div>
          </FinancialCard>

          <FinancialCard
            title="Local Audit Ledger Architecture"
            subtitle="Honest cryptographic storage specification"
          >
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between py-1.5 border-b border-[var(--cl-border)]">
                <dt className="text-[var(--cl-text-muted)]">Ledger Model</dt>
                <dd className="font-mono font-semibold text-[var(--cl-text)]">Local Append-Only</dd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-[var(--cl-border)]">
                <dt className="text-[var(--cl-text-muted)]">Hash / Integrity</dt>
                <dd className="font-mono font-semibold text-[var(--cl-primary)]">
                  SHA-256 + Merkle
                </dd>
              </div>
              <div className="flex justify-between py-1.5 border-b border-[var(--cl-border)]">
                <dt className="text-[var(--cl-text-muted)]">Public Network</dt>
                <dd className="font-mono font-semibold text-[var(--cl-text-secondary)]">None</dd>
              </div>
              <div className="flex justify-between py-1.5">
                <dt className="text-[var(--cl-text-muted)]">File Encryption</dt>
                <dd className="font-mono font-semibold text-[var(--cl-text)]">AES-256-GCM</dd>
              </div>
            </dl>
          </FinancialCard>

          <FinancialCard title="Personal Data Portability">
            <div className="space-y-3">
              <Button
                variant="secondary"
                size="md"
                isLoading={isExporting}
                className="w-full min-h-[44px] sm:min-h-[40px]"
                leftIcon={<Download className="w-4 h-4" aria-hidden="true" />}
                onClick={handleExportFullBackup}
              >
                Export Personal JSON Data
              </Button>
              {isDemoMode && (
                <Button
                  variant="danger"
                  size="md"
                  className="w-full min-h-[44px] sm:min-h-[40px]"
                  leftIcon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}
                  onClick={resetDemoDataset}
                >
                  Reset Isolated Demo Dataset
                </Button>
              )}
              {profile?.retentionDays && (
                <p className="text-[11px] text-[var(--cl-text-muted)] font-mono">
                  Configured retention policy: {profile.retentionDays} days
                </p>
              )}
            </div>
          </FinancialCard>
        </div>
      </div>
    </div>
  );
};
