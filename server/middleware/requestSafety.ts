import type { Request, Response, NextFunction } from 'express';
import { getEnvConfig } from '../config/env.js';
import { sendError } from '../core/http.js';
import { authenticate } from './authenticate.js';
import { authRepository } from '../repositories/authRepository.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function containsUnsafePayload(value: unknown, depth = 0): string | null {
  if (depth > 16) return 'PAYLOAD_NESTING_EXCEEDED';
  if (typeof value === 'string') {
    if (value.includes('\u0000')) return 'NULL_BYTE_NOT_ALLOWED';
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const reason = containsUnsafePayload(item, depth + 1);
      if (reason) return reason;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(key)) {
        return 'PROTOTYPE_POLLUTION_KEY_REJECTED';
      }
      const reason = containsUnsafePayload((value as Record<string, unknown>)[key], depth + 1);
      if (reason) return reason;
    }
  }
  return null;
}

/**
 * Rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`),
 * NUL bytes, and excessively nested JSON payloads before reaching route handlers.
 */
export function requestSafetyMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): Response | void {
  const queryReason = containsUnsafePayload(req.query);
  if (queryReason) {
    return sendError(
      res,
      400,
      queryReason,
      'Request query parameters contain invalid or unsafe values.'
    );
  }
  if (req.body !== undefined) {
    const bodyReason = containsUnsafePayload(req.body);
    if (bodyReason) {
      return sendError(
        res,
        400,
        bodyReason,
        'Request body contains invalid or unsafe keys/values.'
      );
    }
  }
  next();
}

/**
 * Explicit allowlist of public `/api/*` endpoints that may be reached without an authenticated session.
 * Every other `/api/*` path is denied by default unless authenticated.
 */
const PUBLIC_API_ROUTES: ReadonlyArray<{ methods: ReadonlySet<string>; path: string }> = [
  { methods: new Set(['GET']), path: '/api/live' },
  { methods: new Set(['GET']), path: '/api/health/live' },
  { methods: new Set(['GET']), path: '/api/ready' },
  { methods: new Set(['GET']), path: '/api/health/ready' },
  { methods: new Set(['GET']), path: '/api/health' },
  { methods: new Set(['GET']), path: '/api/exchange-rates' },
  { methods: new Set(['GET', 'POST']), path: '/api/currency/convert' },
  { methods: new Set(['GET']), path: '/api/docs' },
  { methods: new Set(['GET']), path: '/api/docs/' },
  { methods: new Set(['GET']), path: '/api/docs/openapi.json' },
  { methods: new Set(['GET']), path: '/api/auth/csrf' },
  { methods: new Set(['GET']), path: '/api/auth/session' },
  { methods: new Set(['POST']), path: '/api/auth/register' },
  { methods: new Set(['POST']), path: '/api/register' },
  { methods: new Set(['POST']), path: '/api/auth/login' },
  { methods: new Set(['POST']), path: '/api/login' },
  { methods: new Set(['POST']), path: '/api/auth/mfa/challenge' },
  { methods: new Set(['POST']), path: '/api/auth/logout' },
  { methods: new Set(['POST']), path: '/api/logout' },
  { methods: new Set(['POST']), path: '/api/auth/forgot-password' },
  { methods: new Set(['POST']), path: '/api/auth/reset-password' },
  { methods: new Set(['POST']), path: '/api/auth/verify-email' },
  { methods: new Set(['POST']), path: '/api/auth/demo-session' },
];

export function isPublicApiRoute(method: string, reqPath: string): boolean {
  const upperMethod = method.toUpperCase();
  const normalizedPath = reqPath.length > 1 ? reqPath.replace(/\/+$/, '') : reqPath;

  // Dev/test-only mail outbox capture route (strictly 404 in production)
  if (
    upperMethod === 'GET' &&
    normalizedPath === '/api/dev/mail-outbox' &&
    !getEnvConfig().isProduction
  ) {
    return true;
  }

  return PUBLIC_API_ROUTES.some(
    (entry) =>
      entry.methods.has(upperMethod) && (entry.path === reqPath || entry.path === normalizedPath)
  );
}

/**
 * Centralized deny-by-default authorization barrier for all `/api/*` paths.
 * Unknown paths are NOT bypassed here unless matched explicitly by the public allowlist;
 * if an endpoint is authenticated and does not exist, `notFoundApiHandler` returns JSON 404.
 * Note: For public non-existent `/api/*` discovery probes without auth, callers receive 401
 * or 404 cleanly without executing any domain handler.
 */
export function requireRole(...allowedRoles: ReadonlyArray<'USER' | 'ADMIN' | 'AUDITOR'>) {
  const roleSet = new Set(allowedRoles);
  return async (req: Request, res: Response, next: NextFunction): Promise<Response | void> => {
    const userId = (req as Request & { userId?: string }).userId;
    if (!userId) {
      return sendError(res, 401, 'UNAUTHORIZED', 'Authentication is required.');
    }
    const user = await authRepository.findUserById(userId);
    if (!user || !roleSet.has(user.role)) {
      return sendError(
        res,
        403,
        'FORBIDDEN_INSUFFICIENT_ROLE',
        'Forbidden: You do not have permission to perform this action.'
      );
    }
    next();
  };
}

/**
 * Reusable deny-by-default middleware wrapper for routers/controllers.
 * Runs `authenticate` unless the request matches the explicit public API allowlist.
 */
export function denyByDefaultApiAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<Response | void> | void {
  if (!req.path.startsWith('/api')) {
    return next();
  }
  if (req.method.toUpperCase() === 'OPTIONS') {
    return next();
  }
  if (isPublicApiRoute(req.method, req.path)) {
    return next();
  }
  // If already authenticated earlier in the chain, continue
  if ((req as Request & { userId?: string }).userId) {
    return next();
  }
  return authenticate(req, res, next);
}

/**
 * Helper to verify that a loaded resource strictly belongs to the authenticated user.
 */
export function assertResourceOwnership<T extends { userId: string }>(
  resource: T | null | undefined,
  userId: string
): resource is T {
  return Boolean(resource && resource.userId === userId);
}
