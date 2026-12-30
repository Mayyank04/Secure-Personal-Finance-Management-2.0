import React, { useState, useEffect, useCallback } from 'react';
import {
  ArrowRightLeft,
  Copy,
  Check,
  Clock,
  RefreshCw,
  AlertCircle,
  AlertTriangle,
  Info,
} from 'lucide-react';
import { api } from '../../lib/api';
import { Button, ModalDialog, StatusBadge, ErrorState } from '../ui';

interface CurrencyConverterModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultCurrency?: string;
}

interface CurrencyMeta {
  code: string;
  symbol: string;
  name: string;
  decimals: number;
  locale: string;
}

const CURRENCY_CATALOG: ReadonlyArray<CurrencyMeta> = [
  { code: 'USD', symbol: '$', name: 'US Dollar', decimals: 2, locale: 'en-US' },
  { code: 'INR', symbol: '₹', name: 'Indian Rupee', decimals: 2, locale: 'en-IN' },
  { code: 'EUR', symbol: '€', name: 'Euro', decimals: 2, locale: 'en-IE' },
  { code: 'GBP', symbol: '£', name: 'British Pound', decimals: 2, locale: 'en-GB' },
  { code: 'JPY', symbol: '¥', name: 'Japanese Yen', decimals: 0, locale: 'ja-JP' },
  { code: 'CAD', symbol: 'C$', name: 'Canadian Dollar', decimals: 2, locale: 'en-CA' },
  { code: 'AUD', symbol: 'A$', name: 'Australian Dollar', decimals: 2, locale: 'en-AU' },
  { code: 'SGD', symbol: 'S$', name: 'Singapore Dollar', decimals: 2, locale: 'en-SG' },
  { code: 'AED', symbol: 'د.إ', name: 'UAE Dirham', decimals: 2, locale: 'en-AE' },
  { code: 'CHF', symbol: 'CHF', name: 'Swiss Franc', decimals: 2, locale: 'de-CH' },
  { code: 'CNY', symbol: '¥', name: 'Chinese Yuan', decimals: 2, locale: 'zh-CN' },
];

const CURRENCY_BY_CODE: Record<string, CurrencyMeta> = Object.fromEntries(
  CURRENCY_CATALOG.map((c) => [c.code, c])
);

function roundCurrencyValue(value: number, code: string): number {
  const decimals = CURRENCY_BY_CODE[code]?.decimals ?? 2;
  const fixed = value.toFixed(decimals + 4);
  const negative = fixed.startsWith('-');
  const unsigned = fixed.replace(/^-/, '');
  const [whole, frac = ''] = unsigned.split('.');
  const keep = decimals > 0 ? frac.slice(0, decimals).padEnd(decimals, '0') : '';
  const nextDigit = parseInt(frac.charAt(decimals) || '0', 10);
  const scale = Math.pow(10, decimals);
  const scaled =
    parseInt(whole, 10) * scale + (decimals > 0 ? parseInt(keep, 10) : 0) + (nextDigit >= 5 ? 1 : 0);
  const res = (negative ? -scaled : scaled) / scale;
  return res === 0 ? 0 : Number(res.toFixed(decimals));
}

function formatFxNumber(value: number, code: string): string {
  const meta = CURRENCY_BY_CODE[code];
  const decimals = meta?.decimals ?? 2;
  const rounded = roundCurrencyValue(value, code);
  return rounded.toLocaleString(meta?.locale || 'en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function formatTimestamp(iso?: string): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const CurrencyConverterModal: React.FC<CurrencyConverterModalProps> = ({
  isOpen,
  onClose,
  defaultCurrency = 'INR',
}) => {
  const [fromCurrency, setFromCurrency] = useState<string>(defaultCurrency);
  const [toCurrency, setToCurrency] = useState<string>(defaultCurrency === 'USD' ? 'INR' : 'USD');
  const [amount, setAmount] = useState<string>('1000');

  const [ratesMap, setRatesMap] = useState<Record<string, number> | null>(null);
  const [source, setSource] = useState<'LIVE' | 'PERSISTED_CACHE' | 'STALE_CACHE' | 'IDENTITY'>(
    'PERSISTED_CACHE'
  );
  const [isStale, setIsStale] = useState<boolean>(false);
  const [staleWarning, setStaleWarning] = useState<string | null>(null);
  const [provider, setProvider] = useState<string>('');
  const [fetchedAt, setFetchedAt] = useState<string>('');
  const [expiresAt, setExpiresAt] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  const loadRates = useCallback(async (forceRefresh = false) => {
    try {
      setIsLoading(true);
      setError(null);
      const data = await api.getExchangeRates('USD', forceRefresh);
      setRatesMap(data.rates);
      setSource(data.source);
      setIsStale(Boolean(data.isStale));
      setStaleWarning(data.staleWarning || null);
      setProvider(data.provider || data.attribution || 'Verified FX Provider');
      setFetchedAt(data.fetchedAt || data.timestamp);
      setExpiresAt(data.expiresAt || '');
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Live exchange-rate providers are currently unavailable.';
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const normalizedDefault = (defaultCurrency || 'INR').toUpperCase();
    if (CURRENCY_BY_CODE[normalizedDefault]) {
      setFromCurrency(normalizedDefault);
      setToCurrency(normalizedDefault === 'USD' ? 'INR' : 'USD');
    }
    loadRates(false);
  }, [isOpen, defaultCurrency, loadRates]);

  const numAmount = amount.trim() === '' ? NaN : Number(amount);
  const isInvalidAmount = amount.trim() !== '' && (!Number.isFinite(numAmount) || numAmount < 0);
  const isSameCurrency = fromCurrency === toCurrency;

  const fromRateUsd = isSameCurrency ? 1 : ratesMap?.[fromCurrency];
  const toRateUsd = isSameCurrency ? 1 : ratesMap?.[toCurrency];
  const hasValidPair =
    isSameCurrency ||
    (typeof fromRateUsd === 'number' &&
      fromRateUsd > 0 &&
      typeof toRateUsd === 'number' &&
      toRateUsd > 0);

  const conversionRate =
    hasValidPair && fromRateUsd && toRateUsd ? toRateUsd / fromRateUsd : null;
  const inverseRate =
    hasValidPair && fromRateUsd && toRateUsd ? fromRateUsd / toRateUsd : null;

  const convertedAmount =
    conversionRate !== null && Number.isFinite(numAmount) && numAmount >= 0
      ? roundCurrencyValue(numAmount * conversionRate, toCurrency)
      : null;

  const handleSwap = () => {
    setFromCurrency(toCurrency);
    setToCurrency(fromCurrency);
  };

  const handleCopy = () => {
    if (convertedAmount === null) return;
    const meta = CURRENCY_BY_CODE[toCurrency];
    const spacer = meta?.symbol === 'CHF' ? ' ' : '';
    const text = `${meta?.symbol || ''}${spacer}${formatFxNumber(convertedAmount, toCurrency)} ${toCurrency}`;
    navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const statusTone = isSameCurrency
    ? 'neutral'
    : isStale
      ? 'warning'
      : source === 'LIVE'
        ? 'positive'
        : 'info';

  const statusLabel = isSameCurrency
    ? '1:1 IDENTITY'
    : isStale
      ? 'STALE CACHE'
      : source === 'LIVE'
        ? 'LIVE RATES'
        : 'VERIFIED CACHE';

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onClose}
      size="md"
      title="Currency Converter"
      description="Reference multi-currency conversion backed by documented FX providers"
      footer={
        <div className="w-full flex items-center justify-between gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => loadRates(true)}
            disabled={isLoading}
            data-testid="fx-refresh-button"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>{isLoading ? 'Refreshing...' : 'Refresh Rates'}</span>
          </Button>
          <Button variant="primary" size="sm" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      <div className="space-y-4" data-testid="currency-converter-modal">
        <div className="flex items-center justify-between gap-2">
          <StatusBadge tone={statusTone} data-testid="fx-source-badge">
            {statusLabel}
          </StatusBadge>
          {fetchedAt && (
            <span
              className="text-[11px] font-mono text-[var(--cl-text-muted)] flex items-center gap-1"
              data-testid="fx-fetched-at"
            >
              <Clock className="w-3 h-3" />
              Updated {formatTimestamp(fetchedAt)}
            </span>
          )}
        </div>

        {isStale && staleWarning && (
          <div
            role="status"
            data-testid="fx-stale-banner"
            className="flex items-start gap-2.5 p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-warning-subtle)] border border-[var(--cl-warning-border)] text-xs text-[var(--cl-warning)]"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-semibold">Showing cached rates (expired)</p>
              <p className="text-[11px] text-[var(--cl-text-secondary)]">
                {staleWarning} Cache expired {formatTimestamp(expiresAt)}.
              </p>
            </div>
          </div>
        )}

        {error && !ratesMap && !isSameCurrency ? (
          <ErrorState
            title="Exchange rates unavailable"
            description={error}
            onRetry={() => loadRates(true)}
          />
        ) : (
          <>
            {error && ratesMap && (
              <div
                role="alert"
                className="flex items-center gap-2 p-2.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-expense-subtle)] border border-[var(--cl-expense-border)] text-xs text-[var(--cl-expense)]"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>Refresh failed: {error}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="fx-amount-input"
                  className="text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  Amount
                </label>
                {isInvalidAmount && (
                  <span className="text-[11px] text-[var(--cl-expense)] font-medium flex items-center gap-1">
                    <AlertCircle className="w-3 h-3" /> Enter a non-negative amount
                  </span>
                )}
              </div>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-mono font-semibold text-[var(--cl-text-muted)]">
                  {CURRENCY_BY_CODE[fromCurrency]?.symbol || fromCurrency}
                </span>
                <input
                  id="fx-amount-input"
                  data-testid="fx-amount-input"
                  type="number"
                  min="0"
                  step="any"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  className={`w-full pl-11 pr-3.5 py-2.5 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border text-sm font-mono font-semibold text-[var(--cl-text)] focus:outline-none focus:ring-2 transition-colors ${
                    isInvalidAmount
                      ? 'border-[var(--cl-expense)] focus:ring-[var(--cl-expense)]/25'
                      : 'border-[var(--cl-border)] focus:border-[var(--cl-primary)] focus:ring-[var(--cl-primary)]/20'
                  }`}
                />
              </div>

              <div className="flex items-center gap-1.5 flex-wrap pt-1">
                {[100, 500, 1000, 5000, 10000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setAmount(String(preset))}
                    className={`px-2.5 py-1 rounded-[var(--cl-radius-sm)] text-[11px] font-mono font-medium border transition-colors cursor-pointer ${
                      numAmount === preset
                        ? 'bg-[var(--cl-primary-subtle)] border-[var(--cl-primary-border)] text-[var(--cl-primary)]'
                        : 'bg-[var(--cl-surface-2)] border-[var(--cl-border)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)]'
                    }`}
                  >
                    {preset.toLocaleString()}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
              <div className="space-y-1">
                <label
                  htmlFor="fx-from-currency"
                  className="text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  From
                </label>
                <select
                  id="fx-from-currency"
                  data-testid="fx-from-currency"
                  value={fromCurrency}
                  onChange={(e) => setFromCurrency(e.target.value)}
                  className="w-full px-3 py-2 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-xs font-medium text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)] cursor-pointer"
                >
                  {CURRENCY_CATALOG.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} ({c.symbol}) — {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={handleSwap}
                data-testid="fx-swap-button"
                aria-label="Swap source and target currencies"
                className="p-2 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface-2)] hover:bg-[var(--cl-surface-hover)] border border-[var(--cl-border)] text-[var(--cl-text-secondary)] hover:text-[var(--cl-text)] transition-colors cursor-pointer"
              >
                <ArrowRightLeft className="w-4 h-4" />
              </button>

              <div className="space-y-1">
                <label
                  htmlFor="fx-to-currency"
                  className="text-xs font-medium text-[var(--cl-text-secondary)]"
                >
                  To
                </label>
                <select
                  id="fx-to-currency"
                  data-testid="fx-to-currency"
                  value={toCurrency}
                  onChange={(e) => setToCurrency(e.target.value)}
                  className="w-full px-3 py-2 rounded-[var(--cl-radius-md)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border)] text-xs font-medium text-[var(--cl-text)] focus:outline-none focus:border-[var(--cl-primary)] cursor-pointer"
                >
                  {CURRENCY_CATALOG.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} ({c.symbol}) — {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div
              className="p-4 rounded-[var(--cl-radius-lg)] bg-[var(--cl-bg-elevated)] border border-[var(--cl-border-strong)] space-y-2"
              data-testid="fx-conversion-result"
            >
              <div className="flex items-center justify-between text-[11px] text-[var(--cl-text-muted)]">
                <span className="font-medium uppercase tracking-wider">Converted Estimate</span>
                {conversionRate !== null && (
                  <span className="font-mono text-[var(--cl-text-secondary)]">
                    1 {fromCurrency} = {conversionRate.toFixed(4)} {toCurrency}
                  </span>
                )}
              </div>

              <div className="flex items-baseline justify-between gap-2 pt-0.5">
                <div className="text-2xl font-bold font-mono text-[var(--cl-text)] tracking-tight tabular-nums">
                  {isLoading && !ratesMap && !isSameCurrency ? (
                    <span className="text-sm text-[var(--cl-text-muted)]">Loading rates...</span>
                  ) : isInvalidAmount || convertedAmount === null ? (
                    <span className="text-[var(--cl-text-muted)]">—</span>
                  ) : (
                    <>
                      {CURRENCY_BY_CODE[toCurrency]?.symbol}
                      {CURRENCY_BY_CODE[toCurrency]?.symbol === 'CHF' ? ' ' : ''}
                      {formatFxNumber(convertedAmount, toCurrency)}{' '}
                      <span className="text-sm font-semibold text-[var(--cl-primary)]">
                        {toCurrency}
                      </span>
                    </>
                  )}
                </div>

                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleCopy}
                  disabled={isInvalidAmount || convertedAmount === null}
                  data-testid="fx-copy-button"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-[var(--cl-primary)]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </Button>
              </div>

              {inverseRate !== null && !isSameCurrency && (
                <p className="text-[11px] font-mono text-[var(--cl-text-muted)]">
                  Inverse: 1 {toCurrency} = {inverseRate.toFixed(4)} {fromCurrency}
                </p>
              )}
            </div>

            <div className="flex items-start gap-2.5 p-3 rounded-[var(--cl-radius-md)] bg-[var(--cl-surface-2)] border border-[var(--cl-border)] text-[11px] text-[var(--cl-text-secondary)]">
              <Info className="w-3.5 h-3.5 text-[var(--cl-primary)] shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p>
                  Provider: <span className="font-medium text-[var(--cl-text)]">{provider || 'Verified FX feed'}</span>
                  {expiresAt && !isSameCurrency
                    ? ` · Cache expires ${formatTimestamp(expiresAt)}`
                    : ''}
                </p>
                <p className="text-[var(--cl-text-muted)]">
                  Reference estimate only. Original transaction amounts and rates are stored
                  separately when recording foreign-currency entries.
                </p>
              </div>
            </div>
          </>
        )}
      </div>
    </ModalDialog>
  );
};
