import crypto from 'crypto';
import { argon2id as nobleArgon2id } from '@noble/hashes/argon2.js';
import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';
import { getEnvConfig } from './config/env.js';

// Legacy PBKDF2 parameters (read-only verification fallback + transparent rehash on login)
const PBKDF2_ITERATIONS = 100000;
const PBKDF2_KEY_LENGTH = 64;
const PBKDF2_DIGEST = 'sha512';

// OWASP ASVS recommended Argon2id parameters (RFC 9106): 19 MiB memory, 2 iterations, 1 lane, 32-byte key
export const ARGON2ID_PARAMS = {
  memoryKiB: 19456,
  iterations: 2,
  parallelism: 1,
  tagLength: 32,
  saltLength: 16,
} as const;

const INSECURE_DEV_FALLBACK_SECRET = 'aegis_fintech_session_hmac_secret_2026';

function toBase64NoPad(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '');
}

function fromBase64NoPad(str: string): Buffer {
  const padLen = (4 - (str.length % 4)) % 4;
  return Buffer.from(str + '='.repeat(padLen), 'base64');
}

function deriveArgon2idRaw(
  password: string,
  saltBuf: Buffer,
  memoryKiB: number,
  iterations: number,
  parallelism: number,
  tagLength: number
): Buffer {
  // Use native OpenSSL Argon2id on Node >= 24.7 when available; exact byte-for-byte parity with @noble/hashes on Node 22
  const nativeCrypto = crypto as typeof crypto & {
    argon2Sync?: (
      algorithm: 'argon2id' | 'argon2i' | 'argon2d',
      options: {
        message: string | Buffer;
        nonce: Buffer;
        parallelism: number;
        tagLength: number;
        memory: number;
        passes: number;
      }
    ) => Buffer;
  };

  if (typeof nativeCrypto.argon2Sync === 'function') {
    return nativeCrypto.argon2Sync('argon2id', {
      message: password,
      nonce: saltBuf,
      parallelism,
      tagLength,
      memory: memoryKiB,
      passes: iterations,
    });
  }

  return Buffer.from(
    nobleArgon2id(password, saltBuf, {
      m: memoryKiB,
      t: iterations,
      p: parallelism,
      dkLen: tagLength,
    })
  );
}

/**
 * Hashes a password with RFC 9106 Argon2id in standard PHC string format.
 * Returns both PHC `hash` and hex `salt` for schema compatibility.
 */
export function hashPassword(password: string, saltHex?: string): { hash: string; salt: string } {
  const saltBuf =
    saltHex && /^[0-9a-fA-F]{16,}$/.test(saltHex)
      ? Buffer.from(saltHex, 'hex')
      : crypto.randomBytes(ARGON2ID_PARAMS.saltLength);

  const derived = deriveArgon2idRaw(
    password,
    saltBuf,
    ARGON2ID_PARAMS.memoryKiB,
    ARGON2ID_PARAMS.iterations,
    ARGON2ID_PARAMS.parallelism,
    ARGON2ID_PARAMS.tagLength
  );

  const phcHash = `$argon2id$v=19$m=${ARGON2ID_PARAMS.memoryKiB},t=${ARGON2ID_PARAMS.iterations},p=${ARGON2ID_PARAMS.parallelism}$${toBase64NoPad(saltBuf)}$${toBase64NoPad(derived)}`;
  return {
    hash: phcHash,
    salt: saltBuf.toString('hex'),
  };
}

/**
 * Returns true if a stored password hash uses legacy PBKDF2 or weaker Argon2id parameters
 * and should be transparently upgraded to current Argon2id parameters upon successful login.
 */
export function needsPasswordRehash(storedHash: string): boolean {
  if (!storedHash || !storedHash.startsWith('$argon2id$v=19$')) {
    return true;
  }
  const expectedPrefix = `$argon2id$v=19$m=${ARGON2ID_PARAMS.memoryKiB},t=${ARGON2ID_PARAMS.iterations},p=${ARGON2ID_PARAMS.parallelism}$`;
  return !storedHash.startsWith(expectedPrefix);
}

/**
 * Constant-time password verification supporting Argon2id PHC hashes
 * and legacy PBKDF2-HMAC-SHA512 hashes.
 */
export function verifyPassword(password: string, storedHash: string, salt: string): boolean {
  if (!password || !storedHash) return false;
  try {
    if (storedHash.startsWith('$argon2id$')) {
      // Format: $argon2id$v=19$m=...,t=...,p=...$<b64salt>$<b64hash>
      const parts = storedHash.split('$');
      if (parts.length !== 6 || parts[1] !== 'argon2id') return false;
      const paramPairs = parts[3].split(',');
      const params: Record<string, number> = {};
      for (const pair of paramPairs) {
        const [k, v] = pair.split('=');
        params[k] = Number(v);
      }
      const m = params.m;
      const t = params.t;
      const p = params.p;
      if (
        !Number.isFinite(m) ||
        !Number.isFinite(t) ||
        !Number.isFinite(p) ||
        m < 1024 ||
        t < 1 ||
        p < 1
      ) {
        return false;
      }
      const saltBuf = fromBase64NoPad(parts[4]);
      const expectedBuf = fromBase64NoPad(parts[5]);
      const computedBuf = deriveArgon2idRaw(password, saltBuf, m, t, p, expectedBuf.length);
      if (computedBuf.length !== expectedBuf.length) return false;
      return crypto.timingSafeEqual(computedBuf, expectedBuf);
    }

    // Legacy PBKDF2-HMAC-SHA512 verification
    if (!salt) return false;
    const derivedKey = crypto.pbkdf2Sync(
      password,
      salt,
      PBKDF2_ITERATIONS,
      PBKDF2_KEY_LENGTH,
      PBKDF2_DIGEST
    );
    const storedHashBuf = Buffer.from(storedHash, 'hex');
    if (storedHashBuf.length !== derivedKey.length) return false;
    return crypto.timingSafeEqual(storedHashBuf, derivedKey);
  } catch {
    return false;
  }
}

const COMMON_WEAK_PASSWORDS = new Set([
  'password123!',
  'password@123',
  'qwerty123!',
  'admin@123',
  'welcome@123',
  'letmein123!',
]);

export function validatePasswordStrength(password: string): { isValid: boolean; error?: string } {
  if (!password || password.length < 8) {
    return { isValid: false, error: 'Password must be at least 8 characters long.' };
  }
  if (password.length > 128) {
    return { isValid: false, error: 'Password must not exceed 128 characters.' };
  }
  if (COMMON_WEAK_PASSWORDS.has(password.trim().toLowerCase())) {
    return {
      isValid: false,
      error: 'This password is too common. Please choose a stronger password.',
    };
  }
  if (!/[A-Z]/.test(password)) {
    return { isValid: false, error: 'Password must contain at least one uppercase letter.' };
  }
  if (!/[a-z]/.test(password)) {
    return { isValid: false, error: 'Password must contain at least one lowercase letter.' };
  }
  if (!/[0-9]/.test(password)) {
    return { isValid: false, error: 'Password must contain at least one number.' };
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return {
      isValid: false,
      error: 'Password must contain at least one special character (!@#$%^&*).',
    };
  }
  return { isValid: true };
}

/**
 * Deterministic SHA-256 opaque token hash stored in PostgreSQL/SQLite.
 * Idempotent if already prefixed with `sha256:`.
 */
export function hashOpaqueToken(rawToken: string): string {
  if (!rawToken) return '';
  if (rawToken.startsWith('sha256:') && rawToken.length === 71) {
    return rawToken;
  }
  return `sha256:${crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex')}`;
}

function getMfaEncryptionKeyBytes(): Buffer {
  const cfg = getEnvConfig();
  const rawMaterial = cfg.mfaEncryptionKey || cfg.sessionSecret;
  if (cfg.isProduction) {
    if (!rawMaterial || rawMaterial === INSECURE_DEV_FALLBACK_SECRET || rawMaterial.length < 32) {
      throw new Error(
        'Missing MFA_ENCRYPTION_KEY or strong SESSION_SECRET in production for MFA secret encryption.'
      );
    }
  }
  const effectiveKey = rawMaterial || INSECURE_DEV_FALLBACK_SECRET;
  const derived = crypto.hkdfSync(
    'sha256',
    Buffer.from(effectiveKey, 'utf8'),
    Buffer.from('cipherledger-mfa-secret-salt-v1', 'utf8'),
    Buffer.from('cipherledger-mfa-aes-256-gcm-v1', 'utf8'),
    32
  );
  return Buffer.from(derived);
}

/**
 * Encrypts a Base32 TOTP secret at rest using AES-256-GCM.
 */
export function encryptMfaSecret(plainSecret: string): string {
  if (!plainSecret) return '';
  if (plainSecret.startsWith('enc:v1:')) return plainSecret;
  const key = getMfaEncryptionKeyBytes();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainSecret, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts an AES-256-GCM encrypted MFA secret.
 * Transparently passes through legacy unencrypted Base32 secrets until migrated.
 */
export function decryptMfaSecret(storedSecret: string): string {
  if (!storedSecret) return '';
  if (!storedSecret.startsWith('enc:v1:')) {
    return storedSecret;
  }
  const parts = storedSecret.split(':');
  if (parts.length !== 5) {
    throw new Error('Malformed encrypted MFA secret envelope.');
  }
  const [, , ivHex, tagHex, cipherB64] = parts;
  const key = getMfaEncryptionKeyBytes();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(cipherB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function getDataEncryptionKeyBytes(): Buffer {
  const cfg = getEnvConfig();
  const rawMaterial = cfg.dataEncryptionKey || cfg.sessionSecret;
  if (cfg.isProduction) {
    if (!rawMaterial || rawMaterial === INSECURE_DEV_FALLBACK_SECRET || rawMaterial.length < 32) {
      throw new Error(
        'Missing DATA_ENCRYPTION_KEY or strong SESSION_SECRET in production for sensitive field encryption.'
      );
    }
  }
  const effectiveKey = rawMaterial || INSECURE_DEV_FALLBACK_SECRET;
  const derived = crypto.hkdfSync(
    'sha256',
    Buffer.from(effectiveKey, 'utf8'),
    Buffer.from('cipherledger-pii-field-salt-v1', 'utf8'),
    Buffer.from('cipherledger-pii-aes-256-gcm-v1', 'utf8'),
    32
  );
  return Buffer.from(derived);
}

export function isEncryptedField(value?: string | null): boolean {
  return typeof value === 'string' && value.startsWith('enc:pii:v1:');
}

/**
 * Encrypts sensitive PII fields (e.g., KYC document numbers, DOB, address) at rest using AES-256-GCM.
 */
export function encryptSensitiveField(plainText: string): string {
  if (!plainText) return '';
  if (plainText.startsWith('enc:pii:v1:')) return plainText;
  const key = getDataEncryptionKeyBytes();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `enc:pii:v1:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts an AES-256-GCM encrypted sensitive field.
 * Transparently passes through unencrypted legacy strings.
 */
export function decryptSensitiveField(storedValue: string): string {
  if (!storedValue) return '';
  if (!storedValue.startsWith('enc:pii:v1:')) {
    return storedValue;
  }
  const parts = storedValue.split(':');
  if (parts.length !== 6) {
    throw new Error('Malformed encrypted PII field envelope.');
  }
  const [, , , ivHex, tagHex, cipherB64] = parts;
  const key = getDataEncryptionKeyBytes();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(cipherB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

const PRIVATE_FILE_MAGIC = Buffer.from('CLPF1', 'ascii');

/**
 * Encrypts binary file payloads (receipt images, demo KYC attachments) with AES-256-GCM.
 */
export function encryptPrivateBuffer(plainBuffer: Buffer): Buffer {
  const key = getDataEncryptionKeyBytes();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([PRIVATE_FILE_MAGIC, iv, authTag, ciphertext]);
}

/**
 * Decrypts a binary AES-256-GCM encrypted file payload produced by `encryptPrivateBuffer`.
 */
export function decryptPrivateBuffer(encryptedBuffer: Buffer): Buffer {
  const minLength = PRIVATE_FILE_MAGIC.length + 12 + 16;
  if (!encryptedBuffer || encryptedBuffer.length < minLength) {
    throw new Error('Corrupted private encrypted file container.');
  }
  const magic = encryptedBuffer.subarray(0, PRIVATE_FILE_MAGIC.length);
  if (!crypto.timingSafeEqual(magic, PRIVATE_FILE_MAGIC)) {
    throw new Error('Invalid private encrypted file header.');
  }
  const ivStart = PRIVATE_FILE_MAGIC.length;
  const tagStart = ivStart + 12;
  const dataStart = tagStart + 16;

  const key = getDataEncryptionKeyBytes();
  const iv = encryptedBuffer.subarray(ivStart, tagStart);
  const authTag = encryptedBuffer.subarray(tagStart, dataStart);
  const ciphertext = encryptedBuffer.subarray(dataStart);

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

const BASE32_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Generates an RFC 4648 Base32 TOTP secret.
 * Defaults to 32 Base32 characters (160 bits of entropy, RFC 4226 recommended).
 */
export function generateBase32Secret(length = 32): string {
  let secret = '';
  const bytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i++) {
    secret += BASE32_CHARS[bytes[i] & 0x1f];
  }
  return secret;
}

export function base32ToBuffer(base32: string): Buffer {
  const cleaned = base32.replace(/=+$/, '').toUpperCase().replace(/[\s-]/g, '');
  let bits = '';
  for (let i = 0; i < cleaned.length; i++) {
    const val = BASE32_CHARS.indexOf(cleaned[i]);
    if (val === -1) continue;
    bits += val.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.substring(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

export function buildOtpAuthUri(email: string, secret: string, issuer = 'CipherLedger AI'): string {
  const totp = new OTPAuth.TOTP({
    issuer,
    label: email,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret),
  });
  return totp.toString();
}

export function generateTOTPCode(secret: string, time = Date.now(), step = 30): string {
  const totp = new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: step,
    secret: OTPAuth.Secret.fromBase32(decryptMfaSecret(secret)),
  });
  return totp.generate({ timestamp: time });
}

/**
 * Standards-compliant RFC 6238 TOTP validation returning the matched 30-second
 * time step counter for atomic replay protection.
 */
export function verifyTOTPWithStep(
  token: string,
  secret: string,
  window = 1,
  step = 30,
  now = Date.now()
): { valid: boolean; matchedStep?: number } {
  if (!token || typeof token !== 'string') return { valid: false };
  const cleanToken = token.trim();
  if (!/^\d{6}$/.test(cleanToken)) return { valid: false };

  try {
    const plainSecret = decryptMfaSecret(secret);
    const totp = new OTPAuth.TOTP({
      algorithm: 'SHA1',
      digits: 6,
      period: step,
      secret: OTPAuth.Secret.fromBase32(plainSecret),
    });

    const currentStep = Math.floor(now / 1000 / step);
    const tokenBuf = Buffer.from(cleanToken, 'utf8');

    for (let delta = -window; delta <= window; delta++) {
      const candidateStep = currentStep + delta;
      const expected = totp.generate({ timestamp: candidateStep * step * 1000 });
      const expectedBuf = Buffer.from(expected, 'utf8');
      if (tokenBuf.length === expectedBuf.length && crypto.timingSafeEqual(tokenBuf, expectedBuf)) {
        return { valid: true, matchedStep: candidateStep };
      }
    }
    return { valid: false };
  } catch {
    return { valid: false };
  }
}

export function verifyTOTP(token: string, secret: string, window = 1, step = 30): boolean {
  return verifyTOTPWithStep(token, secret, window, step).valid;
}

// Unambiguous Crockford-like 32-char alphabet (excludes 0, O, 1, I, L)
const RECOVERY_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function normalizeRecoveryInput(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '');
}

export function hashRecoveryCode(rawCode: string): string {
  const normalized = normalizeRecoveryInput(rawCode);
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.createHash('sha256').update(`${salt}:${normalized}`, 'utf8').digest('hex');
  return `rc:v1:${salt}:${digest}`;
}

/**
 * Generates high-entropy single-use recovery codes (~80 bits entropy per 16-char code)
 * stored as individually salted SHA-256 digests (`rc:v1:<salt>:<digest>`).
 */
export function generateRecoveryCodes(count = 8): { rawCodes: string[]; hashedCodes: string[] } {
  const rawCodes: string[] = [];
  const hashedCodes: string[] = [];

  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(16);
    let chars = '';
    for (let j = 0; j < 16; j++) {
      chars += RECOVERY_ALPHABET[bytes[j] % RECOVERY_ALPHABET.length];
    }
    const formatted = `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
    rawCodes.push(formatted);
    hashedCodes.push(hashRecoveryCode(formatted));
  }

  return { rawCodes, hashedCodes };
}

export function verifyAndConsumeRecoveryCode(
  inputCode: string,
  hashedCodesList: string[]
): { valid: boolean; remainingHashedCodes: string[] } {
  if (!inputCode || !Array.isArray(hashedCodesList) || hashedCodesList.length === 0) {
    return { valid: false, remainingHashedCodes: hashedCodesList || [] };
  }

  const trimmedUpper = inputCode.trim().toUpperCase();
  const strippedUpper = normalizeRecoveryInput(inputCode);
  const legacyDigestFormatted = crypto
    .createHash('sha256')
    .update(trimmedUpper, 'utf8')
    .digest('hex');

  for (let idx = 0; idx < hashedCodesList.length; idx++) {
    const stored = hashedCodesList[idx];
    if (stored.startsWith('rc:v1:')) {
      const parts = stored.split(':');
      if (parts.length !== 4) continue;
      const [, , salt, expectedHex] = parts;
      const computedHex = crypto
        .createHash('sha256')
        .update(`${salt}:${strippedUpper}`, 'utf8')
        .digest('hex');
      const a = Buffer.from(computedHex, 'hex');
      const b = Buffer.from(expectedHex, 'hex');
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        const remaining = [...hashedCodesList];
        remaining.splice(idx, 1);
        return { valid: true, remainingHashedCodes: remaining };
      }
    } else if (/^[0-9a-f]{64}$/i.test(stored)) {
      // Legacy unsalted SHA-256 format compatibility
      const a = Buffer.from(legacyDigestFormatted, 'hex');
      const b = Buffer.from(stored, 'hex');
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        const remaining = [...hashedCodesList];
        remaining.splice(idx, 1);
        return { valid: true, remainingHashedCodes: remaining };
      }
    }
  }

  return { valid: false, remainingHashedCodes: hashedCodesList };
}

/**
 * Generates an ISO/IEC 18004 standards-compliant authenticator QR code data URI (SVG).
 */
export async function generateLocalQrDataUri(text: string): Promise<string> {
  const svg = await QRCode.toString(text, {
    type: 'svg',
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export interface TokenRecord {
  token: string;
  userId: string;
  expiresAt: number;
  used: boolean;
}

export function generateSecureToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString('hex');
}

interface RateLimitRecord {
  timestamps: number[];
}

export class RateLimiter {
  private requests: Map<string, RateLimitRecord> = new Map();
  private maxRequests: number;
  private windowMs: number;

  constructor(maxRequests = 5, windowMs = 60000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  public check(key: string): { allowed: boolean; retryAfterSeconds?: number } {
    const now = Date.now();
    const record = this.requests.get(key) || { timestamps: [] };

    record.timestamps = record.timestamps.filter((ts) => now - ts < this.windowMs);

    if (record.timestamps.length >= this.maxRequests) {
      const oldest = record.timestamps[0];
      const retryAfterSeconds = Math.ceil((this.windowMs - (now - oldest)) / 1000);
      this.requests.set(key, record);
      return { allowed: false, retryAfterSeconds };
    }

    record.timestamps.push(now);
    this.requests.set(key, record);
    return { allowed: true };
  }

  public reset(key: string): void {
    this.requests.delete(key);
  }
}

export const authRateLimiter = new RateLimiter(6, 60000);
export const mfaRateLimiter = new RateLimiter(5, 60000);
export const passwordResetRateLimiter = new RateLimiter(4, 300000);
export const aiRateLimiter = new RateLimiter(30, 60000);
export const uploadRateLimiter = new RateLimiter(10, 60000);

export interface EncryptedPayloadContainer {
  ciphertext: string;
  iv: string;
  salt: string;
  authTag: string;
  algorithm: 'AES-256-GCM';
  iterations: number;
}

export function encryptAES256GCM(plainText: string, passphrase: string): EncryptedPayloadContainer {
  if (!passphrase || !passphrase.trim()) {
    throw new Error('A non-empty encryption passphrase is required for AES-256-GCM encryption.');
  }
  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(passphrase, salt, 100000, 32, 'sha512');

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('hex'),
    salt: salt.toString('hex'),
    authTag: authTag.toString('hex'),
    algorithm: 'AES-256-GCM',
    iterations: 100000,
  };
}

export function decryptAES256GCM(container: EncryptedPayloadContainer, passphrase: string): string {
  if (!passphrase || !passphrase.trim()) {
    throw new Error('A non-empty decryption passphrase is required for AES-256-GCM decryption.');
  }
  if (
    !container ||
    !container.ciphertext ||
    !container.iv ||
    !container.salt ||
    !container.authTag
  ) {
    throw new Error(
      'Malformed AES-256-GCM encrypted container: missing required cryptographic components.'
    );
  }

  const salt = Buffer.from(container.salt, 'hex');
  const iv = Buffer.from(container.iv, 'hex');
  const authTag = Buffer.from(container.authTag, 'hex');
  const key = crypto.pbkdf2Sync(passphrase, salt, container.iterations || 100000, 32, 'sha512');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(container.ciphertext, 'base64')),
    decipher.final(),
  ]);

  return decrypted.toString('utf8');
}

export function generateEd25519KeyPair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

let cachedAuthorityKeys: {
  publicKeyPem: string;
  privateKeyPem: string;
  source: 'configured' | 'ephemeral';
} | null = null;

/**
 * Loads persistent Ed25519 signing keys from SIGNING_PRIVATE_KEY_PEM when configured
 * (required for cross-cold-start signature verification in serverless production),
 * falling back to an ephemeral in-process Ed25519 key pair in development/test.
 */
export function getServerAuthorityKeys(): {
  publicKeyPem: string;
  privateKeyPem: string;
  source: 'configured' | 'ephemeral';
} {
  const rawPem = process.env.SIGNING_PRIVATE_KEY_PEM?.trim();
  if (rawPem) {
    const normalizedPrivatePem = rawPem.replace(/\\n/g, '\n');
    const privateKeyObj = crypto.createPrivateKey(normalizedPrivatePem);
    const publicKeyPem = crypto
      .createPublicKey(privateKeyObj)
      .export({ type: 'spki', format: 'pem' })
      .toString();
    return {
      privateKeyPem: normalizedPrivatePem,
      publicKeyPem,
      source: 'configured',
    };
  }
  if (!cachedAuthorityKeys) {
    const ephemeral = generateEd25519KeyPair();
    cachedAuthorityKeys = { ...ephemeral, source: 'ephemeral' };
  }
  return cachedAuthorityKeys;
}

export function signEd25519(
  data: string,
  privateKeyPem?: string
): { signatureHex: string; publicKeyPem: string } {
  const authority = getServerAuthorityKeys();
  const key = privateKeyPem || authority.privateKeyPem;
  const pub = privateKeyPem
    ? crypto
        .createPublicKey(crypto.createPrivateKey(privateKeyPem))
        .export({ type: 'spki', format: 'pem' })
        .toString()
    : authority.publicKeyPem;
  const signature = crypto.sign(null, Buffer.from(data, 'utf8'), key);
  return {
    signatureHex: signature.toString('hex'),
    publicKeyPem: pub,
  };
}

export function verifyEd25519(data: string, signatureHex: string, publicKeyPem?: string): boolean {
  try {
    const authority = getServerAuthorityKeys();
    const key = publicKeyPem || authority.publicKeyPem;
    const sigBuf = Buffer.from(signatureHex, 'hex');
    return crypto.verify(null, Buffer.from(data, 'utf8'), key, sigBuf);
  } catch {
    return false;
  }
}
