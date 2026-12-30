import React, { useState } from 'react';
import { RefreshCw, Shield, Info, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';

export const DemoBanner: React.FC = () => {
  const { resetDemoDataset } = useAuth();
  const { pushToast } = useTheme();
  const [isResetting, setIsResetting] = useState<boolean>(false);
  const [showDetails, setShowDetails] = useState<boolean>(false);

  const handleReset = async () => {
    try {
      setIsResetting(true);
      await resetDemoDataset();
      pushToast({
        title: 'Demo dataset restored',
        description: 'Synthetic demo records have been reset to baseline.',
        variant: 'success',
      });
    } catch {
      pushToast({
        title: 'Reset unavailable',
        description: 'Demo reset endpoint is disabled or failed.',
        variant: 'error',
      });
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <div className="bg-[var(--cl-bg-elevated)] border-b border-[var(--cl-border)] px-4 py-2 text-xs flex flex-wrap items-center justify-between gap-2 relative z-30">
      <div className="flex items-center gap-2.5 flex-wrap">
        <span className="px-2 py-0.5 rounded-[var(--cl-radius-sm)] bg-[var(--cl-warning-subtle)] text-[var(--cl-warning)] font-mono text-[10px] font-semibold border border-[var(--cl-warning-border)]">
          SYNTHETIC DEMO
        </span>
        <span className="text-[var(--cl-text-secondary)]">
          Isolated demonstration account — no live bank connections or real funds.
        </span>
        <button
          type="button"
          onClick={() => setShowDetails((v) => !v)}
          className="text-[var(--cl-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
        >
          <Info className="w-3.5 h-3.5" />
          <span>Details</span>
        </button>
      </div>

      <button
        type="button"
        onClick={handleReset}
        disabled={isResetting}
        className="flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] hover:bg-[var(--cl-surface-2)] text-[var(--cl-text)] border border-[var(--cl-border-strong)] transition-colors disabled:opacity-50 cursor-pointer"
      >
        <RefreshCw className={`w-3 h-3 ${isResetting ? 'animate-spin' : ''}`} />
        <span>Reset Demo Data</span>
      </button>

      {showDetails && (
        <div className="w-full mt-1 p-3.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface)] border border-[var(--cl-border)] text-[var(--cl-text-secondary)] text-xs space-y-1.5">
          <div className="flex items-center justify-between text-[var(--cl-text)] font-semibold">
            <span className="flex items-center gap-1.5 text-[var(--cl-primary)]">
              <Shield className="w-3.5 h-3.5" />
              Demonstration Environment Scope
            </span>
            <button
              type="button"
              onClick={() => setShowDetails(false)}
              aria-label="Close demo details"
              className="text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="leading-relaxed">
            This demo workspace uses synthetic accounts and transactions backed by exact numeric
            arithmetic, AES-256-GCM encryption for private attachments, server-side PII redaction for
            optional AI requests, and a local SHA-256 Merkle hash chain for tamper verification.
          </p>
        </div>
      )}
    </div>
  );
};
