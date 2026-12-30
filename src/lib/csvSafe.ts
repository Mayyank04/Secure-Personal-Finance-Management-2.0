/**
 * OWASP CSV / Spreadsheet Formula Injection Prevention & RFC 4180 Serializer.
 * Neutralizes any string cell whose leading or trimmed-leading character is =, +, -, @, \t, or \r
 * by prefixing with a single apostrophe (') before RFC 4180 quoting.
 */

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return String(value);
  }

  let str = String(value);
  // Strip NUL bytes that can break parsers
  str = str.replace(/\0/g, '');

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
