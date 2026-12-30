import { describe, it, expect, beforeEach } from 'vitest';
import {
  ValidationError,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ConflictError,
  RateLimitError,
  ServiceUnavailableError,
} from '../../server/core/errors.js';
import {
  parsePositiveAmount,
  parseNonNegativeAmount,
  isValidIsoDate,
  parsePaginationParams,
} from '../../server/core/http.js';
import { isOriginAllowed } from '../../server/middleware/securityHeaders.js';
import { resetEnvConfigCache } from '../../server/config/env.js';

describe('Core Errors, HTTP Parsers & CORS Policy', () => {
  beforeEach(() => {
    resetEnvConfigCache();
  });

  it('constructs typed operational AppError subclasses with expected status codes', () => {
    expect(new ValidationError('bad input').statusCode).toBe(400);
    expect(new AuthenticationError().statusCode).toBe(401);
    expect(new AuthorizationError().statusCode).toBe(403);
    expect(new NotFoundError().statusCode).toBe(404);
    expect(new ConflictError('duplicate').statusCode).toBe(409);
    const rate = new RateLimitError('slow down', 45);
    expect(rate.statusCode).toBe(429);
    expect(rate.retryAfterSeconds).toBe(45);
    expect(new ServiceUnavailableError().statusCode).toBe(503);
  });

  it('validates positive, non-negative, ISO date, and pagination parameters', () => {
    expect(parsePositiveAmount(123.456)).toEqual({ value: 123.46 });
    expect(parsePositiveAmount(0).error).toBeDefined();
    expect(parsePositiveAmount(-5).error).toBeDefined();
    expect(parseNonNegativeAmount(0)).toEqual({ value: 0 });
    expect(parseNonNegativeAmount(-1).error).toBeDefined();
    expect(isValidIsoDate('2026-08-15')).toBe(true);
    expect(isValidIsoDate('15/08/2026')).toBe(false);
    expect(parsePaginationParams({ page: '-2', limit: '500' }, 15, 100)).toEqual({
      page: 1,
      limit: 100,
      offset: 0,
    });
  });

  it('enforces strict dot-boundary and protocol matching on wildcard CORS rules', () => {
    const prev = process.env.ALLOWED_ORIGINS;
    process.env.ALLOWED_ORIGINS = 'https://*.cipherledger.app,http://localhost:3002';
    resetEnvConfigCache();

    try {
      expect(isOriginAllowed('http://localhost:3002')).toBe(true);
      expect(isOriginAllowed('https://staging.cipherledger.app')).toBe(true);
      // Must reject protocol downgrade
      expect(isOriginAllowed('http://staging.cipherledger.app')).toBe(false);
      // Must reject dotless suffix lookalike domain
      expect(isOriginAllowed('https://evil-cipherledger.app')).toBe(false);
      // Must reject unrelated domain
      expect(isOriginAllowed('https://attacker.com')).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.ALLOWED_ORIGINS;
      else process.env.ALLOWED_ORIGINS = prev;
      resetEnvConfigCache();
    }
  });
});
