import { describe, it, expect, afterEach } from 'vitest';
import type { Request } from 'express';
import {
  resolveTrustedClientIp,
  isOriginAllowed,
} from '../../server/middleware/securityHeaders.js';
import { isPublicApiRoute } from '../../server/middleware/requestSafety.js';
import { resetEnvConfigCache } from '../../server/config/env.js';

function makeMockReq(headers: Record<string, string>, remoteAddress = '127.0.0.1'): Request {
  return {
    headers,
    socket: { remoteAddress },
  } as unknown as Request;
}

describe('Phase 04 — Trusted Proxy IP Resolution, CORS & Public Route Allowlist', () => {
  const originalAllowed = process.env.ALLOWED_ORIGINS;
  const originalHops = process.env.TRUST_PROXY_HOPS;
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (originalAllowed !== undefined) process.env.ALLOWED_ORIGINS = originalAllowed;
    else delete process.env.ALLOWED_ORIGINS;
    if (originalHops !== undefined) process.env.TRUST_PROXY_HOPS = originalHops;
    else delete process.env.TRUST_PROXY_HOPS;
    if (originalNodeEnv !== undefined) process.env.NODE_ENV = originalNodeEnv;
    else delete process.env.NODE_ENV;
    resetEnvConfigCache();
  });

  it('ignores spoofed X-Forwarded-For when TRUST_PROXY_HOPS is 0', () => {
    process.env.TRUST_PROXY_HOPS = '0';
    resetEnvConfigCache();

    const req = makeMockReq(
      {
        'x-forwarded-for': '198.51.100.99, 203.0.113.5',
        'x-real-ip': '198.51.100.88',
      },
      '::ffff:10.0.0.12'
    );
    expect(resolveTrustedClientIp(req)).toBe('10.0.0.12');
  });

  it('uses rightmost trusted proxy hop rather than spoofable leftmost X-Forwarded-For when TRUST_PROXY_HOPS=1', () => {
    process.env.TRUST_PROXY_HOPS = '1';
    resetEnvConfigCache();

    // Attacker injected 1.2.3.4 on the left; trusted reverse proxy appended real edge client 203.0.113.42
    const req = makeMockReq({ 'x-forwarded-for': '1.2.3.4, 203.0.113.42' }, '127.0.0.1');
    expect(resolveTrustedClientIp(req)).toBe('203.0.113.42');

    // Vercel edge header takes precedence behind trusted hop
    const vercelReq = makeMockReq(
      {
        'x-forwarded-for': '1.2.3.4, 5.6.7.8',
        'x-vercel-forwarded-for': '198.51.100.77',
      },
      '127.0.0.1'
    );
    expect(resolveTrustedClientIp(vercelReq)).toBe('198.51.100.77');
  });

  it('strictly rejects wildcard "*" origins and enforces exact protocol and dot-boundary matching', () => {
    process.env.ALLOWED_ORIGINS = '*,https://app.cipherledger.test,https://*.trusted.test';
    resetEnvConfigCache();

    expect(isOriginAllowed('https://attacker.com')).toBe(false);
    expect(isOriginAllowed('https://app.cipherledger.test')).toBe(true);
    expect(isOriginAllowed('http://app.cipherledger.test')).toBe(false);
    expect(isOriginAllowed('https://sub.trusted.test')).toBe(true);
    expect(isOriginAllowed('https://eviltrusted.test')).toBe(false);
    expect(isOriginAllowed('http://sub.trusted.test')).toBe(false);
    expect(isOriginAllowed('javascript:alert(1)')).toBe(false);
  });

  it('maintains a tight explicit public API route allowlist', () => {
    expect(isPublicApiRoute('GET', '/api/health')).toBe(true);
    expect(isPublicApiRoute('POST', '/api/auth/login')).toBe(true);
    expect(isPublicApiRoute('POST', '/api/transactions/categorize-preview')).toBe(false);
    expect(isPublicApiRoute('GET', '/api/blockchain/verify-block/0')).toBe(false);
    expect(isPublicApiRoute('POST', '/api/security/backup/validate')).toBe(false);
    expect(isPublicApiRoute('POST', '/api/demo/simulate-tamper')).toBe(false);

    process.env.NODE_ENV = 'production';
    resetEnvConfigCache();
    expect(isPublicApiRoute('GET', '/api/dev/mail-outbox')).toBe(false);
  });
});
