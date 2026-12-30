import fs from 'fs';
import path from 'path';
import { describe, it, expect, afterEach } from 'vitest';
import { buildPostgresSslConfig } from '../../server/db/tls.js';
import { assertSafeOutboundUrl } from '../../server/core/ssrf.js';
import {
  encryptAES256GCM,
  decryptAES256GCM,
  generateEd25519KeyPair,
  getServerAuthorityKeys,
  signEd25519,
  verifyEd25519,
} from '../../server/security.js';

const REPO_ROOT = process.cwd();

function collectFiles(dir: string, exts: Set<string>, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
        continue;
      }
      collectFiles(full, exts, out);
    } else if (exts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

describe('Phase 23 — Cryptographic, TLS, SSRF & Static SAST Hardening', () => {
  const originalAllowSelfSigned = process.env.DATABASE_SSL_ALLOW_SELF_SIGNED;
  const originalCaCert = process.env.DATABASE_CA_CERT;
  const originalSigningPem = process.env.SIGNING_PRIVATE_KEY_PEM;

  afterEach(() => {
    if (originalAllowSelfSigned === undefined) {
      delete process.env.DATABASE_SSL_ALLOW_SELF_SIGNED;
    } else {
      process.env.DATABASE_SSL_ALLOW_SELF_SIGNED = originalAllowSelfSigned;
    }
    if (originalCaCert === undefined) {
      delete process.env.DATABASE_CA_CERT;
    } else {
      process.env.DATABASE_CA_CERT = originalCaCert;
    }
    if (originalSigningPem === undefined) {
      delete process.env.SIGNING_PRIVATE_KEY_PEM;
    } else {
      process.env.SIGNING_PRIVATE_KEY_PEM = originalSigningPem;
    }
  });

  describe('SEC-H07: PostgreSQL TLS Certificate Verification', () => {
    it('enforces rejectUnauthorized: true by default for non-localhost URLs', () => {
      delete process.env.DATABASE_SSL_ALLOW_SELF_SIGNED;
      const ssl = buildPostgresSslConfig(
        'postgresql://user:pass@db.example.neon.tech:5432/cipherledger'
      );
      expect(ssl).toBeDefined();
      expect(ssl?.rejectUnauthorized).toBe(true);
    });

    it('returns undefined for plain localhost development connections without sslmode=require', () => {
      delete process.env.DATABASE_SSL_ALLOW_SELF_SIGNED;
      expect(buildPostgresSslConfig('postgresql://user@127.0.0.1:5432/testdb')).toBeUndefined();
      expect(buildPostgresSslConfig('postgresql://user@localhost:5432/testdb')).toBeUndefined();
    });

    it('enforces TLS when sslmode=require is present even on localhost', () => {
      delete process.env.DATABASE_SSL_ALLOW_SELF_SIGNED;
      const ssl = buildPostgresSslConfig('postgresql://user@localhost:5432/db?sslmode=require');
      expect(ssl?.rejectUnauthorized).toBe(true);
    });

    it('permits self-signed certificates ONLY with explicit DATABASE_SSL_ALLOW_SELF_SIGNED=true', () => {
      process.env.DATABASE_SSL_ALLOW_SELF_SIGNED = 'true';
      const ssl = buildPostgresSslConfig('postgresql://user:pass@db.example.com:5432/prod');
      expect(ssl?.rejectUnauthorized).toBe(false);
    });

    it('loads custom CA certificate PEM with escaped newlines from DATABASE_CA_CERT', () => {
      process.env.DATABASE_CA_CERT =
        '-----BEGIN CERTIFICATE-----\\nMOCKCA\\n-----END CERTIFICATE-----';
      const ssl = buildPostgresSslConfig('postgresql://user:pass@db.example.com:5432/prod');
      expect(ssl?.rejectUnauthorized).toBe(true);
      expect(ssl?.ca).toBe('-----BEGIN CERTIFICATE-----\nMOCKCA\n-----END CERTIFICATE-----');
    });
  });

  describe('SEC-M01 & SEC-M02: Hardcoded Backup Secret Removal & Persistent Ed25519 Keys', () => {
    it('rejects empty passphrases in AES-256-GCM encryption and decryption', () => {
      expect(() => encryptAES256GCM('secret-payload', '')).toThrow(/non-empty/i);
      expect(() => encryptAES256GCM('secret-payload', '   ')).toThrow(/non-empty/i);

      const enc = encryptAES256GCM('ledger-backup-data', 'StrongPassphrase#2026!');
      expect(() => decryptAES256GCM(enc, '')).toThrow(/non-empty/i);
      expect(() => decryptAES256GCM(enc, 'WrongPassphrase#2026!')).toThrow();
      expect(decryptAES256GCM(enc, 'StrongPassphrase#2026!')).toBe('ledger-backup-data');
    });

    it('loads persistent Ed25519 signing keys from SIGNING_PRIVATE_KEY_PEM', () => {
      const pair = generateEd25519KeyPair();
      process.env.SIGNING_PRIVATE_KEY_PEM = pair.privateKeyPem.replace(/\n/g, '\\n');

      const authority = getServerAuthorityKeys();
      expect(authority.source).toBe('configured');
      expect(authority.publicKeyPem.trim()).toBe(pair.publicKeyPem.trim());

      const signed = signEd25519('checkpoint-root-hash');
      expect(verifyEd25519('checkpoint-root-hash', signed.signatureHex, pair.publicKeyPem)).toBe(
        true
      );
      expect(verifyEd25519('tampered-root-hash', signed.signatureHex, pair.publicKeyPem)).toBe(
        false
      );
    });
  });

  describe('SSRF Outbound URL Validator', () => {
    const blockedUrls = [
      'http://169.254.169.254/latest/meta-data/',
      'https://169.254.169.254/latest/meta-data/',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://localhost/webhook',
      'https://127.0.0.1:8080/internal',
      'https://2130706433/decimal-loopback',
      'https://[::1]/loopback',
      'https://[::ffff:127.0.0.1]/mapped-loopback',
      'https://[::ffff:169.254.169.254]/mapped-metadata',
      'https://10.0.0.5/private-rfc1918',
      'https://172.16.0.12/private-rfc1918',
      'https://192.168.1.1/router',
      'https://[fe80::1]/link-local',
      'https://[fd12:3456:789a::1]/ula',
      'http://hooks.example.com/insecure-http',
      'file:///etc/passwd',
      'https://admin:secret@hooks.example.com/creds',
      'https://internal.service.local/api',
    ];

    it.each(blockedUrls)('blocks unsafe SSRF target: %s', (badUrl) => {
      expect(() => assertSafeOutboundUrl(badUrl)).toThrow();
    });

    it('permits legitimate public HTTPS webhook endpoints', () => {
      const parsed = assertSafeOutboundUrl('https://api.resend.com/emails');
      expect(parsed.hostname).toBe('api.resend.com');
      expect(parsed.protocol).toBe('https:');
    });
  });

  describe('Static SAST Hygiene & Public Build Artifact Isolation', () => {
    it('contains zero dangerous DOM sinks, eval/new Function, or removed legacy helpers in src/server/api', () => {
      const files = [
        ...collectFiles(path.join(REPO_ROOT, 'src'), new Set(['.ts', '.tsx'])),
        ...collectFiles(path.join(REPO_ROOT, 'server'), new Set(['.ts'])),
        ...collectFiles(path.join(REPO_ROOT, 'api'), new Set(['.ts'])),
      ].filter((f) => !f.includes('test') && !f.includes('acceptance'));

      const forbiddenPatterns: Array<{ name: string; regex: RegExp }> = [
        { name: 'dangerouslySetInnerHTML', regex: /dangerouslySetInnerHTML/ },
        { name: 'innerHTML assignment', regex: /\.innerHTML\s*=/ },
        { name: 'document.write', regex: /document\.write\s*\(/ },
        { name: 'eval(', regex: /\beval\s*\(/ },
        { name: 'new Function', regex: /\bnew\s+Function\s*\(/ },
        { name: 'DEFAULT_BACKUP_SECRET', regex: /DEFAULT_BACKUP_SECRET/ },
        { name: 'aegis-fintech-master-vault', regex: /aegis-fintech-master-vault/ },
        { name: 'generateLocalQrDataUriSync', regex: /generateLocalQrDataUriSync/ },
      ];

      const violations: string[] = [];
      for (const file of files) {
        const content = fs.readFileSync(file, 'utf8');
        for (const pattern of forbiddenPatterns) {
          if (pattern.regex.test(content)) {
            violations.push(`${path.relative(REPO_ROOT, file)}: matched ${pattern.name}`);
          }
        }
      }
      expect(violations).toEqual([]);
    });

    it('contains zero server bundles, source maps, or env files in dist/client when built', () => {
      const clientDir = path.join(REPO_ROOT, 'dist', 'client');
      if (!fs.existsSync(clientDir)) return;

      const allClientFiles: string[] = [];
      const walk = (d: string) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, entry.name);
          if (entry.isDirectory()) walk(full);
          else allClientFiles.push(path.relative(clientDir, full));
        }
      };
      walk(clientDir);

      expect(allClientFiles.filter((f) => f.endsWith('.map'))).toEqual([]);
      expect(
        allClientFiles.filter((f) => f.includes('server.cjs') || f.includes('server.js'))
      ).toEqual([]);
      expect(allClientFiles.filter((f) => f.includes('.env'))).toEqual([]);
    });
  });
});
