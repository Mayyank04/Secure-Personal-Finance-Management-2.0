import React, { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { applyPwaUpdate, getPwaState, subscribePwaState, type PwaState } from '../../lib/pwa';

export const PwaStatusBar: React.FC = () => {
  const [pwa, setPwa] = useState<PwaState>(() => getPwaState());
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    return subscribePwaState(setPwa);
  }, []);

  if (!pwa.updateAvailable || dismissed) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pwa-update-banner"
      className="bg-[var(--cl-surface)] border-b border-[var(--cl-primary-border)] px-4 sm:px-6 lg:px-8 py-2.5"
    >
      <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-[var(--cl-text)]">
          <RefreshCw className="w-3.5 h-3.5 text-[var(--cl-primary)] shrink-0" aria-hidden="true" />
          <span>
            A new CipherLedger interface update is ready. Reload when you finish any unsaved edits.
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={applyPwaUpdate}
            className="min-h-[36px] px-3 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-primary)] text-[var(--cl-primary-fg)] font-semibold hover:bg-[var(--cl-primary-hover)] transition-colors cursor-pointer"
          >
            Update & Reload
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss update notification"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-[var(--cl-radius-sm)] text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
};
