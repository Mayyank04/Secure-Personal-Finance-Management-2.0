import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { getEnvConfig } from '../config/env.js';
import { createRequestLogger } from '../core/logger.js';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../database.js';
import { authRepository } from '../repositories/authRepository.js';
import { parseCookies, SESSION_COOKIE_NAME } from './cookiesAndCsrf.js';

const INSECURE_DEV_FALLBACK_SECRET = 'aegis_fintech_session_hmac_secret_2026';

export function getSessionSecret(): string {
  const cfg = getEnvConfig();
  const secret = cfg.sessionSecret;

  if (cfg.isProduction) {
    if (
      !secret ||
      secret.trim() === '' ||
      secret === INSECURE_DEV_FALLBACK_SECRET ||
      secret.length < 32
    ) {
      throw new Error(
        'Missing or invalid SESSION_SECRET in production environment. A cryptographically strong secret of at least 32 characters is required in Vercel environment variables.'
      );
    }
    return secret;
  }

  if (!secret) {
    return INSECURE_DEV_FALLBACK_SECRET;
  }
  return secret;
}

/**
 * Generates a high-entropy opaque session token bound to a unique session ID.
 * The raw token is returned only to the client (via HttpOnly cookie / initial non-browser API auth);
 * only its SHA-256 digest is persisted in PostgreSQL/SQLite.
 */
export function createSignedSessionToken(userId: string): {
  sessionId: string;
  token: string;
  expiresAt: number;
} {
  const secret = getSessionSecret();
  const sessionId = 'sess-' + crypto.randomBytes(12).toString('hex');
  const nonce = crypto.randomBytes(24).toString('hex');
  const expiresAt = Date.now() + 24 * 3600 * 1000;
  const payload = `${sessionId}.${userId}.${expiresAt}.${nonce}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const token = `tok.${payload}.${sig}`;
  return { sessionId, token, expiresAt };
}

export function verifySignedSessionToken(token: string): {
  valid: boolean;
  sessionId?: string;
  userId?: string;
  expiresAt?: number;
} {
  if (!token || typeof token !== 'string') return { valid: false };
  if (!token.startsWith('tok.')) return { valid: false };
  const parts = token.split('.');
  // Support both Phase 03 6-part tokens (`tok.<sessId>.<userId>.<exp>.<nonce>.<sig>`)
  // and legacy 4-part tokens (`tok.<userId>.<exp>.<sig>`)
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch {
    return { valid: false };
  }

  if (parts.length === 6) {
    const [, sessionId, userId, expiresAtStr, nonce, sig] = parts;
    const payload = `${sessionId}.${userId}.${expiresAtStr}.${nonce}`;
    const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return { valid: false };
    }
    const expiresAt = parseInt(expiresAtStr, 10);
    if (isNaN(expiresAt) || Date.now() > expiresAt) return { valid: false };
    return { valid: true, sessionId, userId, expiresAt };
  }

  if (parts.length === 4) {
    const [, userId, expiresAtStr, sig] = parts;
    const payload = `${userId}.${expiresAtStr}`;
    const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return { valid: false };
    }
    const expiresAt = parseInt(expiresAtStr, 10);
    if (isNaN(expiresAt) || Date.now() > expiresAt) return { valid: false };
    return { valid: true, userId, expiresAt };
  }

  return { valid: false };
}

export function createSignedMfaTicket(userId: string): string {
  const secret = getSessionSecret();
  const nonce = crypto.randomBytes(16).toString('hex');
  const expiresAt = Date.now() + 5 * 60 * 1000;
  const payload = `${userId}.${expiresAt}.${nonce}`;
  const sig = crypto.createHmac('sha256', secret).update(`mfa:${payload}`).digest('hex');
  return `mfa-tkt.${payload}.${sig}`;
}

export function verifySignedMfaTicket(ticket: string): { valid: boolean; userId?: string } {
  if (!ticket || typeof ticket !== 'string' || !ticket.startsWith('mfa-tkt.')) {
    return { valid: false };
  }
  const parts = ticket.split('.');
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch {
    return { valid: false };
  }

  if (parts.length === 5) {
    const [, userId, expiresAtStr, nonce, sig] = parts;
    const payload = `${userId}.${expiresAtStr}.${nonce}`;
    const expectedSig = crypto.createHmac('sha256', secret).update(`mfa:${payload}`).digest('hex');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return { valid: false };
    }
    const expiresAt = parseInt(expiresAtStr, 10);
    if (isNaN(expiresAt) || Date.now() > expiresAt) return { valid: false };
    return { valid: true, userId };
  }

  return { valid: false };
}

/**
 * Extracts session token from HttpOnly cookie (`cl_session`) or explicit Bearer/header.
 * Query string tokens (`?token=...`) are explicitly rejected to prevent URL/log/Referer leakage.
 */
export function extractSessionToken(req: Request): string | undefined {
  const cookies = parseCookies(req);
  if (cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
  }
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7).trim() || undefined;
  }
  const headerToken = req.headers['x-session-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  return undefined;
}

export async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<Response | void> {
  const correlationId = (res.locals?.correlationId as string) || 'auth';
  const reqLogger = createRequestLogger(correlationId, 'authenticate');

  try {
    const token = extractSessionToken(req);

    if (!token) {
      return res.status(401).json({
        error: 'Unauthorized: Missing session authentication token.',
        code: 'AUTH_TOKEN_MISSING',
      });
    }

    const adapter = getDatabaseAdapter();

    // 1. Check persistent revocation registry (hashed token)
    const isRevoked = await adapter.isTokenRevoked(token);
    if (isRevoked) {
      return res.status(401).json({
        error: 'Unauthorized: Session authentication token has been revoked.',
        code: 'SESSION_REVOKED',
      });
    }

    // 2. Authoritative database session lookup (never resurrect deleted/revoked sessions from HMAC alone)
    const session = await authRepository.findSessionByToken(token);
    if (!session || !session.userId || session.revokedAt) {
      return res.status(401).json({
        error: 'Unauthorized: Invalid or expired session token. Please sign in.',
        code: 'SESSION_INVALID',
      });
    }

    // 3. Enforce absolute session expiration
    const now = Date.now();
    if (session.expiresAt && now > session.expiresAt) {
      await authRepository
        .revokeSessionById(session.id, session.userId, 'SESSION_EXPIRED')
        .catch(() => {});
      return res.status(401).json({
        error: 'Session expired. Please sign in again.',
        code: 'SESSION_EXPIRED',
      });
    }

    // 4. Resolve authoritative user record
    const cfg = getEnvConfig();
    let user = await authRepository.findUserById(session.userId);
    if (!user && session.userId === 'usr-demo-fintech-01' && (!cfg.isProduction || cfg.demoMode)) {
      db.seedDemoAccount();
      user = db.users.get(session.userId) || null;
    }

    if (!user) {
      await authRepository.deleteSession(session.id).catch(() => {});
      return res.status(401).json({
        error: 'Unauthorized: User account not found.',
        code: 'USER_NOT_FOUND',
      });
    }

    // 5. Enforce sliding inactivity timeout
    const timeoutMs =
      (user.sessionTimeoutMinutes || cfg.defaultSessionTimeoutMinutes || 30) * 60 * 1000;
    const lastActiveTime = new Date(session.lastActiveAt).getTime();

    if (Number.isFinite(lastActiveTime) && now - lastActiveTime > timeoutMs) {
      await authRepository
        .revokeSessionById(session.id, session.userId, 'SESSION_INACTIVITY_TIMEOUT')
        .catch(() => {});
      return res.status(401).json({
        error: `Session expired due to inactivity (${user.sessionTimeoutMinutes || 30} minutes). Please sign in again.`,
        code: 'SESSION_INACTIVITY_TIMEOUT',
      });
    }

    const updatedActiveAt = new Date().toISOString();
    session.lastActiveAt = updatedActiveAt;
    await adapter.updateSessionActivity(session.id, updatedActiveAt).catch(() => {});

    await adapter.hydrateUserTenantData(session.userId, db);

    const authReq = req as Request & {
      userId?: string;
      sessionId?: string;
      sessionToken?: string;
    };
    authReq.userId = session.userId;
    authReq.sessionId = session.id;
    authReq.sessionToken = token;
    next();
  } catch (err: unknown) {
    reqLogger.error('Authentication middleware validation error', { err });
    return res.status(503).json({
      error:
        'Service Unavailable: Unable to complete authentication check due to a database service error.',
      code: 'DATABASE_UNAVAILABLE',
    });
  }
}
