import React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'ai' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--cl-primary)] text-[var(--cl-primary-fg)] hover:bg-[var(--cl-primary-hover)] font-semibold shadow-xs border border-transparent',
  secondary:
    'bg-[var(--cl-surface-2)] text-[var(--cl-text)] hover:bg-[var(--cl-surface-hover)] border border-[var(--cl-border-strong)] font-medium',
  ai:
    'bg-[var(--cl-ai-subtle)] text-[var(--cl-ai)] hover:bg-[var(--cl-ai)] hover:text-[var(--cl-ai-fg)] border border-[var(--cl-ai-border)] font-semibold',
  ghost:
    'bg-transparent text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] hover:bg-[var(--cl-surface-2)] border border-transparent font-medium',
  danger:
    'bg-[var(--cl-expense-subtle)] text-[var(--cl-expense)] hover:bg-[var(--cl-expense)] hover:text-white border border-[var(--cl-expense-border)] font-semibold',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-xs rounded-[var(--cl-radius-sm)] gap-1.5',
  md: 'h-9 px-3.5 text-[13px] rounded-[var(--cl-radius-md)] gap-2',
  lg: 'h-11 px-5 text-sm rounded-[var(--cl-radius-md)] gap-2',
  icon: 'h-9 w-9 p-0 rounded-[var(--cl-radius-md)] justify-center',
};

export const Button: React.FC<ButtonProps> = ({
  variant = 'primary',
  size = 'md',
  isLoading = false,
  leftIcon,
  rightIcon,
  disabled,
  className = '',
  children,
  type = 'button',
  ...rest
}) => {
  return (
    <button
      type={type}
      disabled={disabled || isLoading}
      className={`inline-flex items-center justify-center transition-colors duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.99] ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...rest}
    >
      {isLoading ? (
        <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
      ) : (
        leftIcon
      )}
      {children}
      {!isLoading && rightIcon}
    </button>
  );
};
