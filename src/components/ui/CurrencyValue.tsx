import React from 'react';
import { formatCurrency } from '../../lib/utils';
import { useTheme } from '../../context/ThemeContext';

export interface CurrencyValueProps {
  amount: number;
  currency?: string;
  showSign?: boolean;
  className?: string;
  maskOverride?: boolean;
}

export const CurrencyValue: React.FC<CurrencyValueProps> = ({
  amount,
  currency = 'INR',
  showSign = false,
  className = '',
  maskOverride,
}) => {
  const { isPrivacyMasked } = useTheme();
  const masked = maskOverride !== undefined ? maskOverride : isPrivacyMasked;

  if (masked) {
    return (
      <span
        className={`cl-tabular font-mono tracking-wider select-none ${className}`}
        aria-label="Monetary amount hidden for privacy"
      >
        ••••••
      </span>
    );
  }

  const formatted = formatCurrency(Math.abs(amount), currency);
  const prefix = amount < 0 ? '-' : showSign && amount > 0 ? '+' : '';

  return <span className={`cl-tabular font-mono ${className}`}>{`${prefix}${formatted}`}</span>;
};
