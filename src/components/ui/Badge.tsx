import React from 'react';

export type BadgeTone = 'positive' | 'negative' | 'warning' | 'ai' | 'info' | 'neutral';

const TONE_CLASSES: Record<BadgeTone, string> = {
  positive:
    'bg-[var(--cl-primary-subtle)] text-[var(--cl-primary)] border-[var(--cl-primary-border)]',
  negative:
    'bg-[var(--cl-expense-subtle)] text-[var(--cl-expense)] border-[var(--cl-expense-border)]',
  warning:
    'bg-[var(--cl-warning-subtle)] text-[var(--cl-warning)] border-[var(--cl-warning-border)]',
  ai: 'bg-[var(--cl-ai-subtle)] text-[var(--cl-ai)] border-[var(--cl-ai-border)]',
  info: 'bg-[var(--cl-info-subtle)] text-[var(--cl-info)] border-[var(--cl-info-border)]',
  neutral:
    'bg-[var(--cl-surface-2)] text-[var(--cl-text-secondary)] border-[var(--cl-border)]',
};

export interface StatusBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  children: React.ReactNode;
  className?: string;
  mono?: boolean;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  tone = 'neutral',
  children,
  className = '',
  mono = true,
  ...rest
}) => {
  return (
    <span
      {...rest}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--cl-radius-sm)] border text-[11px] font-semibold leading-tight ${mono ? 'font-mono' : ''} ${TONE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  );
};
