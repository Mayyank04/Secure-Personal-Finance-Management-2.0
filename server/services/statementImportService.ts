import crypto from 'crypto';
import { cleanTransactionDescription, predictTransactionCategory } from '../ai_ml.js';
import { fromMinorUnits, toMinorUnits } from '../core/money.js';
import type { PaymentMethod, Transaction, TransactionCategory } from '../types.js';

export const MAX_STATEMENT_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_STATEMENT_ROWS = 2500;
export const SUPPORTED_STATEMENT_EXTENSIONS = ['.csv', '.tsv', '.txt'] as const;

export type StatementDateFormat = 'AUTO' | 'YMD' | 'MDY' | 'DMY';

export interface StatementColumnMapping {
  dateColumn: string;
  descriptionColumn: string;
  amountColumn?: string;
  debitColumn?: string;
  creditColumn?: string;
  typeColumn?: string;
  categoryColumn?: string;
  methodColumn?: string;
  currencyColumn?: string;
}

export interface StatementRowError {
  rowIndex: number;
  reason: string;
  rawDate?: string;
  rawDescription?: string;
  rawAmount?: string;
}

export interface ParsedStatementRow {
  rowIndex: number;
  rawDate: string;
  parsedDate: string;
  rawDescription: string;
  cleanDescription: string;
  rawAmount: string;
  parsedAmount: number;
  type: 'INCOME' | 'EXPENSE';
  detectedCurrency?: string;
  predictedCategory: TransactionCategory;
  aiConfidence: number;
  paymentMethod: PaymentMethod;
  merchant: string;
  fingerprint: string;
  isDuplicate: boolean;
  isIntraFileDuplicate: boolean;
  duplicateReason?: string;
  isValid: boolean;
  validationError?: string;
}

export interface StatementPreviewResult {
  fileName: string;
  fileHash: string;
  encoding: string;
  delimiter: string;
  detectedHeaders: string[];
  mapping: StatementColumnMapping;
  detectedDateFormat: Exclude<StatementDateFormat, 'AUTO'>;
  detectedCurrency: string | null;
  currencyMismatchWarning: string | null;
  totalRows: number;
  truncatedRowCount: number;
  summary: {
    totalRows: number;
    validCount: number;
    invalidCount: number;
    duplicateCount: number;
    intraFileDuplicateCount: number;
  };
  errors: StatementRowError[];
  previewRows: ParsedStatementRow[];
  localProcessingNotice: string;
}

export const LOCAL_PROCESSING_NOTICE =
  'Bank statements are parsed locally by CipherLedger and are never uploaded to external third-party services.';

const VALID_CATEGORIES = new Set<TransactionCategory>([
  'Food',
  'Groceries',
  'Transport',
  'Shopping',
  'Entertainment',
  'Bills',
  'Utilities',
  'Healthcare',
  'Education',
  'Travel',
  'Subscriptions',
  'Rent',
  'Insurance',
  'Investment',
  'Salary',
  'Freelance',
  'Other',
]);

const VALID_METHODS = new Set<PaymentMethod>([
  'Credit Card',
  'Debit Card',
  'UPI / Instant Transfer',
  'Bank Transfer',
  'Cash',
  'Net Banking',
]);

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;

/**
 * OWASP CSV / Spreadsheet Formula Injection Prevention + RFC 4180 cell serializer.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return String(value);
  }

  let str = String(value).replace(/\0/g, '');
  const trimmedStart = str.trimStart();
  const needsNeutralization =
    FORMULA_TRIGGER_RE.test(str) ||
    (trimmedStart.length > 0 && FORMULA_TRIGGER_RE.test(trimmedStart));

  if (needsNeutralization) {
    str = `'${str}`;
  }

  const mustQuote =
    needsNeutralization ||
    str.includes(',') ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r');

  if (!mustQuote) return str;
  return `"${str.replace(/"/g, '""')}"`;
}

export function serializeCsv(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(',');
  const dataLines = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(','));
  return [headerLine, ...dataLines].join('\r\n');
}

export function validateAndDecodeStatementInput(input: {
  csvContent?: unknown;
  fileBase64?: unknown;
  fileName?: unknown;
}):
  | { ok: true; text: string; fileName: string; fileHash: string; encoding: string }
  | { ok: false; statusCode: number; code: string; error: string } {
  const rawName =
    typeof input.fileName === 'string' && input.fileName.trim()
      ? input.fileName.trim().replace(/[\\/]/g, '_').slice(0, 180)
      : 'statement.csv';

  const dotIdx = rawName.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = rawName.slice(dotIdx).toLowerCase();
    if (!(SUPPORTED_STATEMENT_EXTENSIONS as readonly string[]).includes(ext)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'UNSUPPORTED_FILE_FORMAT',
        error: `Unsupported file format "${ext}". Supported statement formats are ${SUPPORTED_STATEMENT_EXTENSIONS.join(', ')}.`,
      };
    }
  }

  let text: string;
  let encoding = 'utf-8';

  if (typeof input.fileBase64 === 'string' && input.fileBase64.trim().length > 0) {
    const buf = Buffer.from(input.fileBase64, 'base64');
    const byteLength = buf.byteLength;
    if (byteLength === 0) {
      return {
        ok: false,
        statusCode: 400,
        code: 'EMPTY_STATEMENT',
        error: 'Uploaded statement file is empty.',
      };
    }
    if (byteLength > MAX_STATEMENT_BYTES) {
      return {
        ok: false,
        statusCode: 413,
        code: 'FILE_TOO_LARGE',
        error: `Statement file exceeds the maximum allowed size of ${Math.round(MAX_STATEMENT_BYTES / (1024 * 1024))} MB.`,
      };
    }

    // Detect binary magic signatures (PDF, ZIP/XLSX, PNG, JPEG, ELF, MZ)
    if (
      buf.slice(0, 4).toString('ascii') === '%PDF' ||
      (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) ||
      (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) ||
      (buf[0] === 0xff && buf[1] === 0xd8) ||
      (buf[0] === 0x4d && buf[1] === 0x5a)
    ) {
      return {
        ok: false,
        statusCode: 400,
        code: 'UNSUPPORTED_FILE_FORMAT',
        error:
          'Binary files (PDF, Excel XLSX, images, executables) are not supported. Export a UTF-8 CSV or TSV bank statement instead.',
      };
    }

    // BOM / encoding detection: UTF-8 BOM, UTF-16LE, UTF-16BE, or UTF-8 with Latin-1 fallback
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      encoding = 'utf-8-bom';
      text = buf.slice(3).toString('utf8');
    } else if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      encoding = 'utf-16le';
      text = buf.slice(2).toString('utf16le');
    } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
      encoding = 'utf-16be';
      const swapped = Buffer.from(buf.slice(2));
      for (let i = 0; i + 1 < swapped.length; i += 2) {
        const tmp = swapped[i];
        swapped[i] = swapped[i + 1];
        swapped[i + 1] = tmp;
      }
      text = swapped.toString('utf16le');
    } else {
      // Check for embedded NUL bytes (binary corruption)
      if (buf.includes(0x00)) {
        return {
          ok: false,
          statusCode: 400,
          code: 'MALFORMED_FILE',
          error: 'File contains binary NUL bytes and cannot be parsed as a text statement.',
        };
      }
      const utf8 = buf.toString('utf8');
      if (utf8.includes('\uFFFD')) {
        encoding = 'latin1';
        text = buf.toString('latin1');
      } else {
        encoding = 'utf-8';
        text = utf8;
      }
    }
  } else if (typeof input.csvContent === 'string') {
    const byteLength = Buffer.byteLength(input.csvContent, 'utf8');
    if (byteLength === 0 || input.csvContent.trim().length === 0) {
      return {
        ok: false,
        statusCode: 400,
        code: 'EMPTY_STATEMENT',
        error: 'Please provide CSV statement content to analyze.',
      };
    }
    if (byteLength > MAX_STATEMENT_BYTES) {
      return {
        ok: false,
        statusCode: 413,
        code: 'FILE_TOO_LARGE',
        error: `Statement content exceeds the maximum allowed size of ${Math.round(MAX_STATEMENT_BYTES / (1024 * 1024))} MB.`,
      };
    }
    if (input.csvContent.includes('\0')) {
      return {
        ok: false,
        statusCode: 400,
        code: 'MALFORMED_FILE',
        error: 'Statement content contains invalid binary NUL bytes.',
      };
    }
    text = input.csvContent;
    if (text.charCodeAt(0) === 0xfeff) {
      encoding = 'utf-8-bom';
      text = text.slice(1);
    }
  } else {
    return {
      ok: false,
      statusCode: 400,
      code: 'EMPTY_STATEMENT',
      error: 'Please provide CSV content or a base64-encoded CSV file.',
    };
  }

  const fileHash = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
  return { ok: true, text, fileName: rawName, fileHash, encoding };
}

export function detectDelimiter(headerLine: string): string {
  const candidates = [',', ';', '\t', '|'];
  let best = ',';
  let bestCount = 0;

  for (const delim of candidates) {
    let inQuotes = false;
    let count = 0;
    for (let i = 0; i < headerLine.length; i++) {
      const ch = headerLine[i];
      if (ch === '"') {
        if (inQuotes && headerLine[i + 1] === '"') {
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delim && !inQuotes) {
        count++;
      }
    }
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

/**
 * Full RFC 4180 delimited text parser supporting escaped quotes (""),
 * apostrophes inside descriptions (e.g. McDonald's), and multiline quoted cells.
 */
export function parseDelimitedDocument(
  text: string,
  delimiter: string
): { rows: string[][]; unterminatedQuote: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((c) => c.length > 0)) {
      rows.push(row);
    }
  }

  return { rows, unterminatedQuote: inQuotes };
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export function inferDateFormat(
  rawDates: string[],
  requested: StatementDateFormat = 'AUTO'
): Exclude<StatementDateFormat, 'AUTO'> {
  if (requested !== 'AUTO') return requested;

  let ymdVotes = 0;
  let dmyVotes = 0;
  let mdyVotes = 0;

  for (const raw of rawDates) {
    const cleaned = raw.trim().split(/[T ]/)[0];
    if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(cleaned)) {
      ymdVotes++;
      continue;
    }
    const m = cleaned.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a > 12 && b <= 12) dmyVotes++;
      else if (b > 12 && a <= 12) mdyVotes++;
    }
  }

  if (ymdVotes >= dmyVotes && ymdVotes >= mdyVotes && ymdVotes > 0) return 'YMD';
  if (mdyVotes > dmyVotes) return 'MDY';
  return 'DMY';
}

export function normalizeStatementDate(
  raw: string,
  dateFormat: Exclude<StatementDateFormat, 'AUTO'>
): { ok: true; isoDate: string } | { ok: false; error: string } {
  const cleaned = String(raw || '').trim();
  if (!cleaned) {
    return { ok: false, error: 'Missing transaction date' };
  }

  // Strip trailing time component if ISO-like ("2026-03-01 14:30:00" or "2026-03-01T14:30:00Z")
  const isoMatch = cleaned.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (!isValidCalendarDate(y, m, d)) {
      return { ok: false, error: `Invalid calendar date "${cleaned}"` };
    }
    return {
      ok: true,
      isoDate: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    };
  }

  // DD-Mon-YYYY or DD Mon YYYY (e.g., 05-Mar-2026, 5 Mar 2026)
  const dMonY = cleaned.match(/^(\d{1,2})[\s/-]+([A-Za-z]{3,9})[\s,/-]+(\d{2,4})$/);
  if (dMonY) {
    const d = Number(dMonY[1]);
    const m = MONTH_NAMES[dMonY[2].toLowerCase()];
    const rawY = Number(dMonY[3]);
    const y = rawY < 100 ? 2000 + rawY : rawY;
    if (!m || !isValidCalendarDate(y, m, d)) {
      return { ok: false, error: `Invalid date "${cleaned}"` };
    }
    return {
      ok: true,
      isoDate: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    };
  }

  // Mon DD, YYYY (e.g., Mar 05, 2026)
  const monDY = cleaned.match(/^([A-Za-z]{3,9})[\s.-]+(\d{1,2}),?[\s-]+(\d{2,4})$/);
  if (monDY) {
    const m = MONTH_NAMES[monDY[1].toLowerCase()];
    const d = Number(monDY[2]);
    const rawY = Number(monDY[3]);
    const y = rawY < 100 ? 2000 + rawY : rawY;
    if (!m || !isValidCalendarDate(y, m, d)) {
      return { ok: false, error: `Invalid date "${cleaned}"` };
    }
    return {
      ok: true,
      isoDate: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    };
  }

  // Slash/dash/dot numeric date DD/MM/YYYY or MM/DD/YYYY
  const numeric = cleaned.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:\s.*)?$/);
  if (numeric) {
    const a = Number(numeric[1]);
    const b = Number(numeric[2]);
    const rawY = Number(numeric[3]);
    const y = rawY < 100 ? 2000 + rawY : rawY;

    const month = dateFormat === 'MDY' ? a : b;
    const day = dateFormat === 'MDY' ? b : a;

    if (!isValidCalendarDate(y, month, day)) {
      return {
        ok: false,
        error: `Invalid ${dateFormat} date "${cleaned}"`,
      };
    }
    return {
      ok: true,
      isoDate: `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    };
  }

  return { ok: false, error: `Unrecognized date format "${cleaned}"` };
}

const CURRENCY_SYMBOL_MAP: Array<{ pattern: RegExp; code: string }> = [
  { pattern: /(?:USD|\bUS\$|\$)/i, code: 'USD' },
  { pattern: /(?:INR|₹|\bRs\.?\b)/i, code: 'INR' },
  { pattern: /(?:EUR|€)/i, code: 'EUR' },
  { pattern: /(?:GBP|£)/i, code: 'GBP' },
  { pattern: /(?:JPY|¥)/i, code: 'JPY' },
  { pattern: /\bCAD\b/i, code: 'CAD' },
  { pattern: /\bAUD\b/i, code: 'AUD' },
  { pattern: /\bSGD\b/i, code: 'SGD' },
  { pattern: /\bCHF\b/i, code: 'CHF' },
];

export function detectCurrencyToken(raw: string): string | null {
  if (!raw) return null;
  for (const entry of CURRENCY_SYMBOL_MAP) {
    if (entry.pattern.test(raw)) return entry.code;
  }
  return null;
}

/**
 * Parses monetary strings including "$1,234.56", "(45.20)", "-₹2,400.00", "1.234,56 EUR".
 */
export function parseAmountAndCurrency(raw: string): {
  amount: number | null;
  isNegative: boolean;
  currency: string | null;
} {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { amount: null, isNegative: false, currency: null };

  const currency = detectCurrencyToken(trimmed);
  let isNegative = false;

  let work = trimmed;
  if (/^\(.*\)$/.test(work)) {
    isNegative = true;
    work = work.slice(1, -1).trim();
  }
  if (work.includes('-') || /\bDR\b/i.test(work)) {
    isNegative = true;
  }

  // Keep only digits, dots, commas
  const numericOnly = work.replace(/[^0-9.,]/g, '');
  if (!numericOnly) return { amount: null, isNegative, currency };

  // Detect European format like "1.234,56" or "42,50" (comma as decimal separator)
  let normalized = numericOnly;
  const lastComma = normalized.lastIndexOf(',');
  const lastDot = normalized.lastIndexOf('.');
  if (lastComma > lastDot && normalized.length - lastComma - 1 <= 2) {
    normalized = normalized.replace(/\./g, '').replace(',', '.');
  } else {
    normalized = normalized.replace(/,/g, '');
  }

  // Reject multiple dots remaining
  if ((normalized.match(/\./g) || []).length > 1) {
    return { amount: null, isNegative, currency };
  }

  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return { amount: null, isNegative, currency };
  }

  const minor = toMinorUnits(Math.abs(num));
  return {
    amount: fromMinorUnits(minor),
    isNegative,
    currency,
  };
}

export function normalizeColumnMapping(
  headers: string[],
  customMapping?: Record<string, unknown> | null
): StatementColumnMapping {
  const mapping: StatementColumnMapping = {
    dateColumn: '',
    descriptionColumn: '',
  };

  if (customMapping && typeof customMapping === 'object') {
    const pick = (keys: string[]) => {
      for (const k of keys) {
        const val = customMapping[k];
        if (typeof val === 'string' && val.trim()) {
          // Match header case-insensitively so legacy { date: 'date' } maps to 'Date'
          const exact = headers.find((h) => h === val.trim());
          if (exact) return exact;
          const ci = headers.find((h) => h.toLowerCase() === val.trim().toLowerCase());
          if (ci) return ci;
        }
      }
      return undefined;
    };

    mapping.dateColumn = pick(['dateColumn', 'date']) || '';
    mapping.descriptionColumn = pick(['descriptionColumn', 'description']) || '';
    mapping.amountColumn = pick(['amountColumn', 'amount']);
    mapping.debitColumn = pick(['debitColumn', 'debit']);
    mapping.creditColumn = pick(['creditColumn', 'credit']);
    mapping.typeColumn = pick(['typeColumn', 'type']);
    mapping.categoryColumn = pick(['categoryColumn', 'category']);
    mapping.methodColumn = pick(['methodColumn', 'method']);
    mapping.currencyColumn = pick(['currencyColumn', 'currency']);
  }

  // Auto-detect any unmapped fields from headers
  for (const h of headers) {
    const lower = h.toLowerCase().trim();
    if (
      !mapping.dateColumn &&
      (lower.includes('date') ||
        lower.includes('time') ||
        lower === 'txn_date' ||
        lower === 'posted')
    ) {
      mapping.dateColumn = h;
    } else if (
      !mapping.descriptionColumn &&
      (lower.includes('desc') ||
        lower.includes('particular') ||
        lower.includes('narration') ||
        lower.includes('memo') ||
        lower.includes('detail') ||
        lower === 'payee' ||
        lower === 'merchant')
    ) {
      mapping.descriptionColumn = h;
    } else if (
      !mapping.amountColumn &&
      (lower === 'amount' ||
        lower === 'amt' ||
        lower.startsWith('amount ') ||
        lower.includes('transaction amount') ||
        lower.includes('amount ('))
    ) {
      mapping.amountColumn = h;
    } else if (
      !mapping.debitColumn &&
      (lower.includes('debit') || lower.includes('withdrawal') || lower === 'dr')
    ) {
      mapping.debitColumn = h;
    } else if (
      !mapping.creditColumn &&
      (lower.includes('credit') || lower.includes('deposit') || lower === 'cr')
    ) {
      mapping.creditColumn = h;
    } else if (
      !mapping.typeColumn &&
      (lower === 'type' || lower.includes('txn_type') || lower === 'dr/cr')
    ) {
      mapping.typeColumn = h;
    } else if (!mapping.categoryColumn && (lower.includes('category') || lower.includes('tag'))) {
      mapping.categoryColumn = h;
    } else if (
      !mapping.methodColumn &&
      (lower.includes('method') || lower.includes('mode') || lower.includes('channel'))
    ) {
      mapping.methodColumn = h;
    } else if (!mapping.currencyColumn && (lower === 'currency' || lower === 'ccy')) {
      mapping.currencyColumn = h;
    }
  }

  return mapping;
}

export function computeTransactionFingerprint(input: {
  date: string;
  amount: number;
  type: 'INCOME' | 'EXPENSE';
  description: string;
}): string {
  const normDesc = String(input.description || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 48);
  const amountMinor = toMinorUnits(Math.abs(input.amount));
  return `${input.date}|${amountMinor}|${input.type}|${normDesc}`;
}

export function normalizeCategory(
  raw: string | undefined,
  fallback: TransactionCategory
): TransactionCategory {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  for (const cat of VALID_CATEGORIES) {
    if (cat.toLowerCase() === trimmed.toLowerCase()) return cat;
  }
  return fallback;
}

export function normalizePaymentMethod(
  raw: string | undefined,
  description: string
): PaymentMethod {
  if (raw) {
    const trimmed = raw.trim();
    for (const m of VALID_METHODS) {
      if (m.toLowerCase() === trimmed.toLowerCase()) return m;
    }
  }
  const descLower = description.toLowerCase();
  if (descLower.includes('upi') || descLower.includes('@')) return 'UPI / Instant Transfer';
  if (descLower.includes('credit card') || descLower.includes('cc ')) return 'Credit Card';
  if (descLower.includes('card') || descLower.includes('pos')) return 'Debit Card';
  if (descLower.includes('atm') || descLower.includes('cash')) return 'Cash';
  if (descLower.includes('net banking') || descLower.includes('netbanking')) return 'Net Banking';
  return 'Bank Transfer';
}

export function parseStatementPreview(input: {
  text: string;
  fileName: string;
  fileHash: string;
  encoding: string;
  customMapping?: Record<string, unknown> | null;
  dateFormat?: StatementDateFormat;
  existingTransactions: Transaction[];
  targetAccountCurrency?: string;
}):
  | { ok: true; preview: StatementPreviewResult }
  | { ok: false; statusCode: number; code: string; error: string; detectedHeaders?: string[] } {
  const firstLine = input.text.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  const delimiter = detectDelimiter(firstLine);
  const { rows, unterminatedQuote } = parseDelimitedDocument(input.text, delimiter);

  if (unterminatedQuote) {
    return {
      ok: false,
      statusCode: 400,
      code: 'MALFORMED_CSV_QUOTES',
      error:
        'Malformed CSV: an opening quote was never closed. Verify quoting in your statement file.',
    };
  }

  if (rows.length < 2) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INSUFFICIENT_ROWS',
      error: 'Statement must contain a header row and at least one transaction row.',
    };
  }

  const headers = rows[0].map((h) => h.trim());
  const mapping = normalizeColumnMapping(headers, input.customMapping);

  if (!mapping.dateColumn || !mapping.descriptionColumn) {
    return {
      ok: false,
      statusCode: 400,
      code: 'MISSING_REQUIRED_COLUMNS',
      error: 'Could not detect required Date and Description columns. Map them explicitly below.',
      detectedHeaders: headers,
    };
  }

  if (!mapping.amountColumn && !mapping.debitColumn && !mapping.creditColumn) {
    return {
      ok: false,
      statusCode: 400,
      code: 'MISSING_AMOUNT_COLUMN',
      error:
        'Could not detect an Amount, Debit, or Credit column. Map an amount column explicitly.',
      detectedHeaders: headers,
    };
  }

  const dataRowsAll = rows.slice(1);
  const truncatedRowCount = Math.max(0, dataRowsAll.length - MAX_STATEMENT_ROWS);
  const dataRows = dataRowsAll.slice(0, MAX_STATEMENT_ROWS);

  const dateColIdx = headers.indexOf(mapping.dateColumn);
  const rawDateSamples = dataRows.map((r) => (dateColIdx >= 0 ? r[dateColIdx] || '' : ''));
  const detectedDateFormat = inferDateFormat(rawDateSamples, input.dateFormat || 'AUTO');

  // Detect currency from amount/debit/credit/currency headers as baseline
  const currencyVotes = new Map<string, number>();
  const addCurrencyVote = (code: string | null) => {
    if (!code) return;
    currencyVotes.set(code, (currencyVotes.get(code) || 0) + 1);
  };
  addCurrencyVote(detectCurrencyToken(mapping.amountColumn || ''));
  addCurrencyVote(detectCurrencyToken(mapping.debitColumn || ''));
  addCurrencyVote(detectCurrencyToken(mapping.creditColumn || ''));

  // Index existing DB transactions for O(1) duplicate checks
  const existingExactFp = new Map<string, Transaction>();
  const existingLooseKey = new Map<string, Transaction>();
  for (const tx of input.existingTransactions) {
    if (tx.isReversed) continue;
    if (tx.type !== 'INCOME' && tx.type !== 'EXPENSE') continue;
    const fp = computeTransactionFingerprint({
      date: tx.date,
      amount: tx.amount,
      type: tx.type,
      description: tx.description,
    });
    if (!existingExactFp.has(fp)) existingExactFp.set(fp, tx);
    const loose = `${tx.date}|${toMinorUnits(tx.amount)}|${tx.type}`;
    if (!existingLooseKey.has(loose)) existingLooseKey.set(loose, tx);
  }

  const seenInFileFp = new Map<string, number>();
  const previewRows: ParsedStatementRow[] = [];
  const errors: StatementRowError[] = [];

  let validCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;
  let intraFileDuplicateCount = 0;

  for (let i = 0; i < dataRows.length; i++) {
    const rowValues = dataRows[i];
    const rowIndex = i + 2; // 1-based line number (row 1 is header)
    const rowMap: Record<string, string> = {};
    headers.forEach((h, idx) => {
      rowMap[h] = rowValues[idx] ?? '';
    });

    const rawDate = rowMap[mapping.dateColumn] || '';
    const rawDesc = rowMap[mapping.descriptionColumn] || '';
    const dateRes = normalizeStatementDate(rawDate, detectedDateFormat);

    let parsedAmount = 0;
    let txType: 'INCOME' | 'EXPENSE' = 'EXPENSE';
    let rowCurrency: string | null = null;
    let rawAmountStr = '';

    const debitRaw = mapping.debitColumn ? rowMap[mapping.debitColumn] : '';
    const creditRaw = mapping.creditColumn ? rowMap[mapping.creditColumn] : '';
    const amountRaw = mapping.amountColumn ? rowMap[mapping.amountColumn] : '';

    if (mapping.currencyColumn && rowMap[mapping.currencyColumn]) {
      rowCurrency = detectCurrencyToken(rowMap[mapping.currencyColumn]);
    }

    const parsedDebit = debitRaw ? parseAmountAndCurrency(debitRaw) : null;
    const parsedCredit = creditRaw ? parseAmountAndCurrency(creditRaw) : null;

    if (parsedDebit && parsedDebit.amount !== null && parsedDebit.amount > 0) {
      parsedAmount = parsedDebit.amount;
      txType = 'EXPENSE';
      rawAmountStr = debitRaw;
      rowCurrency = rowCurrency || parsedDebit.currency;
    } else if (parsedCredit && parsedCredit.amount !== null && parsedCredit.amount > 0) {
      parsedAmount = parsedCredit.amount;
      txType = 'INCOME';
      rawAmountStr = creditRaw;
      rowCurrency = rowCurrency || parsedCredit.currency;
    } else if (mapping.amountColumn && amountRaw) {
      rawAmountStr = amountRaw;
      const parsedAmt = parseAmountAndCurrency(amountRaw);
      rowCurrency = rowCurrency || parsedAmt.currency;
      if (parsedAmt.amount !== null && parsedAmt.amount > 0) {
        parsedAmount = parsedAmt.amount;
        const explicitType = mapping.typeColumn
          ? (rowMap[mapping.typeColumn] || '').toLowerCase()
          : '';
        if (parsedAmt.isNegative) {
          txType = 'EXPENSE';
        } else if (
          explicitType.includes('credit') ||
          explicitType.includes('deposit') ||
          explicitType.includes('income') ||
          explicitType === 'cr'
        ) {
          txType = 'INCOME';
        } else if (
          explicitType.includes('debit') ||
          explicitType.includes('withdrawal') ||
          explicitType.includes('expense') ||
          explicitType === 'dr'
        ) {
          txType = 'EXPENSE';
        } else {
          const lowerDesc = rawDesc.toLowerCase();
          txType =
            lowerDesc.includes('salary') ||
            lowerDesc.includes('payroll') ||
            lowerDesc.includes('direct deposit') ||
            lowerDesc.includes('refund')
              ? 'INCOME'
              : 'EXPENSE';
        }
      }
    }

    addCurrencyVote(rowCurrency);

    const validationErrors: string[] = [];
    if (!dateRes.ok) validationErrors.push(dateRes.error);
    if (!rawDesc.trim()) validationErrors.push('Missing transaction description');
    if (!parsedAmount || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      validationErrors.push('Missing or invalid positive amount');
    }

    const isValid = validationErrors.length === 0;
    const validationError = validationErrors.length > 0 ? validationErrors.join('; ') : undefined;
    const parsedDate = dateRes.ok ? dateRes.isoDate : '';

    const { cleaned, extractedMerchant } = cleanTransactionDescription(rawDesc || 'Unknown');
    const aiCat = predictTransactionCategory(rawDesc || 'Unknown', parsedAmount || 0, txType);
    const predictedCategory = normalizeCategory(
      mapping.categoryColumn ? rowMap[mapping.categoryColumn] : undefined,
      aiCat.predictedCategory
    );
    const paymentMethod = normalizePaymentMethod(
      mapping.methodColumn ? rowMap[mapping.methodColumn] : undefined,
      rawDesc
    );

    const fingerprint = isValid
      ? computeTransactionFingerprint({
          date: parsedDate,
          amount: parsedAmount,
          type: txType,
          description: rawDesc,
        })
      : `invalid-${rowIndex}`;

    let isDuplicate = false;
    let isIntraFileDuplicate = false;
    let duplicateReason: string | undefined;

    if (isValid) {
      const exactDb = existingExactFp.get(fingerprint);
      const looseDb = !exactDb
        ? existingLooseKey.get(`${parsedDate}|${toMinorUnits(parsedAmount)}|${txType}`)
        : undefined;

      if (exactDb) {
        isDuplicate = true;
        duplicateReason = `Matches existing ledger transaction on ${parsedDate} ("${exactDb.description}")`;
        duplicateCount++;
      } else if (looseDb) {
        isDuplicate = true;
        duplicateReason = `Same date, type, and amount already recorded on ${parsedDate} ("${looseDb.description}")`;
        duplicateCount++;
      } else if (seenInFileFp.has(fingerprint)) {
        isDuplicate = true;
        isIntraFileDuplicate = true;
        duplicateReason = `Duplicate of row #${seenInFileFp.get(fingerprint)} in this file`;
        duplicateCount++;
        intraFileDuplicateCount++;
      } else {
        seenInFileFp.set(fingerprint, rowIndex);
        validCount++;
      }
    } else {
      invalidCount++;
      errors.push({
        rowIndex,
        reason: validationError || 'Invalid row',
        rawDate,
        rawDescription: rawDesc,
        rawAmount: rawAmountStr,
      });
    }

    previewRows.push({
      rowIndex,
      rawDate,
      parsedDate,
      rawDescription: rawDesc,
      cleanDescription: cleaned,
      rawAmount: rawAmountStr || String(parsedAmount),
      parsedAmount,
      type: txType,
      detectedCurrency: rowCurrency || undefined,
      predictedCategory,
      aiConfidence: aiCat.confidence,
      paymentMethod,
      merchant: extractedMerchant || rawDesc.slice(0, 48) || 'Unknown Merchant',
      fingerprint,
      isDuplicate,
      isIntraFileDuplicate,
      duplicateReason,
      isValid,
      validationError,
    });
  }

  let detectedCurrency: string | null = null;
  let maxVotes = 0;
  for (const [code, votes] of currencyVotes.entries()) {
    if (votes > maxVotes) {
      maxVotes = votes;
      detectedCurrency = code;
    }
  }

  const currencyMismatchWarning =
    detectedCurrency &&
    input.targetAccountCurrency &&
    detectedCurrency.toUpperCase() !== input.targetAccountCurrency.toUpperCase()
      ? `Statement amounts appear denominated in ${detectedCurrency}, while the selected account uses ${input.targetAccountCurrency}. Verify currency before confirming import.`
      : null;

  return {
    ok: true,
    preview: {
      fileName: input.fileName,
      fileHash: input.fileHash,
      encoding: input.encoding,
      delimiter,
      detectedHeaders: headers,
      mapping,
      detectedDateFormat,
      detectedCurrency,
      currencyMismatchWarning,
      totalRows: previewRows.length,
      truncatedRowCount,
      summary: {
        totalRows: previewRows.length,
        validCount,
        invalidCount,
        duplicateCount,
        intraFileDuplicateCount,
      },
      errors,
      previewRows,
      localProcessingNotice: LOCAL_PROCESSING_NOTICE,
    },
  };
}
