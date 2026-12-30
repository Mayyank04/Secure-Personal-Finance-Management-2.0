import { getDatabaseAdapter } from './db/index.js';
import type { ExchangeRateRecord } from './types.js';

export interface CurrencyMetadata {
  code: string;
  symbol: string;
  name: string;
  decimals: number;
  locale: string;
}

export const SUPPORTED_CURRENCIES: Readonly<Record<string, CurrencyMetadata>> = {
  USD: { code: 'USD', symbol: '$', name: 'US Dollar', decimals: 2, locale: 'en-US' },
  INR: { code: 'INR', symbol: '₹', name: 'Indian Rupee', decimals: 2, locale: 'en-IN' },
  EUR: { code: 'EUR', symbol: '€', name: 'Euro', decimals: 2, locale: 'en-IE' },
  GBP: { code: 'GBP', symbol: '£', name: 'British Pound', decimals: 2, locale: 'en-GB' },
  JPY: { code: 'JPY', symbol: '¥', name: 'Japanese Yen', decimals: 0, locale: 'ja-JP' },
  CAD: { code: 'CAD', symbol: 'C$', name: 'Canadian Dollar', decimals: 2, locale: 'en-CA' },
  AUD: { code: 'AUD', symbol: 'A$', name: 'Australian Dollar', decimals: 2, locale: 'en-AU' },
  SGD: { code: 'SGD', symbol: 'S$', name: 'Singapore Dollar', decimals: 2, locale: 'en-SG' },
  AED: { code: 'AED', symbol: 'د.إ', name: 'UAE Dirham', decimals: 2, locale: 'en-AE' },
  CHF: { code: 'CHF', symbol: 'CHF', name: 'Swiss Franc', decimals: 2, locale: 'de-CH' },
  CNY: { code: 'CNY', symbol: '¥', name: 'Chinese Yuan', decimals: 2, locale: 'zh-CN' },
};

export const SUPPORTED_CURRENCY_CODES = Object.keys(SUPPORTED_CURRENCIES);

export type ExchangeRateSource = 'LIVE' | 'PERSISTED_CACHE' | 'STALE_CACHE' | 'IDENTITY';

export interface ExchangeRatesData {
  base: string;
  rates: Record<string, number>;
  timestamp: string;
  fetchedAt: string;
  expiresAt: string;
  source: ExchangeRateSource;
  isStale: boolean;
  staleAgeSeconds: number;
  staleWarning?: string;
  provider: string;
  providerUrl: string;
  attribution: string;
  supportedCurrencies: CurrencyMetadata[];
}

export interface ConversionResult {
  from: string;
  to: string;
  amount: number;
  convertedAmount: number;
  rate: number;
  inverseRate: number;
  decimals: number;
  timestamp: string;
  fetchedAt: string;
  expiresAt: string;
  source: ExchangeRateSource;
  isStale: boolean;
  staleAgeSeconds: number;
  staleWarning?: string;
  provider: string;
  providerUrl: string;
  attribution: string;
  formattedResult: string;
}

export class CurrencyServiceError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'CurrencyServiceError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

interface ProviderDefinition {
  name: string;
  url: string;
  attribution: string;
  parseRates: (payload: unknown) => Record<string, number> | null;
}

const DOCUMENTED_FX_PROVIDERS: ReadonlyArray<ProviderDefinition> = [
  {
    name: 'ExchangeRate-API Open Access',
    url: 'https://open.er-api.com/v6/latest/USD',
    attribution: 'Rates by ExchangeRate-API (Open Access)',
    parseRates: (payload: unknown) => {
      if (!payload || typeof payload !== 'object') return null;
      const obj = payload as Record<string, unknown>;
      if (obj.result && obj.result !== 'success') return null;
      if (!obj.rates || typeof obj.rates !== 'object') return null;
      return obj.rates as Record<string, number>;
    },
  },
  {
    name: 'Frankfurter (European Central Bank)',
    url: 'https://api.frankfurter.dev/v1/latest?base=USD',
    attribution: 'European Central Bank reference rates via Frankfurter',
    parseRates: (payload: unknown) => {
      if (!payload || typeof payload !== 'object') return null;
      const obj = payload as Record<string, unknown>;
      if (!obj.rates || typeof obj.rates !== 'object') return null;
      return obj.rates as Record<string, number>;
    },
  },
];

interface CachedUsdSnapshot {
  rates: Record<string, number>;
  provider: string;
  providerUrl: string;
  attribution: string;
  fetchedAt: string;
  expiresAt: string;
}

const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000; // 60 minutes
const DEFAULT_PROVIDER_TIMEOUT_MS = 3500;
const MAX_SAFE_FX_AMOUNT = 999_999_999_999.99;

export type FetchLike = (
  input: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> }
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface CurrencyServiceOptions {
  cacheTtlMs?: number;
  providerTimeoutMs?: number;
  fetchFn?: FetchLike;
  nowFn?: () => number;
  useDatabaseCache?: boolean;
}

/**
 * Exact decimal half-up rounding respecting currency minor-unit decimals (e.g., 0 for JPY, 2 for USD/INR/EUR).
 */
export function roundForCurrency(value: number, currencyCode: string): number {
  if (!Number.isFinite(value)) {
    throw new CurrencyServiceError('INVALID_AMOUNT', 400, 'Amount must be a finite number.');
  }
  const meta = SUPPORTED_CURRENCIES[currencyCode.toUpperCase()];
  const decimals = meta ? meta.decimals : 2;
  const fixed = value.toFixed(decimals + 4);
  const negative = fixed.startsWith('-');
  const unsigned = fixed.replace(/^-/, '');
  const [wholePart, fracPart = ''] = unsigned.split('.');

  const keepDigits = decimals > 0 ? fracPart.slice(0, decimals).padEnd(decimals, '0') : '';
  const nextDigit = parseInt(fracPart.charAt(decimals) || '0', 10);
  const scale = Math.pow(10, decimals);
  const scaledInt =
    parseInt(wholePart, 10) * scale +
    (decimals > 0 ? parseInt(keepDigits, 10) : 0) +
    (nextDigit >= 5 ? 1 : 0);

  const signed = negative ? -scaledInt : scaledInt;
  const result = signed / scale;
  return result === 0 ? 0 : Number(result.toFixed(decimals));
}

export function roundRate(value: number, decimals: number = 6): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function formatCurrencyAmount(amount: number, currencyCode: string): string {
  const code = currencyCode.toUpperCase();
  const meta = SUPPORTED_CURRENCIES[code];
  const decimals = meta ? meta.decimals : 2;
  const rounded = roundForCurrency(amount, code);
  const symbol = meta ? meta.symbol : `${code} `;
  const formattedNum = Math.abs(rounded).toLocaleString(meta?.locale || 'en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  const sign = rounded < 0 ? '-' : '';
  const spacer = symbol === 'CHF' ? ' ' : '';
  return `${sign}${symbol}${spacer}${formattedNum} ${code}`;
}

export function isSupportedCurrency(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(SUPPORTED_CURRENCIES, code.toUpperCase().trim());
}

export function assertSupportedCurrency(code: string, role: string = 'currency'): string {
  const normalized = String(code || '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized) || !isSupportedCurrency(normalized)) {
    throw new CurrencyServiceError(
      'UNSUPPORTED_CURRENCY',
      400,
      `Unsupported ${role} code "${String(code || '').trim()}". Supported ISO-4217 currencies: ${SUPPORTED_CURRENCY_CODES.join(', ')}.`
    );
  }
  return normalized;
}

export class CurrencyService {
  private memoryCache: CachedUsdSnapshot | null = null;
  private cacheTtlMs: number;
  private providerTimeoutMs: number;
  private fetchFn: FetchLike;
  private nowFn: () => number;
  private useDatabaseCache: boolean;

  constructor(options?: CurrencyServiceOptions) {
    this.cacheTtlMs = options?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.providerTimeoutMs = options?.providerTimeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
    this.fetchFn = options?.fetchFn ?? ((url, init) => fetch(url, init));
    this.nowFn = options?.nowFn ?? (() => Date.now());
    this.useDatabaseCache = options?.useDatabaseCache ?? true;
  }

  public configureForTesting(overrides: Partial<CurrencyServiceOptions>): void {
    if (overrides.cacheTtlMs !== undefined) this.cacheTtlMs = overrides.cacheTtlMs;
    if (overrides.providerTimeoutMs !== undefined)
      this.providerTimeoutMs = overrides.providerTimeoutMs;
    if (overrides.fetchFn !== undefined) this.fetchFn = overrides.fetchFn;
    if (overrides.nowFn !== undefined) this.nowFn = overrides.nowFn;
    if (overrides.useDatabaseCache !== undefined)
      this.useDatabaseCache = overrides.useDatabaseCache;
  }

  public resetToDefaults(): void {
    this.memoryCache = null;
    this.cacheTtlMs = DEFAULT_CACHE_TTL_MS;
    this.providerTimeoutMs = DEFAULT_PROVIDER_TIMEOUT_MS;
    this.fetchFn = (url, init) => fetch(url, init);
    this.nowFn = () => Date.now();
    this.useDatabaseCache = true;
  }

  public clearMemoryCache(): void {
    this.memoryCache = null;
  }

  private async readPersistedUsdSnapshot(): Promise<CachedUsdSnapshot | null> {
    if (!this.useDatabaseCache) return null;
    try {
      const adapter = getDatabaseAdapter();
      if (!adapter.isInitialized()) return null;
      const rows = await adapter.getExchangeRates('USD');
      if (!rows || rows.length === 0) return null;

      const rates: Record<string, number> = { USD: 1.0 };
      let latestFetchedAt = rows[0].fetchedAt;
      let latestExpiresAt = rows[0].expiresAt;
      const provider = rows[0].provider;
      const providerUrl = rows[0].providerUrl || '';

      for (const row of rows) {
        if (isSupportedCurrency(row.targetCurrency) && Number.isFinite(row.rate) && row.rate > 0) {
          rates[row.targetCurrency.toUpperCase()] = row.rate;
          if (row.fetchedAt > latestFetchedAt) latestFetchedAt = row.fetchedAt;
          if (row.expiresAt > latestExpiresAt) latestExpiresAt = row.expiresAt;
        }
      }

      if (Object.keys(rates).length < 2) return null;
      return {
        rates,
        provider,
        providerUrl,
        attribution: `Verified rates from ${provider}`,
        fetchedAt: latestFetchedAt,
        expiresAt: latestExpiresAt,
      };
    } catch {
      return null;
    }
  }

  private async persistUsdSnapshot(snapshot: CachedUsdSnapshot): Promise<void> {
    if (!this.useDatabaseCache) return;
    try {
      const adapter = getDatabaseAdapter();
      if (!adapter.isInitialized()) return;
      const records: ExchangeRateRecord[] = Object.entries(snapshot.rates)
        .filter(([code, rate]) => isSupportedCurrency(code) && Number.isFinite(rate) && rate > 0)
        .map(([targetCurrency, rate]) => ({
          baseCurrency: 'USD',
          targetCurrency,
          rate,
          provider: snapshot.provider,
          providerUrl: snapshot.providerUrl,
          fetchedAt: snapshot.fetchedAt,
          expiresAt: snapshot.expiresAt,
        }));
      await adapter.saveExchangeRatesBatch(records);
    } catch {
      // Non-fatal if DB cache write fails; live response still served honestly
    }
  }

  private async fetchLiveUsdSnapshot(): Promise<CachedUsdSnapshot | null> {
    const nowMs = this.nowFn();
    const fetchedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + this.cacheTtlMs).toISOString();

    for (const provider of DOCUMENTED_FX_PROVIDERS) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.providerTimeoutMs);
      try {
        const res = await this.fetchFn(provider.url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        clearTimeout(timeoutId);
        if (!res.ok) continue;

        const payload = await res.json();
        const rawRates = provider.parseRates(payload);
        if (!rawRates) continue;

        const filteredRates: Record<string, number> = { USD: 1.0 };
        for (const code of SUPPORTED_CURRENCY_CODES) {
          if (code === 'USD') continue;
          const val = Number(rawRates[code]);
          if (Number.isFinite(val) && val > 0) {
            filteredRates[code] = roundRate(val, 6);
          }
        }

        if (Object.keys(filteredRates).length >= 4) {
          return {
            rates: filteredRates,
            provider: provider.name,
            providerUrl: provider.url,
            attribution: provider.attribution,
            fetchedAt,
            expiresAt,
          };
        }
      } catch {
        clearTimeout(timeoutId);
      }
    }

    return null;
  }

  private rebaseSnapshot(
    snapshot: CachedUsdSnapshot,
    baseCurrency: string,
    source: ExchangeRateSource,
    isStale: boolean,
    nowMs: number
  ): ExchangeRatesData {
    const baseRateInUsd = snapshot.rates[baseCurrency];
    if (!baseRateInUsd || baseRateInUsd <= 0) {
      throw new CurrencyServiceError(
        'FX_PAIR_UNAVAILABLE',
        503,
        `Exchange rate for base currency "${baseCurrency}" is not available from provider "${snapshot.provider}".`
      );
    }

    const rebasedRates: Record<string, number> = {};
    for (const [curr, rateInUsd] of Object.entries(snapshot.rates)) {
      if (curr === baseCurrency) {
        rebasedRates[curr] = 1;
      } else {
        rebasedRates[curr] = roundRate(rateInUsd / baseRateInUsd, 6);
      }
    }

    const expiresMs = Date.parse(snapshot.expiresAt);
    const staleAgeSeconds =
      isStale && Number.isFinite(expiresMs) ? Math.max(0, Math.floor((nowMs - expiresMs) / 1000)) : 0;

    return {
      base: baseCurrency,
      rates: rebasedRates,
      timestamp: snapshot.fetchedAt,
      fetchedAt: snapshot.fetchedAt,
      expiresAt: snapshot.expiresAt,
      source,
      isStale,
      staleAgeSeconds,
      staleWarning: isStale
        ? 'Live exchange-rate providers are temporarily unreachable. Showing last verified cached rates.'
        : undefined,
      provider: snapshot.provider,
      providerUrl: snapshot.providerUrl,
      attribution: snapshot.attribution,
      supportedCurrencies: Object.values(SUPPORTED_CURRENCIES),
    };
  }

  public async getRates(
    base: string = 'USD',
    options?: { forceRefresh?: boolean }
  ): Promise<ExchangeRatesData> {
    const normalizedBase = assertSupportedCurrency(base, 'base currency');
    const nowMs = this.nowFn();
    const forceRefresh = Boolean(options?.forceRefresh);

    // 1. Fresh in-memory cache
    if (
      !forceRefresh &&
      this.memoryCache &&
      nowMs < Date.parse(this.memoryCache.expiresAt) &&
      this.memoryCache.rates[normalizedBase]
    ) {
      return this.rebaseSnapshot(this.memoryCache, normalizedBase, 'PERSISTED_CACHE', false, nowMs);
    }

    // 2. Fresh persisted DB cache
    const persisted = await this.readPersistedUsdSnapshot();
    if (
      !forceRefresh &&
      persisted &&
      nowMs < Date.parse(persisted.expiresAt) &&
      persisted.rates[normalizedBase]
    ) {
      this.memoryCache = persisted;
      return this.rebaseSnapshot(persisted, normalizedBase, 'PERSISTED_CACHE', false, nowMs);
    }

    // 3. Fetch live rates from documented provider
    const live = await this.fetchLiveUsdSnapshot();
    if (live) {
      this.memoryCache = live;
      await this.persistUsdSnapshot(live);
      return this.rebaseSnapshot(live, normalizedBase, 'LIVE', false, nowMs);
    }

    // 4. Fallback ONLY to verified expired cache (explicitly marked stale; NEVER invent rates)
    const fallbackSnapshot = persisted || this.memoryCache;
    if (fallbackSnapshot && fallbackSnapshot.rates[normalizedBase]) {
      this.memoryCache = fallbackSnapshot;
      return this.rebaseSnapshot(fallbackSnapshot, normalizedBase, 'STALE_CACHE', true, nowMs);
    }

    // 5. No live provider & no verified cached rates -> honest 503 unavailable
    throw new CurrencyServiceError(
      'FX_PROVIDER_UNAVAILABLE',
      503,
      'Live exchange-rate providers are temporarily unavailable and no verified cached rates are stored. Please try again shortly.'
    );
  }

  public async convert(
    amountInput: number | string,
    fromCurrency: string,
    toCurrency: string,
    options?: { forceRefresh?: boolean }
  ): Promise<ConversionResult> {
    const from = assertSupportedCurrency(fromCurrency || '', 'source currency');
    const to = assertSupportedCurrency(toCurrency || '', 'target currency');

    const numAmount =
      typeof amountInput === 'string'
        ? amountInput.trim() === ''
          ? NaN
          : Number(amountInput.trim())
        : amountInput;

    if (typeof numAmount !== 'number' || !Number.isFinite(numAmount)) {
      throw new CurrencyServiceError(
        'INVALID_AMOUNT',
        400,
        'Invalid amount: Please provide a valid finite numeric value.'
      );
    }
    if (numAmount < 0) {
      throw new CurrencyServiceError('INVALID_AMOUNT', 400, 'Amount cannot be negative.');
    }
    if (numAmount > MAX_SAFE_FX_AMOUNT) {
      throw new CurrencyServiceError(
        'INVALID_AMOUNT',
        400,
        'Amount exceeds maximum supported conversion range.'
      );
    }

    const toMeta = SUPPORTED_CURRENCIES[to];

    if (from === to) {
      const nowIso = new Date(this.nowFn()).toISOString();
      const rounded = roundForCurrency(numAmount, to);
      return {
        from,
        to,
        amount: roundForCurrency(numAmount, from),
        convertedAmount: rounded,
        rate: 1.0,
        inverseRate: 1.0,
        decimals: toMeta.decimals,
        timestamp: nowIso,
        fetchedAt: nowIso,
        expiresAt: nowIso,
        source: 'IDENTITY',
        isStale: false,
        staleAgeSeconds: 0,
        provider: 'Identity (Same Currency)',
        providerUrl: '',
        attribution: 'Exact 1:1 same-currency conversion',
        formattedResult: formatCurrencyAmount(rounded, to),
      };
    }

    const ratesData = await this.getRates('USD', options);
    const fromRateToUsd = ratesData.rates[from];
    const toRateToUsd = ratesData.rates[to];

    if (!fromRateToUsd || !toRateToUsd) {
      throw new CurrencyServiceError(
        'FX_PAIR_UNAVAILABLE',
        503,
        `Exchange rate pair ${from}/${to} is not currently available from provider "${ratesData.provider}".`
      );
    }

    const conversionFactor = toRateToUsd / fromRateToUsd;
    const inverseFactor = fromRateToUsd / toRateToUsd;
    const convertedAmount = roundForCurrency(numAmount * conversionFactor, to);
    const effectiveRate = roundRate(conversionFactor, 6);
    const inverseRate = roundRate(inverseFactor, 6);

    return {
      from,
      to,
      amount: roundForCurrency(numAmount, from),
      convertedAmount,
      rate: effectiveRate,
      inverseRate,
      decimals: toMeta.decimals,
      timestamp: ratesData.timestamp,
      fetchedAt: ratesData.fetchedAt,
      expiresAt: ratesData.expiresAt,
      source: ratesData.source,
      isStale: ratesData.isStale,
      staleAgeSeconds: ratesData.staleAgeSeconds,
      staleWarning: ratesData.staleWarning,
      provider: ratesData.provider,
      providerUrl: ratesData.providerUrl,
      attribution: ratesData.attribution,
      formattedResult: formatCurrencyAmount(convertedAmount, to),
    };
  }
}

export const currencyService = new CurrencyService();
