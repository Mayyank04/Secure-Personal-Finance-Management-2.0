import { describe, it, expect, beforeEach } from 'vitest';
import {
  parseEnv,
  validateProductionEnv,
  getSafeEnvSummary,
  resetEnvConfigCache,
} from '../../server/config/env.js';

describe('Environment Configuration (server/config/env.ts)', () => {
  beforeEach(() => {
    resetEnvConfigCache();
  });

  it('parses sensible development defaults when variables are omitted', () => {
    const cfg = parseEnv({});
    expect(cfg.nodeEnv).toBe('development');
    expect(cfg.isDevelopment).toBe(true);
    expect(cfg.isProduction).toBe(false);
    expect(cfg.isTest).toBe(false);
    expect(cfg.port).toBe(3002);
    expect(cfg.demoMode).toBe(false);
    expect(cfg.logLevel).toBe('debug');
    expect(cfg.allowedOrigins).toEqual([]);
  });

  it('separates test and production environment flags and default log levels', () => {
    const testCfg = parseEnv({ NODE_ENV: 'test', PORT: '4021' });
    expect(testCfg.isTest).toBe(true);
    expect(testCfg.isProduction).toBe(false);
    expect(testCfg.logLevel).toBe('warn');
    expect(testCfg.port).toBe(4021);

    const prodCfg = parseEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:secret@db.example.com:5432/app',
      SESSION_SECRET: 'a'.repeat(40),
      ALLOWED_ORIGINS: 'https://app.example.com, https://admin.example.com',
    });
    expect(prodCfg.isProduction).toBe(true);
    expect(prodCfg.logLevel).toBe('info');
    expect(prodCfg.allowedOrigins).toEqual([
      'https://app.example.com',
      'https://admin.example.com',
    ]);
  });

  it('rejects invalid PORT values', () => {
    expect(() => parseEnv({ PORT: '99999' })).toThrow(/Environment Configuration Error/i);
    expect(() => parseEnv({ PORT: 'not-a-port' })).toThrow(/Environment Configuration Error/i);
  });

  it('enforces PostgreSQL DATABASE_URL and strong SESSION_SECRET in production', () => {
    expect(() =>
      validateProductionEnv({
        NODE_ENV: 'production',
        SESSION_SECRET: 'a'.repeat(40),
      })
    ).toThrow(/PRODUCTION DATABASE ERROR/i);

    expect(() =>
      validateProductionEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@host:5432/db',
        SESSION_SECRET: 'too-short',
      })
    ).toThrow(/PRODUCTION SECURITY ERROR/i);

    expect(() =>
      validateProductionEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@host:5432/db',
        SESSION_SECRET: 'aegis_fintech_session_hmac_secret_2026',
      })
    ).toThrow(/PRODUCTION SECURITY ERROR/i);

    const valid = validateProductionEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@host:5432/db?sslmode=require',
      SESSION_SECRET: 'x'.repeat(48),
    });
    expect(valid.isProduction).toBe(true);
  });

  it('never leaks raw credentials or secrets in getSafeEnvSummary()', () => {
    const rawSecret = 'super_secret_session_key_that_must_never_leak_2026';
    const rawDbPassword = 'db_password_never_leak_987654';
    const summary = getSafeEnvSummary({
      NODE_ENV: 'production',
      DATABASE_URL: `postgresql://admin:${rawDbPassword}@db.internal:5432/finance`,
      SESSION_SECRET: rawSecret,
      GEMINI_API_KEY: 'AIzaSyFakeSecretKey123456',
    });

    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain(rawSecret);
    expect(serialized).not.toContain(rawDbPassword);
    expect(serialized).not.toContain('AIzaSyFakeSecretKey123456');
    expect(summary.databaseTarget).toBe('postgresql://db.internal:5432/finance');
    expect(summary.sessionSecretConfigured).toBe(true);
    expect(summary.geminiConfigured).toBe(true);
  });
});
