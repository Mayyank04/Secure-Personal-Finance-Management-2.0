import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Inbox,
  Info,
  RefreshCw,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from './Button';
import { useTheme } from '../../context/ThemeContext';

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  className = '',
}) => {
  return (
    <div
      className={`rounded-[var(--cl-radius-lg)] border border-dashed border-[var(--cl-border-strong)] bg-[var(--cl-bg-elevated)] p-8 text-center flex flex-col items-center justify-center gap-3 ${className}`}
    >
      <div className="w-10 h-10 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface-2)] border border-[var(--cl-border)] flex items-center justify-center text-[var(--cl-text-muted)]">
        {icon || <Inbox className="w-5 h-5" />}
      </div>
      <div className="space-y-1 max-w-sm">
        <h4 className="text-sm font-semibold text-[var(--cl-text)]">{title}</h4>
        <p className="text-xs text-[var(--cl-text-muted)] leading-relaxed">{description}</p>
      </div>
      {actionLabel && onAction && (
        <Button size="sm" variant="primary" onClick={onAction} className="mt-1">
          {actionLabel}
        </Button>
      )}
    </div>
  );
};

export interface ErrorStateProps {
  title?: string;
  description: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export const ErrorState: React.FC<ErrorStateProps> = ({
  title = 'Something went wrong',
  description,
  onRetry,
  retryLabel = 'Try again',
  className = '',
}) => {
  return (
    <div
      role="alert"
      className={`rounded-[var(--cl-radius-lg)] border border-[var(--cl-expense-border)] bg-[var(--cl-expense-subtle)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${className}`}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-[var(--cl-expense)] shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <h4 className="text-sm font-semibold text-[var(--cl-text)]">{title}</h4>
          <p className="text-xs text-[var(--cl-text-secondary)] leading-relaxed">{description}</p>
        </div>
      </div>
      {onRetry && (
        <Button
          size="sm"
          variant="secondary"
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          onClick={onRetry}
          className="shrink-0"
        >
          {retryLabel}
        </Button>
      )}
    </div>
  );
};

export const OfflineBanner: React.FC = () => {
  const { isOnline } = useTheme();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="assertive"
      className="w-full bg-[var(--cl-warning-subtle)] border-b border-[var(--cl-warning-border)] px-4 py-2 text-xs text-[var(--cl-warning)] flex items-center justify-between gap-3"
    >
      <div className="flex items-center gap-2 font-medium">
        <WifiOff className="w-4 h-4 shrink-0" />
        <span>
          You are offline. Changes cannot be saved to your ledger until network connectivity is restored.
        </span>
      </div>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="px-2.5 py-1 rounded-[var(--cl-radius-sm)] bg-[var(--cl-surface)] border border-[var(--cl-warning-border)] text-[var(--cl-text)] text-xs font-medium hover:bg-[var(--cl-surface-2)] transition-colors cursor-pointer shrink-0"
      >
        Reconnect
      </button>
    </div>
  );
};

export const ToastViewport: React.FC = () => {
  const { toasts, dismissToast } = useTheme();
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-label="Notifications"
      className="fixed bottom-20 lg:bottom-5 right-4 z-50 flex flex-col gap-2 w-[calc(100vw-2rem)] max-w-sm pointer-events-none"
    >
      {toasts.map((toast) => {
        const icon =
          toast.variant === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-[var(--cl-primary)] shrink-0 mt-0.5" />
          ) : toast.variant === 'error' ? (
            <XCircle className="w-4 h-4 text-[var(--cl-expense)] shrink-0 mt-0.5" />
          ) : toast.variant === 'warning' ? (
            <AlertTriangle className="w-4 h-4 text-[var(--cl-warning)] shrink-0 mt-0.5" />
          ) : (
            <Info className="w-4 h-4 text-[var(--cl-info)] shrink-0 mt-0.5" />
          );

        return (
          <div
            key={toast.id}
            role="status"
            className="pointer-events-auto cl-glass-strong border border-[var(--cl-border-strong)] rounded-[var(--cl-radius-lg)] shadow-[var(--cl-shadow-lg)] p-3.5 flex items-start gap-2.5"
          >
            {icon}
            <div className="flex-1 min-w-0">
              <div className="text-xs font-semibold text-[var(--cl-text)]">{toast.title}</div>
              {toast.description && (
                <div className="text-xs text-[var(--cl-text-secondary)] mt-0.5">
                  {toast.description}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              aria-label="Dismiss notification"
              className="p-1 rounded text-[var(--cl-text-muted)] hover:text-[var(--cl-text)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
