import { describe, expect, it } from 'vitest';
import {
  MAX_STATEMENT_BYTES,
  MAX_STATEMENT_ROWS,
  normalizeStatementDate,
  parseAmountAndCurrency,
  parseDelimitedDocument,
  parseStatementPreview,
  sanitizeCsvCell as serverSanitizeCsvCell,
  serializeCsv as serverSerializeCsv,
  validateAndDecodeStatementInput,
} from '../../server/services/statementImportService.js';
import {
  sanitizeCsvCell as clientSanitizeCsvCell,
  serializeCsv as clientSerializeCsv,
} from '../../src/lib/csvSafe.js';

describe('Phase 14 — Statement Parser, Validation & CSV Formula-Injection Unit Tests', () => {
  it('neutralizes spreadsheet formula injection payloads on both server and client CSV serializers', () => {
    const payloads = [
      '=SUM(A1:A10)',
      "+cmd|' /C calc'!A0",
      "-2+3+cmd|' /C calc'!A0",
      '@HYPERLINK("http://evil.example","Click")',
      '  =1+1',
      '\t=IMPORTXML("http://evil.example","//a")',
      '\r=1+1',
    ];

    for (const p of payloads) {
      const serverOut = serverSanitizeCsvCell(p);
      const clientOut = clientSanitizeCsvCell(p);
      expect(serverOut).toBe(clientOut);
      // Every neutralized payload must be quoted and start with single quote after opening double quote
      expect(serverOut.startsWith('"\'')).toBe(true);
    }

    const csv = serverSerializeCsv(
      ['Description', 'Amount'],
      [['=HYPERLINK("http://evil.example","Steal")', 42.5]]
    );
    expect(csv).toBe(
      clientSerializeCsv(
        ['Description', 'Amount'],
        [['=HYPERLINK("http://evil.example","Steal")', 42.5]]
      )
    );
    expect(csv).toContain('"\'=HYPERLINK(""http://evil.example"",""Steal"")",42.5');
  });

  it('validates file formats, binary signatures, BOM/UTF-16 encodings, and size caps', () => {
    // Reject unsupported file extension
    const xlsxRes = validateAndDecodeStatementInput({
      csvContent: 'Date,Description,Amount\n2026-04-01,Test,10',
      fileName: 'statement.xlsx',
    });
    expect(xlsxRes.ok).toBe(false);
    if (!xlsxRes.ok) expect(xlsxRes.code).toBe('UNSUPPORTED_FILE_FORMAT');

    // Reject binary PDF disguised as .csv
    const pdfBase64 = Buffer.from('%PDF-1.7\n1 0 obj\n', 'ascii').toString('base64');
    const pdfRes = validateAndDecodeStatementInput({
      fileBase64: pdfBase64,
      fileName: 'fake.csv',
    });
    expect(pdfRes.ok).toBe(false);
    if (!pdfRes.ok) expect(pdfRes.code).toBe('UNSUPPORTED_FILE_FORMAT');

    // Reject NUL bytes
    const nulRes = validateAndDecodeStatementInput({
      csvContent: 'Date,Description,Amount\n2026-04-01,Bad\x00Row,10',
      fileName: 'corrupt.csv',
    });
    expect(nulRes.ok).toBe(false);
    if (!nulRes.ok) expect(nulRes.code).toBe('MALFORMED_FILE');

    // Reject oversized file > 5 MB
    const oversized = 'a'.repeat(MAX_STATEMENT_BYTES + 10);
    const bigRes = validateAndDecodeStatementInput({
      csvContent: oversized,
      fileName: 'huge.csv',
    });
    expect(bigRes.ok).toBe(false);
    if (!bigRes.ok) {
      expect(bigRes.statusCode).toBe(413);
      expect(bigRes.code).toBe('FILE_TOO_LARGE');
    }

    // Decode UTF-8 BOM & UTF-16LE cleanly
    const utf8BomB64 = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('Date,Description,Amount\n2026-04-01,Coffee,5.00', 'utf8'),
    ]).toString('base64');
    const bomRes = validateAndDecodeStatementInput({
      fileBase64: utf8BomB64,
      fileName: 'bom.csv',
    });
    expect(bomRes.ok).toBe(true);
    if (bomRes.ok) {
      expect(bomRes.encoding).toBe('utf-8-bom');
      expect(bomRes.text.startsWith('Date,')).toBe(true);
    }

    const utf16B64 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('Date,Description,Amount\n2026-04-01,Tea,4.50', 'utf16le'),
    ]).toString('base64');
    const u16Res = validateAndDecodeStatementInput({
      fileBase64: utf16B64,
      fileName: 'u16.csv',
    });
    expect(u16Res.ok).toBe(true);
    if (u16Res.ok) {
      expect(u16Res.encoding).toBe('utf-16le');
      expect(u16Res.text).toContain('Tea');
    }
  });

  it('parses RFC 4180 CSV with apostrophes, escaped quotes, embedded commas, and rejects unterminated quotes', () => {
    const csv = `Date,Description,Amount\n2026-04-01,"McDonald's, ""Downtown"" Grill",18.75\n2026-04-02,O'Reilly Books,42.00`;
    const parsed = parseDelimitedDocument(csv, ',');
    expect(parsed.unterminatedQuote).toBe(false);
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[1][1]).toBe('McDonald\'s, "Downtown" Grill');
    expect(parsed.rows[2][1]).toBe("O'Reilly Books");

    const broken = `Date,Description,Amount\n2026-04-01,"Unclosed quote,18.75`;
    expect(parseDelimitedDocument(broken, ',').unterminatedQuote).toBe(true);
  });

  it('strictly normalizes dates and rejects impossible calendar dates instead of defaulting to today', () => {
    expect(normalizeStatementDate('2026-04-15', 'YMD')).toEqual({
      ok: true,
      isoDate: '2026-04-15',
    });
    expect(normalizeStatementDate('15/04/2026', 'DMY')).toEqual({
      ok: true,
      isoDate: '2026-04-15',
    });
    expect(normalizeStatementDate('04/15/2026', 'MDY')).toEqual({
      ok: true,
      isoDate: '2026-04-15',
    });
    expect(normalizeStatementDate('05-Mar-2026', 'DMY')).toEqual({
      ok: true,
      isoDate: '2026-03-05',
    });
    expect(normalizeStatementDate('Mar 05, 2026', 'MDY')).toEqual({
      ok: true,
      isoDate: '2026-03-05',
    });

    // Impossible calendar dates MUST fail validation!
    expect(normalizeStatementDate('2026-02-31', 'YMD').ok).toBe(false);
    expect(normalizeStatementDate('2026-13-01', 'YMD').ok).toBe(false);
    expect(normalizeStatementDate('not-a-date', 'YMD').ok).toBe(false);
  });

  it('parses currency symbols, accounting parentheses, and European comma decimals accurately', () => {
    expect(parseAmountAndCurrency('$1,234.56')).toEqual({
      amount: 1234.56,
      isNegative: false,
      currency: 'USD',
    });
    expect(parseAmountAndCurrency('(45.20)')).toEqual({
      amount: 45.2,
      isNegative: true,
      currency: null,
    });
    expect(parseAmountAndCurrency('1.234,56 EUR')).toEqual({
      amount: 1234.56,
      isNegative: false,
      currency: 'EUR',
    });
    expect(parseAmountAndCurrency('-₹2,400.00')).toEqual({
      amount: 2400,
      isNegative: true,
      currency: 'INR',
    });
  });

  it('detects intra-file duplicates, currency mismatches, invalid rows, and caps >2,500-row files cleanly', () => {
    const csv = `Date;Particulars;Withdrawal (EUR);Deposit (EUR)
15/04/2026;Berlin Cafe;12,50;
15/04/2026;Berlin Cafe;12,50;
31/02/2026;Bad Date Entry;40,00;
16/04/2026;Client Retainer;;1.200,00`;

    const res = parseStatementPreview({
      text: csv,
      fileName: 'euro_bank.csv',
      fileHash: 'a'.repeat(64),
      encoding: 'utf-8',
      existingTransactions: [],
      targetAccountCurrency: 'USD',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.preview.delimiter).toBe(';');
    expect(res.preview.detectedDateFormat).toBe('DMY');
    expect(res.preview.detectedCurrency).toBe('EUR');
    expect(res.preview.currencyMismatchWarning).toContain('EUR');
    expect(res.preview.currencyMismatchWarning).toContain('USD');
    expect(res.preview.summary.validCount).toBe(2);
    expect(res.preview.summary.intraFileDuplicateCount).toBe(1);
    expect(res.preview.summary.invalidCount).toBe(1);
    expect(res.preview.errors).toHaveLength(1);
    expect(res.preview.errors[0].rowIndex).toBe(4);

    // Row cap verification
    const hugeRows = ['Date,Description,Amount'];
    for (let i = 0; i < MAX_STATEMENT_ROWS + 25; i++) {
      hugeRows.push(`2026-04-01,Item ${i},1.00`);
    }
    const capped = parseStatementPreview({
      text: hugeRows.join('\n'),
      fileName: 'large.csv',
      fileHash: 'b'.repeat(64),
      encoding: 'utf-8',
      existingTransactions: [],
    });
    expect(capped.ok).toBe(true);
    if (capped.ok) {
      expect(capped.preview.totalRows).toBe(MAX_STATEMENT_ROWS);
      expect(capped.preview.truncatedRowCount).toBe(25);
    }
  });
});
