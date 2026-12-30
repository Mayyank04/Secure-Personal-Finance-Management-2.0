import React from 'react';

export interface FormFieldProps {
  id: string;
  label: string;
  required?: boolean;
  helperText?: string;
  error?: string;
  children: React.ReactNode;
  className?: string;
}

export const FormField: React.FC<FormFieldProps> = ({
  id,
  label,
  required,
  helperText,
  error,
  children,
  className = '',
}) => {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <label
        htmlFor={id}
        className="block text-xs font-semibold text-[var(--cl-text-secondary)]"
      >
        {label}
        {required && (
          <span className="text-[var(--cl-expense)] ml-0.5" aria-hidden="true">
            *
          </span>
        )}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-[var(--cl-expense)] font-medium">
          {error}
        </p>
      ) : helperText ? (
        <p id={`${id}-help`} className="text-xs text-[var(--cl-text-muted)]">
          {helperText}
        </p>
      ) : null}
    </div>
  );
};

export interface TextInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  hasError?: boolean;
  prefixNode?: React.ReactNode;
}

export const TextInput: React.FC<TextInputProps> = ({
  hasError,
  prefixNode,
  className = '',
  ...rest
}) => {
  return (
    <div className="relative flex items-center">
      {prefixNode && (
        <span className="absolute left-3 text-xs font-mono text-[var(--cl-text-muted)] pointer-events-none select-none">
          {prefixNode}
        </span>
      )}
      <input
        aria-invalid={hasError || undefined}
        className={`w-full h-11 sm:h-10 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border text-sm text-[var(--cl-text)] placeholder:text-[var(--cl-text-muted)] transition-colors focus:outline-none focus:border-[var(--cl-primary)] ${
          hasError ? 'border-[var(--cl-expense)]' : 'border-[var(--cl-border-strong)]'
        } ${prefixNode ? 'pl-8 pr-3' : 'px-3'} ${className}`}
        {...rest}
      />
    </div>
  );
};

export interface SelectInputProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  hasError?: boolean;
}

export const SelectInput: React.FC<SelectInputProps> = ({
  hasError,
  className = '',
  children,
  ...rest
}) => {
  return (
    <select
      aria-invalid={hasError || undefined}
      className={`w-full h-11 sm:h-10 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border px-3 text-sm text-[var(--cl-text)] transition-colors focus:outline-none focus:border-[var(--cl-primary)] cursor-pointer ${
        hasError ? 'border-[var(--cl-expense)]' : 'border-[var(--cl-border-strong)]'
      } ${className}`}
      {...rest}
    >
      {children}
    </select>
  );
};
