import { describe, it, expect } from 'vitest';
import { redactString, redactValue } from '../../server/core/logger.js';

describe('Structured Redacted Logger (server/core/logger.ts)', () => {
  it('redacts PostgreSQL passwords, bearer tokens, and sensitive query tokens in strings', () => {
    const dbMsg = 'Connecting to postgresql://postgres:s3cr3tP@ss!@db.example.com:5432/prod';
    expect(redactString(dbMsg)).not.toContain('s3cr3t');
    expect(redactString(dbMsg)).toContain('***REDACTED***');

    const authMsg = 'Authorization header: Bearer tok.usr-123.9999999.abcdef123456';
    expect(redactString(authMsg)).toBe('Authorization header: Bearer ***REDACTED***');

    const urlMsg = '/api/auth/verify?token=abc123secret&foo=bar&resetToken=xyz987';
    const safeUrl = redactString(urlMsg);
    expect(safeUrl).not.toContain('abc123secret');
    expect(safeUrl).not.toContain('xyz987');
    expect(safeUrl).toContain('foo=bar');
  });

  it('recursively redacts sensitive object keys while keeping safe operational telemetry', () => {
    const payload = {
      method: 'POST',
      statusCode: 401,
      correlationId: 'req-12345678',
      password: 'MySecretPassword!1',
      nested: {
        sessionSecret: 'hmac_secret_123',
        mfaSecret: 'JBSWY3DPEHPK3PXP',
        recoveryCodes: ['CODE-1', 'CODE-2'],
        databaseUrl: 'postgresql://u:p@host:5432/db',
        safeField: 'visible',
      },
    };

    const redacted = redactValue(payload) as Record<string, unknown>;
    expect(redacted.method).toBe('POST');
    expect(redacted.statusCode).toBe(401);
    expect(redacted.correlationId).toBe('req-12345678');
    expect(redacted.password).toBe('[REDACTED]');

    const nested = redacted.nested as Record<string, unknown>;
    expect(nested.sessionSecret).toBe('[REDACTED]');
    expect(nested.mfaSecret).toBe('[REDACTED]');
    expect(nested.recoveryCodes).toBe('[REDACTED]');
    expect(nested.databaseUrl).toBe('[REDACTED]');
    expect(nested.safeField).toBe('visible');
  });
});
