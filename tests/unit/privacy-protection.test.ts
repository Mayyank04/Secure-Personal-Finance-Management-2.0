import { describe, expect, it } from 'vitest';
import {
  redactPiiFromText,
  containsRegulatedIdentityNumber,
  sanitizeAiFinancialContext,
} from '../../server/services/piiRedaction.js';
import {
  encryptSensitiveField,
  decryptSensitiveField,
  isEncryptedField,
  encryptPrivateBuffer,
  decryptPrivateBuffer,
} from '../../server/security.js';
import {
  decodeDataUriOrBase64,
  createExpiringDownloadToken,
  verifyExpiringDownloadToken,
} from '../../server/services/privateFileService.js';
import { redactValue } from '../../server/core/logger.js';

// Valid minimal 1x1 PNG binary payload
const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('Phase 05 — PII Redaction, Field Encryption & Expiring Download Tokens', () => {
  it('redacts emails, UPI handles, PAN, Aadhaar, card numbers, phone numbers, and account numbers', () => {
    const raw =
      'Paid via alex.morgan@example.com / alex@okaxis PAN ABCDE1234F Aadhaar 5421 9802 1204 Card 4532-1234-5678-9012 Phone +91 9876543210 Account #123456789012';
    const clean = redactPiiFromText(raw);

    expect(clean).not.toContain('alex.morgan@example.com');
    expect(clean).not.toContain('alex@okaxis');
    expect(clean).not.toContain('ABCDE1234F');
    expect(clean).not.toContain('5421 9802 1204');
    expect(clean).not.toContain('4532-1234-5678-9012');
    expect(clean).not.toContain('9876543210');
    expect(clean).not.toContain('123456789012');

    expect(clean).toContain('[REDACTED_EMAIL]');
    expect(clean).toContain('[REDACTED_UPI]');
    expect(clean).toContain('[REDACTED_TAX_ID]');
    expect(clean).toContain('[REDACTED_GOV_ID]');
    expect(clean).toContain('[REDACTED_CARD]');
    expect(clean).toContain('[REDACTED_PHONE]');
    expect(clean).toContain('[REDACTED_ACCOUNT]');
  });

  it('detects regulated PAN and Aadhaar identifiers while allowing synthetic demo IDs', () => {
    expect(containsRegulatedIdentityNumber('ABCDE1234F')).toEqual({ detected: true, kind: 'PAN' });
    expect(containsRegulatedIdentityNumber('5421 9802 1204')).toEqual({
      detected: true,
      kind: 'AADHAAR',
    });
    expect(containsRegulatedIdentityNumber('DEMO-SIM-8491')).toEqual({ detected: false });
    expect(containsRegulatedIdentityNumber('DEMO-PASS-2014')).toEqual({ detected: false });
  });

  it('sanitizes AI financial context by anonymizing user identity and stripping PII from transactions', () => {
    const sanitized = sanitizeAiFinancialContext({
      userName: 'Priya Sharma',
      currency: '₹',
      totalBalance: 150000,
      monthlyIncome: 95000,
      monthlyExpenses: 40000,
      budgetTotal: 50000,
      topCategories: [{ category: 'Food', amount: 12000 }],
      anomalies: [],
      savingsGoals: [{ title: 'Goal for priya@example.com', current: 10000, target: 50000 }],
      recentTransactions: [
        {
          id: 'tx-1',
          userId: 'usr-123',
          accountName: 'HDFC Personal',
          date: '2026-08-20',
          description: 'Transfer to john@okaxis PAN ABCDE1234F',
          amount: 2500,
          type: 'EXPENSE',
          category: 'Food',
          paymentMethod: 'UPI / Instant Transfer',
          merchant: 'Cafe +91 9876543210',
          notes: 'Call me at user@example.com',
          aiConfidence: 95,
          blockchainHash: 'abc',
          blockNumber: 1,
          blockchainVerified: true,
          createdAt: '2026-08-20T00:00:00Z',
          updatedAt: '2026-08-20T00:00:00Z',
        },
      ],
    });

    expect(sanitized.userName).toBe('Account Holder');
    expect(sanitized.savingsGoals[0].title).not.toContain('priya@example.com');
    expect(sanitized.recentTransactions[0].userId).toBe('redacted');
    expect(sanitized.recentTransactions[0].accountName).toBeUndefined();
    expect(sanitized.recentTransactions[0].description).not.toContain('john@okaxis');
    expect(sanitized.recentTransactions[0].description).not.toContain('ABCDE1234F');
    expect(sanitized.recentTransactions[0].merchant).not.toContain('9876543210');
    expect(sanitized.recentTransactions[0].notes).not.toContain('user@example.com');
  });

  it('scrubs sensitive keys and PII strings in structured log payloads', () => {
    const redacted = redactValue({
      dateOfBirth: '1995-05-15',
      address: '42 Financial Park',
      documentNumber: 'DEMO-1234',
      imageBase64: 'data:image/png;base64,AAA',
      message: 'User contact alice@example.com PAN ABCDE1234F',
    }) as Record<string, unknown>;

    expect(redacted.dateOfBirth).toBe('[REDACTED]');
    expect(redacted.address).toBe('[REDACTED]');
    expect(redacted.documentNumber).toBe('[REDACTED]');
    expect(redacted.imageBase64).toBe('[REDACTED]');
    expect(String(redacted.message)).not.toContain('alice@example.com');
    expect(String(redacted.message)).not.toContain('ABCDE1234F');
  });

  it('encrypts and decrypts sensitive PII fields with AES-256-GCM and rejects tampering', () => {
    const plain = '42 Financial Park, Bengaluru';
    const enc = encryptSensitiveField(plain);
    expect(isEncryptedField(enc)).toBe(true);
    expect(enc).not.toContain(plain);
    expect(decryptSensitiveField(enc)).toBe(plain);

    // Tamper with ciphertext byte
    const tampered = enc.slice(0, -3) + 'AAA';
    expect(() => decryptSensitiveField(tampered)).toThrow();
  });

  it('encrypts and decrypts private binary buffers and rejects tampered ciphertexts', () => {
    const original = Buffer.from(VALID_PNG_BASE64, 'base64');
    const encrypted = encryptPrivateBuffer(original);
    expect(encrypted.equals(original)).toBe(false);
    const decrypted = decryptPrivateBuffer(encrypted);
    expect(decrypted.equals(original)).toBe(true);

    // Flip a byte in the encrypted payload
    const corrupted = Buffer.from(encrypted);
    corrupted[corrupted.length - 1] ^= 0xff;
    expect(() => decryptPrivateBuffer(corrupted)).toThrow();
  });

  it('validates file magic bytes and rejects disguised HTML/SVG payloads', () => {
    const valid = decodeDataUriOrBase64(`data:image/png;base64,${VALID_PNG_BASE64}`);
    expect(valid.mimeType).toBe('image/png');
    expect(valid.buffer.length).toBeGreaterThan(20);

    const maliciousSvg = Buffer.from('<svg onload=alert(1)></svg>', 'utf8').toString('base64');
    expect(() => decodeDataUriOrBase64(`data:image/png;base64,${maliciousSvg}`)).toThrow(
      'UNSUPPORTED_FILE_TYPE'
    );

    const maliciousHtml = Buffer.from('<html><script>alert(1)</script></html>', 'utf8').toString(
      'base64'
    );
    expect(() => decodeDataUriOrBase64(`data:application/pdf;base64,${maliciousHtml}`)).toThrow(
      'UNSUPPORTED_FILE_TYPE'
    );
  });

  it('issues and validates resource-bound HMAC expiring download tokens and rejects expired or mismatched tokens', () => {
    const issued = createExpiringDownloadToken({
      userId: 'usr-owner-1',
      resourceId: 'pfile-1234',
      purpose: 'PRIVATE_FILE',
      ttlSeconds: 60,
    });

    const ok = verifyExpiringDownloadToken(issued.token, 'pfile-1234', 'PRIVATE_FILE');
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      expect(ok.userId).toBe('usr-owner-1');
    }

    // Wrong fileId rejected
    const wrongResource = verifyExpiringDownloadToken(issued.token, 'pfile-9999', 'PRIVATE_FILE');
    expect(wrongResource).toEqual({ valid: false, reason: 'MISMATCH' });

    // Wrong purpose rejected
    const wrongPurpose = verifyExpiringDownloadToken(issued.token, 'pfile-1234', 'DATA_EXPORT');
    expect(wrongPurpose).toEqual({ valid: false, reason: 'MISMATCH' });

    // Expired timestamp rejected
    const expired = verifyExpiringDownloadToken(
      issued.token,
      'pfile-1234',
      'PRIVATE_FILE',
      Date.now() + 120_000
    );
    expect(expired).toEqual({ valid: false, reason: 'EXPIRED' });

    // Tampered signature rejected
    const tampered = `${issued.token.slice(0, -4)}XXXX`;
    const invalid = verifyExpiringDownloadToken(tampered, 'pfile-1234', 'PRIVATE_FILE');
    expect(invalid).toEqual({ valid: false, reason: 'INVALID' });
  });
});
