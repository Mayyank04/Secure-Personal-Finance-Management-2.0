import crypto from 'crypto';
import { describe, it, expect } from 'vitest';
import {
  hashPassword,
  verifyPassword,
  needsPasswordRehash,
  validatePasswordStrength,
  hashOpaqueToken,
  encryptMfaSecret,
  decryptMfaSecret,
  generateBase32Secret,
  buildOtpAuthUri,
  generateTOTPCode,
  verifyTOTPWithStep,
  generateRecoveryCodes,
  verifyAndConsumeRecoveryCode,
  generateLocalQrDataUri,
} from '../../server/security.js';

describe('Phase 03 — Auth Cryptography, Argon2id, MFA Encryption & Recovery Codes', () => {
  it('hashes passwords with Argon2id PHC format and transparently verifies legacy PBKDF2-SHA512', () => {
    const pw = 'VaultStrong!2026#Secure';
    const { hash, salt } = hashPassword(pw);

    expect(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(salt.length).toBe(32);
    expect(verifyPassword(pw, hash, salt)).toBe(true);
    expect(verifyPassword('WrongPassword!2026', hash, salt)).toBe(false);
    expect(needsPasswordRehash(hash)).toBe(false);

    // Verify legacy PBKDF2-SHA512 backward compatibility + upgrade detection
    const legacySalt = crypto.randomBytes(32).toString('hex');
    const legacyHash = crypto.pbkdf2Sync(pw, legacySalt, 100000, 64, 'sha512').toString('hex');
    expect(verifyPassword(pw, legacyHash, legacySalt)).toBe(true);
    expect(verifyPassword('WrongPassword!2026', legacyHash, legacySalt)).toBe(false);
    expect(needsPasswordRehash(legacyHash)).toBe(true);
  });

  it('rejects weak, common, and excessively long passwords', () => {
    expect(validatePasswordStrength('short1!A').isValid).toBe(true);
    expect(validatePasswordStrength('Password@123').isValid).toBe(false);
    expect(validatePasswordStrength('abc123').isValid).toBe(false);
    expect(validatePasswordStrength('A'.repeat(129) + 'a1!').isValid).toBe(false);
  });

  it('encrypts and decrypts MFA secrets with AES-256-GCM and detects ciphertext tampering', () => {
    const rawSecret = generateBase32Secret(32);
    expect(rawSecret).toMatch(/^[A-Z2-7]{32}$/);

    const encrypted = encryptMfaSecret(rawSecret);
    expect(encrypted.startsWith('enc:v1:')).toBe(true);
    expect(encrypted).not.toContain(rawSecret);
    expect(decryptMfaSecret(encrypted)).toBe(rawSecret);

    // Tamper auth tag and confirm decryption fails
    const parts = encrypted.split(':');
    const flippedTag = (parts[3][0] === 'a' ? 'b' : 'a') + parts[3].slice(1);
    const tampered = [parts[0], parts[1], parts[2], flippedTag, parts[4]].join(':');
    expect(() => decryptMfaSecret(tampered)).toThrow();

    // Legacy plaintext Base32 passthrough
    expect(decryptMfaSecret(rawSecret)).toBe(rawSecret);
  });

  it('generates standards-compliant RFC 6238 TOTP, otpauth URI, and real SVG QR codes', async () => {
    const secret = generateBase32Secret(32);
    const encrypted = encryptMfaSecret(secret);
    const uri = buildOtpAuthUri('alice@cipherledger.test', secret);
    expect(uri).toContain('otpauth://totp/');
    expect(uri).toContain(`secret=${secret}`);
    expect(uri).toContain('issuer=CipherLedger');

    const now = 1760000000000;
    const code = generateTOTPCode(encrypted, now, 30);
    expect(code).toMatch(/^\d{6}$/);

    const stepResult = verifyTOTPWithStep(code, encrypted, 1, 30, now);
    expect(stepResult.valid).toBe(true);
    expect(stepResult.matchedStep).toBe(Math.floor(now / 1000 / 30));

    const qrUri = await generateLocalQrDataUri(uri);
    expect(qrUri.startsWith('data:image/svg+xml;utf8,')).toBe(true);
    const decodedSvg = decodeURIComponent(qrUri.slice('data:image/svg+xml;utf8,'.length));
    expect(decodedSvg).toContain('<svg');
    expect(decodedSvg).toContain('<path');
  });

  it('generates high-entropy salted single-use recovery codes and hashes opaque tokens idempotently', () => {
    const { rawCodes, hashedCodes } = generateRecoveryCodes(8);
    expect(rawCodes).toHaveLength(8);
    expect(hashedCodes).toHaveLength(8);
    for (const rc of rawCodes) {
      expect(rc).toMatch(
        /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/
      );
    }
    for (const h of hashedCodes) {
      expect(h.startsWith('rc:v1:')).toBe(true);
    }

    const firstConsume = verifyAndConsumeRecoveryCode(rawCodes[0].toLowerCase(), hashedCodes);
    expect(firstConsume.valid).toBe(true);
    expect(firstConsume.remainingHashedCodes).toHaveLength(7);

    // Reusing consumed recovery code must fail
    const replayConsume = verifyAndConsumeRecoveryCode(
      rawCodes[0],
      firstConsume.remainingHashedCodes
    );
    expect(replayConsume.valid).toBe(false);

    // Opaque token hashing is deterministic and idempotent
    const rawTok = 'tok.sample.opaque.token';
    const h1 = hashOpaqueToken(rawTok);
    expect(h1).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hashOpaqueToken(h1)).toBe(h1);
  });
});
