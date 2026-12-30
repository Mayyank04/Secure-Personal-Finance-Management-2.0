import React from 'react';
import { StatusBadge, type BadgeTone } from './Badge';
import { CurrencyValue } from './CurrencyValue';
import { EmptyState, ErrorState } from './StateViews';
import { ChartCardSkeleton } from '../common/Skeleton';

export interface FinancialCardProps extends React.HTMLAttributes<HTMLElement> {
  title?: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  padding?: 'none' | 'sm' | 'md' | 'lg';
}

const PAD_CLASSES = {
  none: '',
  sm: 'p-4',
  md: 'p-5',
  lg: 'p-6',
};

export const FinancialCard: React.FC<FinancialCardProps> = ({
  title,
  subtitle,
  action,
  children,
  className = '',
  padding = 'md',
  ...rest
}) => {
  return (
    <section
      {...rest}
      className={`cl-card transition-colors duration-150 ${PAD_CLASSES[padding]} ${className}`}
    >
      {(title || subtitle || action) && (
        <div
          className={`flex items-start justify-between gap-3 ${padding === 'none' ? 'px-5 pt-5 pb-3 border-b border-[var(--cl-border)]' : 'mb-4'}`}
        >
          <div className="min-w-0">
            {title && (
              <h3 className="text-[15px] font-semibold text-[var(--cl-text)] tracking-tight truncate">
                {title}
              </h3>
            )}
            {subtitle && <p className="text-xs text-[var(--cl-text-muted)] mt-0.5">{subtitle}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
};

export interface MetricStatCardProps extends React.HTMLAttributes<HTMLDivElement> {
  label: string;
  amount?: number;
  currency?: string;
  formattedValue?: string;
  deltaText?: string;
  deltaTone?: BadgeTone;
  helperText?: string;
  icon?: React.ReactNode;
  accent?: 'primary' | 'ai' | 'expense' | 'warning' | 'neutral';
  className?: string;
}

const ACCENT_ICON_STYLE = {
  primary:
    'bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] border-[var(--cl-primary-border)]',
  ai: 'bg-[var(--cl-ai-subtle)] text-[var(--cl-ai)] border-[var(--cl-ai-border)]',
  expense:
    'bg-[var(--cl-expense-subtle)] text-[var(--cl-expense)] border-[var(--cl-expense-border)]',
  warning:
    'bg-[var(--cl-warning-subtle)] text-[var(--cl-warning)] border-[var(--cl-warning-border)]',
  neutral: 'bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)] border-[var(--cl-border)]',
};

export const MetricStatCard: React.FC<MetricStatCardProps> = ({
  label,
  amount,
  currency = 'INR',
  formattedValue,
  deltaText,
  deltaTone = 'neutral',
  helperText,
  icon,
  accent = 'primary',
  className = '',
  ...rest
}) => {
  return (
    <div
      {...rest}
      className={`cl-card p-5 flex flex-col justify-between gap-3 transition-colors hover:border-[var(--cl-border-strong)] ${className}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[var(--cl-text-secondary)] uppercase tracking-wider">
          {label}
        </span>
        {icon && (
          <div
            className={`w-8 h-8 rounded-[var(--cl-radius-md)] border flex items-center justify-center shrink-0 ${ACCENT_ICON_STYLE[accent]}`}
            aria-hidden="true"
          >
            {icon}
          </div>
        )}
      </div>

      <div className="text-2xl font-bold text-[var(--cl-text)] tracking-tight">
        {formattedValue !== undefined ? (
          <span className="cl-tabular font-mono">{formattedValue}</span>
        ) : (
          <CurrencyValue amount={amount ?? 0} currency={currency} />
        )}
      </div>

      {(deltaText || helperText) && (
        <div className="flex items-center justify-between gap-2 flex-wrap">
          {deltaText && <StatusBadge tone={deltaTone}>{deltaText}</StatusBadge>}
          {helperText && (
            <span className="text-xs text-[var(--cl-text-muted)] truncate">{helperText}</span>
          )}
        </div>
      )}
    </div>
  );
};

export interface ChartContainerProps {
  title: string;
  subtitle?: string;
  accessibleDescription?: string;
  controls?: React.ReactNode;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  isEmpty?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  children: React.ReactNode;
  className?: string;
}

export const ChartContainer: React.FC<ChartContainerProps> = ({
  title,
  subtitle,
  accessibleDescription,
  controls,
  isLoading = false,
  error,
  onRetry,
  isEmpty = false,
  emptyTitle = 'No chart data yet',
  emptyDescription = 'Add transactions or adjust the date filter to populate this visualization.',
  children,
  className = '',
}) => {
  if (isLoading) {
    return <ChartCardSkeleton />;
  }

  return (
    <figure className={`cl-card p-5 space-y-4 ${className}`}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--cl-border)] pb-3">
        <div>
          <figcaption className="text-[15px] font-semibold text-[var(--cl-text)] tracking-tight">
            {title}
          </figcaption>
          {subtitle && <p className="text-xs text-[var(--cl-text-muted)] mt-0.5">{subtitle}</p>}
        </div>
        {controls && <div className="shrink-0">{controls}</div>}
      </div>

      {accessibleDescription && <p className="sr-only">{accessibleDescription}</p>}

      {error ? (
        <ErrorState title="Unable to load chart" description={error} onRetry={onRetry} />
      ) : isEmpty ? (
        <EmptyState title={emptyTitle} description={emptyDescription} />
      ) : (
        children
      )}
    </figure>
  );
};
