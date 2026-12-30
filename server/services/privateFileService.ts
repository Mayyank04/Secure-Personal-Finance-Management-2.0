import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getEnvConfig } from '../config/env.js';
import { encryptPrivateBuffer, decryptPrivateBuffer } from '../security.js';
import { getDatabaseAdapter } from '../db/index.js';

export type PrivateResourceType = 'RECEIPT' | 'KYC_DEMO' | 'EXPORT';

export interface PrivateFileMetadata {
  id: string;
  userId: string;
  resourceType: PrivateResourceType;
  resourceId: string;
  mimeType: string;
  sizeBytes: number;
  sha256Checksum: string;
  createdAt: string;
  expiresAt?: string;
}

export interface StoredPrivateFile extends PrivateFileMetadata {
  buffer: Buffer;
}

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

function normalizeMime(mime?: string): string {
  const clean = (mime || '').trim().toLowerCase().split(';')[0];
  if (clean === 'image/jpg') return 'image/jpeg';
  return clean;
}

/**
 * Validates binary magic bytes so disguised HTML/SVG/script payloads cannot be stored
 * as receipts or identity attachments.
 */
export function detectValidatedMimeType(buf: Buffer, declaredMime?: string): string | null {
  if (!buf || buf.length < 4) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // PDF: %PDF-
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }

  // Never allow active content (HTML, SVG, JS) regardless of declared MIME
  const headText = buf.subarray(0, Math.min(buf.length, 256)).toString('utf8').toLowerCase();
  if (
    headText.includes('<svg') ||
    headText.includes('<html') ||
    headText.includes('<script') ||
    headText.includes('<!doctype')
  ) {
    return null;
  }

  const normalized = normalizeMime(declaredMime);
  if (ALLOWED_MIME_TYPES.has(normalized)) {
    return null; // Declared an image/PDF MIME type but magic bytes did not match
  }
  return null;
}

export function decodeDataUriOrBase64(
  input: string,
  fallbackMime?: string
): { buffer: Buffer; mimeType: string } {
  let declaredMime = normalizeMime(fallbackMime);
  let base64Body = input.trim();

  const dataUriMatch = base64Body.match(/^data:([^;]+);base64,(.+)$/is);
  if (dataUriMatch) {
    declaredMime = normalizeMime(dataUriMatch[1]);
    base64Body = dataUriMatch[2].replace(/\s+/g, '');
  }

  if (!base64Body || !/^[A-Za-z0-9+/=_-]+$/.test(base64Body)) {
    throw new Error('INVALID_FILE_ENCODING');
  }

  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length === 0) {
    throw new Error('EMPTY_FILE_UPLOAD');
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error('FILE_TOO_LARGE');
  }

  const verifiedMime = detectValidatedMimeType(buffer, declaredMime);
  if (!verifiedMime) {
    throw new Error('UNSUPPORTED_FILE_TYPE');
  }

  return { buffer, mimeType: verifiedMime };
}

function getPrivateVaultDir(): string {
  const cfg = getEnvConfig();
  if (cfg.privateStorageDir) {
    return path.resolve(cfg.privateStorageDir);
  }
  if (cfg.isVercel) {
    return '/tmp/cipherledger-private-vault';
  }
  return path.join(process.cwd(), 'data', 'private-vault');
}

function getDownloadSigningKey(): Buffer {
  const cfg = getEnvConfig();
  const baseSecret =
    cfg.dataEncryptionKey || cfg.sessionSecret || 'aegis_fintech_session_hmac_secret_2026';
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(baseSecret, 'utf8'),
      Buffer.from('cipherledger-download-token-salt-v1', 'utf8'),
      Buffer.from('cipherledger-expiring-url-hmac-v1', 'utf8'),
      32
    )
  );
}

export type DownloadTokenPurpose = 'PRIVATE_FILE' | 'DATA_EXPORT' | 'REPORT_EXPORT';

export interface ExpiringDownloadTokenPayload {
  sub: string; // owner userId
  res: string; // fileId or 'export'
  pur: DownloadTokenPurpose;
  exp: number; // epoch ms
  jti: string; // random nonce
}

export function createExpiringDownloadToken(params: {
  userId: string;
  resourceId: string;
  purpose: DownloadTokenPurpose;
  ttlSeconds?: number;
}): { token: string; expiresAt: string; expiresInSeconds: number } {
  const ttlSeconds = Math.min(900, Math.max(10, params.ttlSeconds ?? 60));
  const exp = Date.now() + ttlSeconds * 1000;
  const payload: ExpiringDownloadTokenPayload = {
    sub: params.userId,
    res: params.resourceId,
    pur: params.purpose,
    exp,
    jti: crypto.randomBytes(12).toString('hex'),
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getDownloadSigningKey())
    .update(encodedPayload, 'utf8')
    .digest('base64url');

  return {
    token: `${encodedPayload}.${signature}`,
    expiresAt: new Date(exp).toISOString(),
    expiresInSeconds: ttlSeconds,
  };
}

export function verifyExpiringDownloadToken(
  rawToken: string,
  expectedResourceId: string,
  expectedPurpose: DownloadTokenPurpose,
  nowMs = Date.now()
):
  | { valid: true; userId: string; resourceId: string; expiresAt: number }
  | { valid: false; reason: 'INVALID' | 'EXPIRED' | 'MISMATCH' } {
  if (!rawToken || typeof rawToken !== 'string') {
    return { valid: false, reason: 'INVALID' };
  }
  const parts = rawToken.trim().split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'INVALID' };
  }
  const [encodedPayload, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getDownloadSigningKey())
    .update(encodedPayload, 'utf8')
    .digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'INVALID' };
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as ExpiringDownloadTokenPayload;

    if (!parsed.sub || !parsed.res || !parsed.pur || typeof parsed.exp !== 'number') {
      return { valid: false, reason: 'INVALID' };
    }
    if (nowMs > parsed.exp) {
      return { valid: false, reason: 'EXPIRED' };
    }
    if (parsed.pur !== expectedPurpose || parsed.res !== expectedResourceId) {
      return { valid: false, reason: 'MISMATCH' };
    }

    return {
      valid: true,
      userId: parsed.sub,
      resourceId: parsed.res,
      expiresAt: parsed.exp,
    };
  } catch {
    return { valid: false, reason: 'INVALID' };
  }
}

export async function storeEncryptedPrivateFile(params: {
  userId: string;
  resourceType: PrivateResourceType;
  resourceId: string;
  dataUriOrBase64: string;
  mimeType?: string;
  expiresAt?: string;
}): Promise<PrivateFileMetadata> {
  const { buffer, mimeType } = decodeDataUriOrBase64(params.dataUriOrBase64, params.mimeType);
  const sha256Checksum = crypto.createHash('sha256').update(buffer).digest('hex');
  const encryptedBuf = encryptPrivateBuffer(buffer);
  const encryptedB64 = encryptedBuf.toString('base64');

  const fileId = `pfile-${crypto.randomBytes(8).toString('hex')}`;
  const storageKey = `${params.userId}/${fileId}.enc`;
  const createdAt = new Date().toISOString();

  // Persist encrypted blob inside private database table (durable across Vercel cold starts)
  const adapter = getDatabaseAdapter();
  if (adapter.provider === 'postgresql') {
    await adapter.execute(
      `INSERT INTO private_files (id, user_id, resource_type, resource_id, mime_type, size_bytes, sha256_checksum, storage_key, encrypted_payload, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11);`,
      [
        fileId,
        params.userId,
        params.resourceType,
        params.resourceId,
        mimeType,
        buffer.length,
        sha256Checksum,
        storageKey,
        encryptedB64,
        createdAt,
        params.expiresAt || null,
      ]
    );
  } else {
    await adapter.execute(
      `INSERT OR REPLACE INTO private_files (id, user_id, resource_type, resource_id, mime_type, size_bytes, sha256_checksum, storage_key, encrypted_payload, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        fileId,
        params.userId,
        params.resourceType,
        params.resourceId,
        mimeType,
        buffer.length,
        sha256Checksum,
        storageKey,
        encryptedB64,
        createdAt,
        params.expiresAt || null,
      ]
    );

    // Optional encrypted mirror in non-web-served local vault directory
    try {
      const vaultDir = path.join(getPrivateVaultDir(), params.userId);
      fs.mkdirSync(vaultDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(vaultDir, `${fileId}.enc`), encryptedBuf, { mode: 0o600 });
    } catch {
      // Non-fatal in read-only filesystems; encrypted DB record remains authoritative
    }
  }

  return {
    id: fileId,
    userId: params.userId,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    mimeType,
    sizeBytes: buffer.length,
    sha256Checksum,
    createdAt,
    expiresAt: params.expiresAt,
  };
}

export async function getPrivateFileMetadataForUser(
  fileId: string,
  userId: string
): Promise<PrivateFileMetadata | null> {
  if (!fileId || !userId) return null;
  const adapter = getDatabaseAdapter();
  const sql =
    adapter.provider === 'postgresql'
      ? `SELECT id, user_id, resource_type, resource_id, mime_type, size_bytes, sha256_checksum, created_at, expires_at
         FROM private_files WHERE id = $1 AND user_id = $2 LIMIT 1;`
      : `SELECT id, user_id, resource_type, resource_id, mime_type, size_bytes, sha256_checksum, created_at, expires_at
         FROM private_files WHERE id = ? AND user_id = ? LIMIT 1;`;

  const rows = await adapter.query(sql, [fileId, userId]);
  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    id: r.id,
    userId: r.user_id,
    resourceType: r.resource_type,
    resourceId: r.resource_id,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes),
    sha256Checksum: r.sha256_checksum,
    createdAt: r.created_at,
    expiresAt: r.expires_at || undefined,
  };
}

export async function readDecryptedPrivateFileForUser(
  fileId: string,
  userId: string
): Promise<StoredPrivateFile | null> {
  if (!fileId || !userId) return null;
  const adapter = getDatabaseAdapter();
  const sql =
    adapter.provider === 'postgresql'
      ? `SELECT * FROM private_files WHERE id = $1 AND user_id = $2 LIMIT 1;`
      : `SELECT * FROM private_files WHERE id = ? AND user_id = ? LIMIT 1;`;

  const rows = await adapter.query(sql, [fileId, userId]);
  if (rows.length === 0) return null;
  const r = rows[0];

  if (r.expires_at && Date.now() > new Date(r.expires_at).getTime()) {
    return null;
  }

  let encryptedBuf: Buffer | null = null;
  if (r.encrypted_payload) {
    encryptedBuf = Buffer.from(String(r.encrypted_payload), 'base64');
  } else {
    const diskPath = path.join(getPrivateVaultDir(), userId, `${fileId}.enc`);
    if (fs.existsSync(diskPath)) {
      encryptedBuf = fs.readFileSync(diskPath);
    }
  }

  if (!encryptedBuf) return null;
  const plainBuffer = decryptPrivateBuffer(encryptedBuf);

  return {
    id: r.id,
    userId: r.user_id,
    resourceType: r.resource_type,
    resourceId: r.resource_id,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes),
    sha256Checksum: r.sha256_checksum,
    createdAt: r.created_at,
    expiresAt: r.expires_at || undefined,
    buffer: plainBuffer,
  };
}

export async function deletePrivateFileForUser(fileId: string, userId: string): Promise<boolean> {
  if (!fileId || !userId) return false;
  const adapter = getDatabaseAdapter();
  const sql =
    adapter.provider === 'postgresql'
      ? `DELETE FROM private_files WHERE id = $1 AND user_id = $2;`
      : `DELETE FROM private_files WHERE id = ? AND user_id = ?;`;

  const affected = await adapter.execute(sql, [fileId, userId]);
  try {
    const diskPath = path.join(getPrivateVaultDir(), userId, `${fileId}.enc`);
    if (fs.existsSync(diskPath)) {
      fs.unlinkSync(diskPath);
    }
  } catch {
    // ignore
  }
  return affected > 0;
}

export async function deleteAllPrivateFilesForUser(userId: string): Promise<number> {
  if (!userId) return 0;
  const adapter = getDatabaseAdapter();
  const sql =
    adapter.provider === 'postgresql'
      ? `DELETE FROM private_files WHERE user_id = $1;`
      : `DELETE FROM private_files WHERE user_id = ?;`;

  const affected = await adapter.execute(sql, [userId]);
  try {
    const userDir = path.join(getPrivateVaultDir(), userId);
    if (fs.existsSync(userDir)) {
      fs.rmSync(userDir, { recursive: true, force: true });
    }
  } catch {
    // ignore
  }
  return affected;
}
