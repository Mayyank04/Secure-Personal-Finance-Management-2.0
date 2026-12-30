import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { getEnvConfig } from '../config/env.js';
import { createRequestLogger } from '../core/logger.js';
import { db } from '../db.js';
import { getDatabaseAdapter } from '../database.js';
import { authRepository } from '../repositories/authRepository.js';
import type { UserSession } from '../types.js';

export const mfaChallengeTickets = new Map<string, { userId: string; expiresAt: number }>();
export const passwordResetTokens = new Map<
  string,
  { userId: string; expiresAt: number; used: boolean }
>();
export const emailVerificationTokens = new Map<
  string,
  { userId: string; expiresAt: number; used: boolean }
>();
export const revokedTokens = new Set<string>();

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

export function createSignedSessionToken(userId: string): {
  sessionId: string;
  token: string;
  expiresAt: number;
} {
  const secret = getSessionSecret();
  const sessionId = 'sess-' + crypto.randomBytes(8).toString('hex');
  const expiresAt = Date.now() + 24 * 3600 * 1000;
  const payload = `${userId}.${expiresAt}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const token = `tok.${payload}.${sig}`;
  return { sessionId, token, expiresAt };
}

export function verifySignedSessionToken(token: string): {
  valid: boolean;
  userId?: string;
  expiresAt?: number;
} {
  if (!token || typeof token !== 'string') return { valid: false };
  if (!token.startsWith('tok.')) return { valid: false };
  const parts = token.split('.');
  if (parts.length !== 4) return { valid: false };
  const [, userId, expiresAtStr, sig] = parts;
  const payload = `${userId}.${expiresAtStr}`;
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch {
    return { valid: false };
  }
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

export function createSignedMfaTicket(userId: string): string {
  const secret = getSessionSecret();
  const expiresAt = Date.now() + 5 * 60 * 1000;
  const payload = `${userId}.${expiresAt}`;
  const sig = crypto.createHmac('sha256', secret).update(`mfa:${payload}`).digest('hex');
  return `mfa-tkt.${payload}.${sig}`;
}

export function verifySignedMfaTicket(ticket: string): { valid: boolean; userId?: string } {
  if (!ticket || typeof ticket !== 'string') return { valid: false };
  if (!ticket.startsWith('mfa-tkt.')) {
    const memoryTicket = mfaChallengeTickets.get(ticket);
    if (memoryTicket && memoryTicket.expiresAt >= Date.now()) {
      return { valid: true, userId: memoryTicket.userId };
    }
    return { valid: false };
  }
  const parts = ticket.split('.');
  if (parts.length !== 4) return { valid: false };
  const [, userId, expiresAtStr, sig] = parts;
  const payload = `${userId}.${expiresAtStr}`;
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch {
    return { valid: false };
  }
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

export async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<Response | void> {
  const correlationId = (res.locals?.correlationId as string) || 'auth';
  const reqLogger = createRequestLogger(correlationId, 'authenticate');

  try {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7)
      : (req.headers['x-session-token'] as string) || (req.query.token as string);

    if (!token) {
      return res.status(401).json({ error: 'Unauthorized: Missing session authentication token.' });
    }

    if (revokedTokens.has(token)) {
      return res
        .status(401)
        .json({ error: 'Unauthorized: Session authentication token has been revoked.' });
    }

    const adapter = getDatabaseAdapter();

    const isRevoked = await adapter.isTokenRevoked(token);
    if (isRevoked) {
      revokedTokens.add(token);
      return res
        .status(401)
        .json({ error: 'Unauthorized: Session authentication token has been revoked.' });
    }

    let session = await authRepository.findSessionByToken(token);
    let userId = session?.userId;

    if (!session) {
      const verified = verifySignedSessionToken(token);
      if (verified.valid && verified.userId) {
        userId = verified.userId;
        session = {
          id: 'sess-' + crypto.randomBytes(8).toString('hex'),
          token,
          userId: verified.userId,
          device: req.headers['user-agent']?.includes('Mobile') ? 'Mobile Client' : 'Web Client',
          browser: 'API Client (HMAC Verified)',
          ip: req.ip || '127.0.0.1',
          location: 'Secured Session',
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
          expiresAt: verified.expiresAt || Date.now() + 24 * 3600 * 1000,
          isCurrent: true,
        } satisfies UserSession;
        await authRepository.persistSession(session).catch(() => {});
      }
    }

    if (!session || !userId) {
      return res
        .status(401)
        .json({ error: 'Unauthorized: Invalid or expired session token. Please sign in.' });
    }

    let user = await authRepository.findUserById(userId);
    if (!user && userId === 'usr-demo-fintech-01') {
      db.seedDemoAccount();
      user = db.users.get(userId) || null;
    }

    if (!user) {
      await authRepository.deleteSession(session.id).catch(() => {});
      return res.status(401).json({ error: 'Unauthorized: User account not found.' });
    }

    const now = Date.now();
    const timeoutMs = (user.sessionTimeoutMinutes || 30) * 60 * 1000;
    const lastActiveTime = new Date(session.lastActiveAt).getTime();

    if (now - lastActiveTime > timeoutMs) {
      await authRepository.deleteSession(session.id).catch(() => {});
      return res.status(401).json({
        error: `Session expired due to inactivity (${user.sessionTimeoutMinutes || 30} minutes). Please sign in again.`,
        code: 'SESSION_INACTIVITY_TIMEOUT',
      });
    }

    const updatedActiveAt = new Date().toISOString();
    session.lastActiveAt = updatedActiveAt;
    await adapter.updateSessionActivity(session.id, updatedActiveAt).catch(() => {});

    await adapter.hydrateUserTenantData(session.userId, db);

    (req as Request & { userId?: string; sessionId?: string }).userId = session.userId;
    (req as Request & { userId?: string; sessionId?: string }).sessionId = session.id;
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
