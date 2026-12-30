import crypto from 'crypto';

export interface CanonicalTransactionInput {
  id: string;
  userId: string;
  date: string;
  amount: number | string;
  type: string;
  category: string;
  merchant: string;
  currency?: string;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

/**
 * Exact decimal string formatter using BigInt scaling & round-half-away-from-zero.
 * Eliminates IEEE-754 floating-point drift (e.g. 1.005 -> "1.01", 0.1+0.2 -> "0.30",
 * -0 -> "0.00", "1234567890123456.78" preserved verbatim without float truncation).
 */
export function formatExactMonetaryAmount(amount: number | string, decimals: number = 2): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 8) {
    throw new Error(`Unsupported monetary decimal precision: ${decimals}`);
  }

  let raw: string;
  if (typeof amount === 'number') {
    if (!Number.isFinite(amount)) {
      throw new Error(`Non-finite monetary amount cannot be canonically hashed: ${amount}`);
    }
    raw = Object.is(amount, -0) ? '0' : String(amount);
  } else {
    raw = String(amount ?? '').trim();
  }

  // Handle scientific notation from very small/large JS numbers cleanly
  if (/[eE]/.test(raw)) {
    const parsedNum = Number(raw);
    if (!Number.isFinite(parsedNum)) {
      throw new Error(`Invalid monetary amount: ${raw}`);
    }
    // Expand scientific notation using exact fixed string for IEEE-754 numbers
    raw = parsedNum.toFixed(Math.min(12, decimals + 6));
  }

  const match = raw.match(/^([+-])?(\d+)(?:\.(\d+))?$/);
  if (!match) {
    throw new Error(`Invalid monetary amount for canonical hashing: "${raw}"`);
  }

  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = match[2];
  const fracPart = match[3] || '';

  const scaleFactor = 10n ** BigInt(decimals);
  let scaledAbs: bigint;

  if (fracPart.length <= decimals) {
    const padded = fracPart.padEnd(decimals, '0');
    scaledAbs = BigInt(intPart) * scaleFactor + BigInt(padded || '0');
  } else {
    const kept = fracPart.slice(0, decimals);
    const nextDigit = Number(fracPart[decimals]);
    scaledAbs = BigInt(intPart) * scaleFactor + BigInt(kept || '0');
    if (nextDigit >= 5) {
      scaledAbs += 1n;
    }
  }

  if (scaledAbs === 0n) {
    return decimals === 0 ? '0' : `0.${'0'.repeat(decimals)}`;
  }

  const str = scaledAbs.toString().padStart(decimals + 1, '0');
  const prefix = sign < 0n ? '-' : '';
  if (decimals === 0) return `${prefix}${str}`;
  const whole = str.slice(0, str.length - decimals);
  const frac = str.slice(str.length - decimals);
  return `${prefix}${whole}.${frac}`;
}

/**
 * Deterministic canonical JSON serialization:
 * - Recursively sorts object keys in exact UTF-16 lexicographical order
 * - Omits undefined properties (matching JSON.stringify semantics)
 * - Normalizes strings to Unicode NFC
 * - Normalizes -0 to 0 and rejects NaN / Infinity
 */
export function canonicalSerialize(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value.normalize('NFC'));
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Cannot canonically serialize non-finite number: ${value}`);
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'bigint') {
    return JSON.stringify(value.toString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalSerialize(item))).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const entries = keys.map(
      (k) => `${JSON.stringify(k.normalize('NFC'))}:${canonicalSerialize(record[k])}`
    );
    return `{${entries.join(',')}}`;
  }
  throw new Error(`Unsupported value type in canonicalSerialize: ${typeof value}`);
}

export function createCanonicalTransactionPayload(data: CanonicalTransactionInput): string {
  const normalized: Record<string, string> = {
    amount: formatExactMonetaryAmount(data.amount, 2),
    category: String(data.category || 'Other')
      .normalize('NFC')
      .trim(),
    date: String(data.date || '')
      .normalize('NFC')
      .trim(),
    id: String(data.id || '')
      .normalize('NFC')
      .trim(),
    merchant: String(data.merchant || '')
      .normalize('NFC')
      .trim()
      .toLowerCase(),
    type: String(data.type || 'EXPENSE')
      .normalize('NFC')
      .toUpperCase()
      .trim(),
    userId: String(data.userId || '')
      .normalize('NFC')
      .trim(),
  };

  if (data.currency !== undefined && String(data.currency).trim() !== '') {
    normalized.currency = String(data.currency).normalize('NFC').toUpperCase().trim();
  }

  return canonicalSerialize(normalized);
}

export function calculateTransactionHash(data: CanonicalTransactionInput): {
  sha256Hash: string;
  canonicalPayload: string;
} {
  const canonicalPayload = createCanonicalTransactionPayload(data);
  const sha256Hash = crypto.createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
  return { sha256Hash, canonicalPayload };
}

/**
 * Computes the deterministic order-sensitive digest sealing a block's records to its parent.
 * Preserves compatibility with existing genesis & chain blocks while ensuring any record
 * reordering, insertion, deletion, or digest mutation invalidates the Merkle root.
 */
export function computeBlockMerkleRoot(
  previousHash: string,
  orderedRecords: ReadonlyArray<{ sha256Hash: string }>
): string {
  const recordsHashConcat = orderedRecords.map((r) => r.sha256Hash).join('');
  return crypto
    .createHash('sha256')
    .update(previousHash + recordsHashConcat, 'utf8')
    .digest('hex');
}
