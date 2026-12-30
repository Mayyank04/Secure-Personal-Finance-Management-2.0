import type { Request, Response, NextFunction } from 'express';
import { getEnvConfig } from '../config/env.js';

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:3002',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:3002',
  'http://127.0.0.1:5173',
];

function normalizeIp(raw: string | undefined): string {
  if (!raw) return '127.0.0.1';
  const trimmed = raw.trim();
  if (!trimmed) return '127.0.0.1';
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

/**
 * Resolves the authoritative client IP respecting configured trusted proxy hops.
 * - When `trustProxyHops === 0` (direct/unproxied), X-Forwarded-For is IGNORED so clients
 *   cannot spoof arbitrary IPs to bypass IP-based rate limits.
 * - When `trustProxyHops > 0` (e.g. `1` behind Vercel's edge proxy), uses the hop inserted
 *   by the trusted proxy (`ips[length - trustProxyHops]`), never the spoofable leftmost entry.
 */
export function resolveTrustedClientIp(req: Request): string {
  const hops = getEnvConfig().trustProxyHops;
  const socketIp = normalizeIp(req.socket?.remoteAddress);

  if (hops <= 0) {
    return socketIp;
  }

  // Vercel edge injects x-vercel-forwarded-for from the trusted edge node
  const vercelFwd = req.headers?.['x-vercel-forwarded-for'];
  if (typeof vercelFwd === 'string' && vercelFwd.trim()) {
    const parts = vercelFwd
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return normalizeIp(parts[Math.max(0, parts.length - hops)]);
    }
  }

  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const parts = forwarded
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return normalizeIp(parts[Math.max(0, parts.length - hops)]);
    }
  }

  const realIp = req.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return normalizeIp(realIp);
  }

  return socketIp;
}

export function clientIpMiddleware(req: Request, _res: Response, next: NextFunction): void {
  try {
    const ip = resolveTrustedClientIp(req);
    Object.defineProperty(req, 'ip', {
      value: ip,
      configurable: true,
      writable: true,
    });
  } catch {
    // ignore read-only property edge cases
  }
  next();
}

export function vercelBodyNormalizerMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  if (req.body && typeof req.body === 'object') {
    (req as Request & { _body?: boolean })._body = true;
  } else if (typeof req.body === 'string' && req.body.trim().startsWith('{')) {
    try {
      req.body = JSON.parse(req.body);
      (req as Request & { _body?: boolean })._body = true;
    } catch {
      // let express.json or route handler reject malformed JSON
    }
  }
  next();
}

/**
 * Strictly validates CORS origins.
 * Wildcard "*" is NEVER accepted for credentialed origins.
 * Subdomain patterns (`https://*.example.com`) require exact protocol match and dot-boundary match.
 */
export function isOriginAllowed(origin: string): boolean {
  if (!origin || typeof origin !== 'string') return false;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
    if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
      return false;
    }
  } catch {
    return false;
  }

  const canonicalOrigin = parsedOrigin.origin;
  const configured = getEnvConfig().allowedOrigins;
  const allowedList = configured.length > 0 ? configured : DEFAULT_ALLOWED_ORIGINS;

  return allowedList.some((rawAllowed) => {
    const allowed = rawAllowed.trim();
    if (!allowed || allowed === '*') {
      // Strictly reject wildcard "*" to protect credentialed cookies
      return false;
    }
    if (allowed === canonicalOrigin) {
      return true;
    }
    if (allowed.startsWith('https://*.') || allowed.startsWith('http://*.')) {
      const expectedProtocol = allowed.startsWith('https://') ? 'https:' : 'http:';
      const suffix = allowed.slice(allowed.indexOf('*.') + 1).toLowerCase(); // ".example.com"
      if (parsedOrigin.protocol !== expectedProtocol) return false;
      const host = parsedOrigin.hostname.toLowerCase();
      return host.endsWith(suffix) && host.length > suffix.length;
    }
    return false;
  });
}

export function corsMiddleware(req: Request, res: Response, next: NextFunction): Response | void {
  const origin = req.headers.origin;
  const originTrusted = Boolean(origin && isOriginAllowed(origin));

  if (origin) {
    res.setHeader('Vary', 'Origin');
    if (originTrusted) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-session-token, x-requested-with, x-request-id, x-correlation-id, x-csrf-token, x-auth-mode, idempotency-key, x-idempotency-key'
  );
  res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id, Idempotent-Replayed');
  res.setHeader('Access-Control-Max-Age', '600');

  if (req.method === 'OPTIONS') {
    if (origin && !originTrusted) {
      return res.status(403).json({
        error: 'CORS preflight blocked: origin is not allowed.',
        code: 'CORS_ORIGIN_DENIED',
      });
    }
    return res.status(204).end();
  }
  next();
}

const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const DOCS_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'";
const APP_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; manifest-src 'self'; connect-src 'self' https://api.exchangerate-api.com https://open.er-api.com; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  const cfg = getEnvConfig();
  const reqPath = req.path || '';

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

  if (reqPath.startsWith('/api/docs')) {
    res.setHeader('Content-Security-Policy', DOCS_CSP);
  } else if (reqPath.startsWith('/api')) {
    res.setHeader('Content-Security-Policy', API_CSP);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  } else {
    res.setHeader('Content-Security-Policy', APP_CSP);
    if (reqPath === '/sw.js') {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Service-Worker-Allowed', '/');
    } else if (reqPath === '/manifest.webmanifest') {
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    }
  }

  if (cfg.isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
  next();
}
