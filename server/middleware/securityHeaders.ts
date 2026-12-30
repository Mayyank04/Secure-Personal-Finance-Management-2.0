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

export function clientIpMiddleware(req: Request, _res: Response, next: NextFunction): void {
  try {
    const forwarded = req.headers['x-forwarded-for'];
    const ip =
      typeof forwarded === 'string'
        ? forwarded.split(',')[0].trim()
        : (req.headers['x-real-ip'] as string) || req.socket?.remoteAddress || '127.0.0.1';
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

export function isOriginAllowed(origin: string): boolean {
  if (!origin) return false;
  const configured = getEnvConfig().allowedOrigins;
  const allowedList = configured.length > 0 ? configured : DEFAULT_ALLOWED_ORIGINS;

  return allowedList.some((allowed) => {
    if (allowed === origin || allowed === '*') return true;
    if (allowed.startsWith('https://*.') || allowed.startsWith('http://*.')) {
      const expectedProtocol = allowed.startsWith('https://') ? 'https:' : 'http:';
      const suffix = allowed.slice(allowed.indexOf('*.') + 1); // ".example.com"
      try {
        const parsed = new URL(origin);
        if (parsed.protocol !== expectedProtocol) return false;
        return parsed.hostname.endsWith(suffix) && parsed.hostname.length > suffix.length;
      } catch {
        return false;
      }
    }
    return false;
  });
}

export function corsMiddleware(req: Request, res: Response, next: NextFunction): Response | void {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  } else if (!origin) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-session-token, x-requested-with, x-request-id, x-correlation-id, x-csrf-token, x-auth-mode, idempotency-key, x-idempotency-key'
  );
  res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id, Idempotent-Replayed');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  next();
}

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  if (req.path.startsWith('/api/auth') || req.path.startsWith('/api/security')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }
  if (getEnvConfig().isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}
