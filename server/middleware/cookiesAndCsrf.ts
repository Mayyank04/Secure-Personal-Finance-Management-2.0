import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { getEnvConfig } from '../config/env.js';
import { isOriginAllowed } from './securityHeaders.js';

export const SESSION_COOKIE_NAME = 'cl_session';
export const CSRF_COOKIE_NAME = 'cl_csrf';

export function parseCookies(req: Request): Record<string, string> {
  const raw = req.headers?.cookie;
  const cookies: Record<string, string> = {};
  if (!raw || typeof raw !== 'string') return cookies;

  const pairs = raw.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    let val = pair.slice(idx + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1);
    }
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function shouldUseSecureCookie(req: Request): boolean {
  const cfg = getEnvConfig();
  if (cfg.isProduction) return true;
  try {
    if ((req.socket as { encrypted?: boolean } | undefined)?.encrypted) return true;
  } catch {
    // mock requests in serverless harnesses may not attach a TCP socket
  }
  const proto = req.headers?.['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') {
    return true;
  }
  return false;
}

function serializeCookie(
  name: string,
  value: string,
  options: {
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: 'Strict' | 'Lax' | 'None';
    path?: string;
    maxAgeSeconds?: number;
    expires?: Date;
  }
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path || '/'}`);
  if (options.maxAgeSeconds !== undefined) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`);
  }
  if (options.expires) {
    parts.push(`Expires=${options.expires.toUTCString()}`);
  }
  if (options.httpOnly) {
    parts.push('HttpOnly');
  }
  if (options.secure) {
    parts.push('Secure');
  }
  parts.push(`SameSite=${options.sameSite || 'Lax'}`);
  return parts.join('; ');
}

function appendSetCookie(res: Response, cookieHeader: string): void {
  const anyRes = res as unknown as {
    getHeader?: (name: string) => unknown;
    setHeader?: (name: string, value: string | string[]) => void;
    headers?: Record<string, string | string[]>;
  };

  if (typeof anyRes.getHeader === 'function') {
    try {
      const existing = anyRes.getHeader('Set-Cookie');
      if (Array.isArray(existing)) {
        res.setHeader('Set-Cookie', [...existing.map(String), cookieHeader]);
      } else if (typeof existing === 'string' && existing.length > 0) {
        res.setHeader('Set-Cookie', [existing, cookieHeader]);
      } else {
        res.setHeader('Set-Cookie', [cookieHeader]);
      }
      return;
    } catch {
      // Fall through to lightweight mock response header map
    }
  }

  // Fallback for lightweight serverless mock responses in test harnesses
  if (typeof anyRes.setHeader === 'function') {
    const existing = anyRes.headers?.['set-cookie'];
    if (Array.isArray(existing)) {
      anyRes.setHeader('Set-Cookie', [...existing, cookieHeader] as unknown as string);
    } else if (typeof existing === 'string' && existing.length > 0) {
      anyRes.setHeader('Set-Cookie', [existing, cookieHeader] as unknown as string);
    } else {
      anyRes.setHeader('Set-Cookie', cookieHeader);
    }
  }
}

export function generateCsrfToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function ensureCsrfCookie(req: Request, res: Response): string {
  const cookies = parseCookies(req);
  const existing = cookies[CSRF_COOKIE_NAME];
  if (existing && /^[a-f0-9]{64}$/i.test(existing)) {
    return existing;
  }
  const csrfToken = generateCsrfToken();
  const secure = shouldUseSecureCookie(req);
  appendSetCookie(
    res,
    serializeCookie(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      secure,
      sameSite: 'Lax',
      path: '/',
      maxAgeSeconds: 24 * 3600,
    })
  );
  return csrfToken;
}

export function setAuthCookies(
  req: Request,
  res: Response,
  rawSessionToken: string,
  maxAgeSeconds = 24 * 3600
): string {
  const secure = shouldUseSecureCookie(req);
  const csrfToken = generateCsrfToken();

  appendSetCookie(
    res,
    serializeCookie(SESSION_COOKIE_NAME, rawSessionToken, {
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      path: '/',
      maxAgeSeconds,
    })
  );
  appendSetCookie(
    res,
    serializeCookie(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      secure,
      sameSite: 'Lax',
      path: '/',
      maxAgeSeconds,
    })
  );

  return csrfToken;
}

export function clearAuthCookies(req: Request, res: Response): void {
  const secure = shouldUseSecureCookie(req);
  const epoch = new Date(0);

  appendSetCookie(
    res,
    serializeCookie(SESSION_COOKIE_NAME, '', {
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      path: '/',
      maxAgeSeconds: 0,
      expires: epoch,
    })
  );
  appendSetCookie(
    res,
    serializeCookie(CSRF_COOKIE_NAME, '', {
      httpOnly: false,
      secure,
      sameSite: 'Lax',
      path: '/',
      maxAgeSeconds: 0,
      expires: epoch,
    })
  );
}

/**
 * Returns true when the caller is a browser client that relies on HttpOnly cookie auth
 * rather than programmatic non-browser Bearer tokens.
 */
export function isBrowserCookieClient(req: Request): boolean {
  const authMode = String(req.headers?.['x-auth-mode'] || '').toLowerCase();
  if (authMode === 'cookie') return true;
  // Real browser Fetch Metadata sends Sec-Fetch-Site alongside Sec-Fetch-Mode;
  // Node.js undici fetch() sends Sec-Fetch-Mode: cors without Sec-Fetch-Site.
  if (req.headers?.['sec-fetch-site'] && req.headers?.['sec-fetch-mode']) return true;
  return false;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function isSameHostOrigin(origin: string, hostHeader?: string): boolean {
  if (!hostHeader) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === hostHeader.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Double-submit CSRF protection + Origin/Referer verification for cookie-authenticated mutations.
 * Non-browser requests authenticating explicitly via Authorization: Bearer without relying on
 * ambient cookies are unaffected.
 */
export function csrfProtectionMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): Response | void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    return next();
  }

  const cookies = parseCookies(req);
  const hasSessionCookie = Boolean(cookies[SESSION_COOKIE_NAME]);
  const hasBearerHeader = Boolean(
    req.headers?.authorization?.startsWith('Bearer ') || req.headers?.['x-session-token']
  );

  // Enforce CSRF strictly whenever a state-changing request carries an ambient session cookie
  // and is not using an explicit non-ambient Bearer Authorization header.
  if (!hasSessionCookie || hasBearerHeader) {
    return next();
  }

  // 1. Validate Origin / Referer when present
  const originHeader = req.headers.origin;
  const refererHeader = req.headers.referer;
  const hostHeader = req.headers.host;

  if (originHeader) {
    if (!isOriginAllowed(originHeader) && !isSameHostOrigin(originHeader, hostHeader)) {
      return res.status(403).json({
        error: 'Cross-site request blocked: untrusted origin.',
        code: 'CSRF_ORIGIN_INVALID',
      });
    }
  } else if (refererHeader) {
    try {
      const refOrigin = new URL(refererHeader).origin;
      if (!isOriginAllowed(refOrigin) && !isSameHostOrigin(refOrigin, hostHeader)) {
        return res.status(403).json({
          error: 'Cross-site request blocked: untrusted referer.',
          code: 'CSRF_ORIGIN_INVALID',
        });
      }
    } catch {
      return res.status(403).json({
        error: 'Cross-site request blocked: malformed referer.',
        code: 'CSRF_ORIGIN_INVALID',
      });
    }
  }

  // 2. Verify double-submit CSRF cookie === X-CSRF-Token header in constant time
  const cookieCsrf = cookies[CSRF_COOKIE_NAME];
  const headerCsrf =
    (req.headers['x-csrf-token'] as string) || (req.headers['x-xsrf-token'] as string) || '';

  if (!cookieCsrf || !headerCsrf) {
    return res.status(403).json({
      error: 'Missing CSRF token for cookie-authenticated request.',
      code: 'CSRF_TOKEN_MISSING',
    });
  }

  const a = Buffer.from(cookieCsrf, 'utf8');
  const b = Buffer.from(headerCsrf, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).json({
      error: 'Invalid CSRF token. Please refresh the page and try again.',
      code: 'CSRF_TOKEN_INVALID',
    });
  }

  return next();
}
