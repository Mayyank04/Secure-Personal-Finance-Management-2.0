import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import { getEnvConfig } from '../config/env.js';
import { createRequestLogger } from '../core/logger.js';
import { normalizeCurrency } from '../core/money.js';
import { db } from '../db.js';
import { blockchainAdapter } from '../blockchain.js';
import { persistentSqlite, getDatabaseAdapter } from '../database.js';
import {
  hashPassword,
  verifyPassword,
  needsPasswordRehash,
  validatePasswordStrength,
  generateBase32Secret,
  encryptMfaSecret,
  buildOtpAuthUri,
  verifyTOTPWithStep,
  generateRecoveryCodes,
  generateLocalQrDataUri,
  generateSecureToken,
  hashOpaqueToken,
} from '../security.js';
import {
  authenticate,
  createSignedSessionToken,
  createSignedMfaTicket,
  verifySignedMfaTicket,
  extractSessionToken,
} from '../middleware/authenticate.js';
import {
  setAuthCookies,
  clearAuthCookies,
  ensureCsrfCookie,
  isBrowserCookieClient,
} from '../middleware/cookiesAndCsrf.js';
import { validateBody } from '../middleware/validate.js';
import { onboardingSchema } from '../validation/apiSchemas.js';
import { authRepository } from '../repositories/authRepository.js';
import { normalizeEmail, buildDefaultProfile, toPublicUser } from '../services/authService.js';
import {
  sendVerificationEmail,
  sendPasswordResetEmail,
  getCapturedEmails,
} from '../services/emailService.js';
import type { User, UserProfile, UserSession } from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
  sessionId?: string;
  sessionToken?: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Precomputed dummy Argon2id hash used to normalize timing when login targets a non-existent account
const DUMMY_TIMING_HASH = hashPassword('CipherLedger#DummyTimingEqualizer!2026').hash;

function buildSessionRecord(
  req: Request,
  userId: string,
  sessionId: string,
  token: string,
  expiresAt: number,
  ip: string,
  rotatedFromSessionId?: string
): UserSession {
  const nowIso = new Date().toISOString();
  const ua = String(req.headers['user-agent'] || 'Modern Web Client');
  return {
    id: sessionId,
    token,
    userId,
    device: ua.includes('Mobile') ? 'Mobile Device' : 'Desktop Workstation',
    browser: ua.slice(0, 120),
    ip,
    location: 'Primary Secured Location',
    createdAt: nowIso,
    lastActiveAt: nowIso,
    expiresAt,
    isCurrent: true,
    rotatedFromSessionId,
  };
}

async function verifyMfaFactorForUser(
  user: User,
  rawCode: unknown
): Promise<{ valid: boolean; method?: 'TOTP' | 'RECOVERY_CODE'; code?: string; error?: string }> {
  const inputCode = String(rawCode ?? '').trim();
  if (!inputCode) {
    return {
      valid: false,
      code: 'MFA_CODE_REQUIRED',
      error: 'A 6-digit authenticator code or single-use recovery code is required.',
    };
  }

  const adapter = getDatabaseAdapter();

  if (/^\d{6}$/.test(inputCode) && user.mfaSecret) {
    const totpResult = verifyTOTPWithStep(inputCode, user.mfaSecret, 1, 30);
    if (totpResult.valid && totpResult.matchedStep !== undefined) {
      const claimed = await adapter.claimTotpTimeStepAtomic(user.id, totpResult.matchedStep);
      if (!claimed) {
        return {
          valid: false,
          code: 'TOTP_REPLAY_DETECTED',
          error:
            'This verification code has already been used. Please wait for the next 30-second code.',
        };
      }
      user.mfaLastUsedStep = totpResult.matchedStep;
      return { valid: true, method: 'TOTP' };
    }
  }

  const recoveryResult = await adapter.consumeRecoveryCodeAtomic(user.id, inputCode);
  if (recoveryResult.valid) {
    const refreshed = await authRepository.findUserById(user.id);
    if (refreshed) {
      user.mfaRecoveryCodes = refreshed.mfaRecoveryCodes;
    }
    return { valid: true, method: 'RECOVERY_CODE' };
  }

  return {
    valid: false,
    code: 'INVALID_MFA_CODE',
    error: 'Invalid MFA verification code or recovery key.',
  };
}

function formatSessionAuthPayload(
  req: Request,
  res: Response,
  rawToken: string,
  extra: Record<string, unknown>
): Record<string, unknown> {
  const csrfToken = setAuthCookies(req, res, rawToken);
  if (isBrowserCookieClient(req)) {
    return {
      ...extra,
      authenticated: true,
      csrfToken,
    };
  }
  return {
    ...extra,
    authenticated: true,
    token: rawToken,
    csrfToken,
  };
}

export const authController = Router();

authController.get('/api/auth/csrf', (req, res) => {
  const csrfToken = ensureCsrfCookie(req, res);
  return res.json({ csrfToken });
});

/**
 * Non-throwing session status probe for browser SPA bootstrap via HttpOnly cookies.
 * Returns HTTP 200 `{ authenticated: false, csrfToken }` when unauthenticated so
 * initial landing visits incur zero browser 401 console noise.
 */
authController.get('/api/auth/session', async (req, res) => {
  const csrfToken = ensureCsrfCookie(req, res);
  try {
    const token = extractSessionToken(req);
    if (!token) {
      return res.json({ authenticated: false, csrfToken });
    }
    const adapter = getDatabaseAdapter();
    if (await adapter.isTokenRevoked(token)) {
      clearAuthCookies(req, res);
      return res.json({ authenticated: false, csrfToken: ensureCsrfCookie(req, res) });
    }
    const session = await authRepository.findSessionByToken(token);
    if (
      !session ||
      !session.userId ||
      session.revokedAt ||
      (session.expiresAt && Date.now() > session.expiresAt)
    ) {
      return res.json({ authenticated: false, csrfToken });
    }
    const user = await authRepository.findUserById(session.userId);
    if (!user) {
      return res.json({ authenticated: false, csrfToken });
    }
    const cfg = getEnvConfig();
    const timeoutMs =
      (user.sessionTimeoutMinutes || cfg.defaultSessionTimeoutMinutes || 30) * 60 * 1000;
    const lastActive = new Date(session.lastActiveAt).getTime();
    if (Number.isFinite(lastActive) && Date.now() - lastActive > timeoutMs) {
      await authRepository
        .revokeSessionById(session.id, session.userId, 'SESSION_INACTIVITY_TIMEOUT')
        .catch(() => {});
      clearAuthCookies(req, res);
      return res.json({ authenticated: false, csrfToken: ensureCsrfCookie(req, res) });
    }
    await adapter.hydrateUserTenantData(session.userId, db);
    const profile =
      (await authRepository.findProfileByUserId(user.id)) || buildDefaultProfile(user.id, 'INR');
    return res.json({
      authenticated: true,
      user: toPublicUser(user, true),
      profile,
      csrfToken,
    });
  } catch {
    return res.json({ authenticated: false, csrfToken });
  }
});

// Development/test-only mail capture inspection endpoint (strictly disabled in production)
authController.get('/api/dev/mail-outbox', (req, res) => {
  const cfg = getEnvConfig();
  if (cfg.isProduction || cfg.emailProvider !== 'capture') {
    return res.status(404).json({ error: 'Not found.' });
  }
  const emailFilter = typeof req.query.email === 'string' ? req.query.email : undefined;
  return res.json({
    provider: 'capture',
    emails: getCapturedEmails(emailFilter),
  });
});

authController.post(
  ['/api/auth/register', '/api/register', '/auth/register', '/register'],
  async (req, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'register'), 'auth');
    try {
      const ip = req.ip || '127.0.0.1';
      const adapter = getDatabaseAdapter();
      const registerLimit =
        process.env.NODE_ENV !== 'production' && process.env.IS_E2E_TEST === 'true' ? 60 : 15;
      const rateCheck = await adapter.checkRateLimit(`register:${ip}`, registerLimit, 60000);
      if (!rateCheck.allowed) {
        return res.status(429).json({
          error: `Too many registration attempts. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
          code: 'RATE_LIMIT_EXCEEDED',
        });
      }

      const { email, password, name, currency = 'INR' } = req.body || {};
      if (!email || !password || !name) {
        return res.status(400).json({
          error: 'Name, email, and password are required.',
          code: 'MISSING_REQUIRED_FIELDS',
        });
      }

      if (typeof email !== 'string' || typeof password !== 'string' || typeof name !== 'string') {
        return res.status(400).json({
          error: 'Invalid input format.',
          code: 'INVALID_INPUT_FORMAT',
        });
      }

      const normalizedEmail = normalizeEmail(email);
      if (!EMAIL_REGEX.test(normalizedEmail)) {
        return res.status(400).json({
          error: 'Please enter a valid email address.',
          code: 'INVALID_EMAIL',
        });
      }

      const strength = validatePasswordStrength(password);
      if (!strength.isValid) {
        return res.status(400).json({
          error: strength.error,
          code: 'WEAK_PASSWORD',
        });
      }

      let safeCurrency = 'INR';
      try {
        safeCurrency = normalizeCurrency(String(currency || 'INR'));
      } catch {
        safeCurrency = 'INR';
      }

      let existingInDb: User | null = null;
      try {
        existingInDb = await authRepository.findUserByEmailStrict(normalizedEmail);
      } catch (dbErr: unknown) {
        const e = dbErr as { message?: string; code?: string };
        reqLogger.error('Database query error while checking existing user by email', {
          code: e?.code,
          message: e?.message,
        });
        return res.status(503).json({
          error:
            'Database service is temporarily unavailable. Please verify DATABASE_URL connectivity.',
          code: 'DATABASE_QUERY_ERROR',
        });
      }

      if (existingInDb) {
        return res.status(409).json({
          error: 'An account with this email address already exists.',
          code: 'DUPLICATE_EMAIL',
        });
      }

      const userId = 'usr-' + crypto.randomBytes(8).toString('hex');
      const { hash, salt } = hashPassword(password);
      const nowIso = new Date().toISOString();

      const newUser: User = {
        id: userId,
        email: normalizedEmail,
        name: name.trim(),
        passwordHash: hash,
        salt,
        role: 'USER',
        mfaEnabled: false,
        isEmailVerified: false,
        sessionTimeoutMinutes: getEnvConfig().defaultSessionTimeoutMinutes || 30,
        passwordChangedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastLoginAt: nowIso,
        lastLoginIp: ip,
      };

      const newProfile: UserProfile = buildDefaultProfile(userId, safeCurrency);

      try {
        await authRepository.createUserAndProfile(newUser, newProfile);
      } catch (saveErr: unknown) {
        const e = saveErr as { message?: string; code?: string };
        reqLogger.error('Database write error while creating user and profile', {
          code: e?.code,
          message: e?.message,
        });
        if (e?.code === '23505' || e?.message?.includes('UNIQUE')) {
          return res.status(409).json({
            error: 'An account with this email address already exists.',
            code: 'DUPLICATE_EMAIL',
          });
        }
        return res.status(503).json({
          error: 'Failed to write user account to persistent storage.',
          code: 'DATABASE_WRITE_ERROR',
        });
      }

      try {
        blockchainAdapter.registerUserIdentity(userId);
      } catch (bcErr: unknown) {
        reqLogger.warn('Blockchain ledger anchor warning during registration', { err: bcErr });
      }

      // Persist SHA-256 hash of single-use verification token and dispatch via email service.
      // Never return raw verification tokens in API responses.
      const verifyToken = generateSecureToken(32);
      const verifyExpiresAt = Date.now() + 24 * 3600 * 1000;
      try {
        await adapter.saveEmailVerificationToken(verifyToken, userId, verifyExpiresAt);
      } catch (tokenErr: unknown) {
        reqLogger.warn('Non-critical verification token save warning', { err: tokenErr });
      }

      const emailResult = await sendVerificationEmail({
        to: normalizedEmail,
        name: newUser.name,
        token: verifyToken,
      });

      let sessionTokenData;
      try {
        sessionTokenData = createSignedSessionToken(userId);
      } catch (secErr: unknown) {
        reqLogger.error('Session secret configuration error during registration', { err: secErr });
        return res.status(503).json({
          error:
            'Server authentication configuration incomplete. Missing SESSION_SECRET in Vercel environment variables.',
          code: 'MISSING_SESSION_SECRET',
        });
      }

      const { sessionId, token: sessionToken, expiresAt: sessionExpiresAt } = sessionTokenData;
      const newSession = buildSessionRecord(
        req,
        userId,
        sessionId,
        sessionToken,
        sessionExpiresAt,
        ip
      );

      try {
        await authRepository.persistSession(newSession);
      } catch (sessErr: unknown) {
        reqLogger.error('Database session persist error during registration', { err: sessErr });
        return res.status(503).json({
          error: 'Failed to initialize secure session in persistent storage.',
          code: 'SESSION_PERSIST_ERROR',
        });
      }

      try {
        db.recordAuditEvent({
          userId,
          eventType: 'USER_REGISTERED',
          description: `Account created for ${newUser.email} with Argon2id cryptography.`,
          ipAddress: ip,
        });
      } catch {
        // non-blocking audit log
      }

      return res.status(201).json(
        formatSessionAuthPayload(req, res, sessionToken, {
          message: emailResult.blocked
            ? 'Registration successful. Live email verification delivery is awaiting email provider configuration.'
            : 'Registration successful. Please check your email to verify your address.',
          emailDelivery: {
            delivered: emailResult.delivered,
            blocked: emailResult.blocked,
            provider: emailResult.provider,
          },
          user: toPublicUser(newUser),
          profile: newProfile,
        })
      );
    } catch (err: unknown) {
      reqLogger.error('Unhandled registration error', { err });
      return res
        .status(500)
        .json({ error: 'We could not complete your registration. Please try again.' });
    }
  }
);

authController.post(
  ['/api/auth/login', '/api/login', '/auth/login', '/login'],
  async (req, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'login'), 'auth');
    try {
      const ip = req.ip || '127.0.0.1';
      const adapter = getDatabaseAdapter();
      const ipRateCheck = await adapter.checkRateLimit(`login-ip:${ip}`, 30, 60000);
      if (!ipRateCheck.allowed) {
        return res.status(429).json({
          error: `Too many sign in attempts. Please try again in ${ipRateCheck.retryAfterSeconds} seconds.`,
          code: 'RATE_LIMIT_EXCEEDED',
        });
      }

      const { email, password } = req.body || {};
      if (!email || !password) {
        return res.status(400).json({
          error: 'Email and password are required.',
          code: 'MISSING_CREDENTIALS',
        });
      }

      if (typeof email !== 'string' || typeof password !== 'string') {
        return res.status(400).json({
          error: 'Invalid input format.',
          code: 'INVALID_INPUT_FORMAT',
        });
      }

      const normalizedEmail = normalizeEmail(email);
      const emailKey = hashOpaqueToken(normalizedEmail).slice(7, 39);
      const acctRateCheck = await adapter.checkRateLimit(`login-acct:${emailKey}`, 6, 60000);
      if (!acctRateCheck.allowed) {
        return res.status(429).json({
          error: `Too many sign in attempts for this account. Please try again in ${acctRateCheck.retryAfterSeconds} seconds.`,
          code: 'RATE_LIMIT_EXCEEDED',
        });
      }

      let user: User | null = null;
      try {
        user = await authRepository.findUserByEmailStrict(normalizedEmail);
      } catch (dbErr: unknown) {
        reqLogger.error('Database query error while retrieving user for login', { err: dbErr });
        return res.status(503).json({
          error: 'Database service is temporarily unavailable. Please try again in a few moments.',
          code: 'DATABASE_QUERY_ERROR',
        });
      }

      if (!user) {
        // Equalize timing against email enumeration
        verifyPassword(password, DUMMY_TIMING_HASH, '');
        return res.status(401).json({
          error: 'Invalid email or password.',
          code: 'INVALID_CREDENTIALS',
        });
      }

      if (!verifyPassword(password, user.passwordHash, user.salt)) {
        return res.status(401).json({
          error: 'Invalid email or password.',
          code: 'INVALID_CREDENTIALS',
        });
      }

      // Transparent upgrade of legacy PBKDF2 hashes to Argon2id on verified login
      const userPatch: Partial<User> & { id: string } = { id: user.id };
      if (needsPasswordRehash(user.passwordHash)) {
        const upgraded = hashPassword(password);
        user.passwordHash = upgraded.hash;
        user.salt = upgraded.salt;
        userPatch.passwordHash = upgraded.hash;
        userPatch.salt = upgraded.salt;
      }

      // Transparent encryption of legacy plaintext MFA secrets
      if (user.mfaSecret && !user.mfaSecret.startsWith('enc:v1:')) {
        user.mfaSecret = encryptMfaSecret(user.mfaSecret);
        userPatch.mfaSecret = user.mfaSecret;
      }

      if (user.mfaEnabled) {
        if (Object.keys(userPatch).length > 1) {
          await authRepository.updateUser(userPatch).catch(() => {});
        }
        const mfaTicket = createSignedMfaTicket(user.id);
        const mfaExpiresAt = Date.now() + 5 * 60 * 1000;
        await adapter.saveMfaChallengeTicket(mfaTicket, user.id, mfaExpiresAt);

        return res.json({
          mfaRequired: true,
          mfaTicket,
          email: user.email,
          message:
            'Multi-Factor Authentication required. Please enter your 6-digit TOTP code or recovery key.',
        });
      }

      user.lastLoginAt = new Date().toISOString();
      user.lastLoginIp = ip;
      userPatch.lastLoginAt = user.lastLoginAt;
      userPatch.lastLoginIp = user.lastLoginIp;
      try {
        await authRepository.updateUser(userPatch);
      } catch (updateErr: unknown) {
        reqLogger.warn('Non-fatal user activity update warning', { err: updateErr });
      }

      let sessionTokenData;
      try {
        sessionTokenData = createSignedSessionToken(user.id);
      } catch (secErr: unknown) {
        reqLogger.error('Session secret configuration error during login', { err: secErr });
        return res.status(503).json({
          error:
            'Server authentication configuration incomplete. Missing SESSION_SECRET in Vercel environment variables.',
          code: 'MISSING_SESSION_SECRET',
        });
      }

      // Session fixation prevention: rotate any pre-existing session cookie/token
      const existingToken = extractSessionToken(req);
      let priorSessionId: string | undefined;
      if (existingToken) {
        const priorSession = await authRepository
          .findSessionByToken(existingToken)
          .catch(() => null);
        priorSessionId = priorSession?.id;
      }

      const { sessionId, token: sessionToken, expiresAt: sessionExpiresAt } = sessionTokenData;
      const newSession = buildSessionRecord(
        req,
        user.id,
        sessionId,
        sessionToken,
        sessionExpiresAt,
        ip,
        priorSessionId
      );

      await authRepository.rotateSession(priorSessionId, newSession, 'LOGIN_SESSION_ROTATION');

      try {
        await adapter.hydrateUserTenantData(user.id, db);
      } catch (hydrateErr: unknown) {
        reqLogger.warn('Non-fatal tenant data hydration warning during login', { err: hydrateErr });
      }

      let profile: UserProfile | null = await authRepository.findProfileByUserId(user.id);
      if (!profile) {
        profile = buildDefaultProfile(user.id, 'INR');
        authRepository.createProfileBestEffort(profile).catch((profSaveErr: unknown) => {
          reqLogger.warn('Non-fatal fallback profile creation warning', { err: profSaveErr });
        });
      }

      try {
        db.recordAuditEvent({
          userId: user.id,
          eventType: 'USER_LOGIN_SUCCESS',
          description: 'Authenticated successfully with Argon2id password verification.',
          ipAddress: ip,
        });
      } catch {
        // non-blocking audit log
      }

      return res.json(
        formatSessionAuthPayload(req, res, sessionToken, {
          message: 'Authentication successful',
          user: toPublicUser(user),
          profile,
        })
      );
    } catch (err: unknown) {
      reqLogger.error('Unhandled login exception', { err });
      return res.status(500).json({
        error: 'We could not sign you in. Please try again.',
        code: 'LOGIN_INTERNAL_ERROR',
      });
    }
  }
);

authController.post('/api/auth/mfa/challenge', async (req, res) => {
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'mfa'), 'auth');
  try {
    const ip = req.ip || '127.0.0.1';
    const adapter = getDatabaseAdapter();
    const rateCheck = await adapter.checkRateLimit(`mfa-challenge:${ip}`, 10, 60000);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        error: `Too many MFA attempts. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
        code: 'RATE_LIMIT_EXCEEDED',
      });
    }

    const { mfaTicket, code } = req.body || {};
    if (!mfaTicket || !code) {
      return res.status(400).json({
        error: 'MFA challenge ticket and verification code are required.',
        code: 'MISSING_MFA_FIELDS',
      });
    }

    const ticketStr = String(mfaTicket);
    const ticketRateKey = hashOpaqueToken(ticketStr).slice(7, 39);
    const ticketRateCheck = await adapter.checkRateLimit(`mfa-ticket:${ticketRateKey}`, 5, 300000);
    if (!ticketRateCheck.allowed) {
      await adapter.consumeMfaChallengeTicket(ticketStr).catch(() => {});
      return res.status(429).json({
        error: 'Too many failed MFA attempts for this challenge. Please sign in again.',
        code: 'MFA_CHALLENGE_LOCKED',
      });
    }

    const sigCheck = verifySignedMfaTicket(ticketStr);
    const dbTicket = await adapter.getMfaChallengeTicket(ticketStr);
    if (
      !sigCheck.valid ||
      !sigCheck.userId ||
      !dbTicket ||
      dbTicket.expiresAt < Date.now() ||
      dbTicket.userId !== sigCheck.userId
    ) {
      await adapter.consumeMfaChallengeTicket(ticketStr).catch(() => {});
      return res.status(401).json({
        error: 'MFA challenge ticket expired or invalid. Please sign in again.',
        code: 'MFA_TICKET_INVALID',
      });
    }

    const user = await authRepository.findUserById(dbTicket.userId);
    if (!user || !user.mfaEnabled || !user.mfaSecret) {
      await adapter.consumeMfaChallengeTicket(ticketStr).catch(() => {});
      return res.status(401).json({
        error: 'MFA configuration not found for user.',
        code: 'MFA_NOT_CONFIGURED',
      });
    }

    const factorResult = await verifyMfaFactorForUser(user, code);
    if (!factorResult.valid) {
      return res.status(401).json({
        error: factorResult.error || 'Invalid MFA verification code or recovery key.',
        code: factorResult.code || 'INVALID_MFA_CODE',
      });
    }

    // Atomically consume the MFA ticket so concurrent replay with the same ticket cannot create 2 sessions
    const consumedTicket = await adapter.consumeMfaChallengeTicketAtomic(ticketStr);
    if (!consumedTicket) {
      return res.status(401).json({
        error: 'MFA challenge ticket has already been used or expired. Please sign in again.',
        code: 'MFA_TICKET_CONSUMED',
      });
    }

    user.lastLoginAt = new Date().toISOString();
    user.lastLoginIp = ip;
    await authRepository
      .updateUser({ id: user.id, lastLoginAt: user.lastLoginAt, lastLoginIp: user.lastLoginIp })
      .catch(() => {});

    let sessionTokenData;
    try {
      sessionTokenData = createSignedSessionToken(user.id);
    } catch (secErr: unknown) {
      reqLogger.error('Session secret configuration error during MFA challenge', { err: secErr });
      return res.status(503).json({
        error:
          'Server authentication configuration incomplete. Missing SESSION_SECRET in Vercel environment variables.',
        code: 'MISSING_SESSION_SECRET',
      });
    }

    const existingToken = extractSessionToken(req);
    let priorSessionId: string | undefined;
    if (existingToken) {
      const priorSession = await authRepository.findSessionByToken(existingToken).catch(() => null);
      priorSessionId = priorSession?.id;
    }

    const { sessionId, token: sessionToken, expiresAt: sessionExpiresAt } = sessionTokenData;
    const newSession = buildSessionRecord(
      req,
      user.id,
      sessionId,
      sessionToken,
      sessionExpiresAt,
      ip,
      priorSessionId
    );
    await authRepository.rotateSession(priorSessionId, newSession, 'MFA_SESSION_ROTATION');
    await adapter.hydrateUserTenantData(user.id, db);

    const profile: UserProfile | null = await authRepository.findProfileByUserId(user.id);

    db.recordAuditEvent({
      userId: user.id,
      eventType:
        factorResult.method === 'RECOVERY_CODE'
          ? 'MFA_RECOVERY_CODE_USED'
          : 'USER_LOGIN_MFA_SUCCESS',
      description:
        factorResult.method === 'RECOVERY_CODE'
          ? `Authenticated via single-use recovery code. ${(user.mfaRecoveryCodes || []).length} codes remaining.`
          : 'Authenticated successfully via RFC 6238 TOTP with replay protection.',
      ipAddress: ip,
    });

    return res.json(
      formatSessionAuthPayload(req, res, sessionToken, {
        message: 'MFA verification successful',
        user: toPublicUser(user),
        profile,
      })
    );
  } catch (err: unknown) {
    reqLogger.error('MFA challenge verification failed', { err });
    return res.status(500).json({ error: 'MFA challenge verification failed.' });
  }
});

authController.post('/api/auth/demo-session', async (req, res) => {
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'demo'), 'auth');
  try {
    const cfg = getEnvConfig();
    if (cfg.isProduction && !cfg.demoMode) {
      return res.status(403).json({
        error:
          'Demo login is disabled in production environments without explicit DEMO_MODE=true configuration.',
        code: 'DEMO_MODE_DISABLED',
      });
    }

    const demoUserId = 'usr-demo-fintech-01';
    let demoUser = await authRepository.findUserById(demoUserId);

    if (!demoUser) {
      db.seedDemoAccount();
      demoUser = db.users.get(demoUserId) || null;
      if (demoUser) {
        const demoProfile = db.profiles.get(demoUserId) || buildDefaultProfile(demoUserId, 'INR');
        await authRepository.createUserAndProfile(demoUser, demoProfile).catch(() => {});
      }
    }

    if (!demoUser) {
      return res.status(500).json({ error: 'Failed to initialize demo session.' });
    }

    let sessionTokenData;
    try {
      sessionTokenData = createSignedSessionToken(demoUserId);
    } catch (secErr: unknown) {
      reqLogger.error('Session secret configuration error during demo session', { err: secErr });
      return res.status(503).json({
        error:
          'Server authentication configuration incomplete. Missing SESSION_SECRET in Vercel environment variables.',
        code: 'MISSING_SESSION_SECRET',
      });
    }

    const { sessionId, token: sessionToken, expiresAt } = sessionTokenData;
    const newSession: UserSession = {
      id: sessionId,
      token: sessionToken,
      userId: demoUserId,
      device: 'Demo Mode Session (Isolated Sandbox)',
      browser: String(req.headers['user-agent'] || 'Modern Web Browser').slice(0, 120),
      ip: req.ip || '127.0.0.1',
      location: 'Demo Sandbox Instance',
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      expiresAt,
      isCurrent: true,
    };
    await authRepository.persistSession(newSession);

    const profile =
      (await authRepository.findProfileByUserId(demoUserId)) || db.profiles.get(demoUserId) || null;

    return res.json(
      formatSessionAuthPayload(req, res, sessionToken, {
        message: 'Explicit demo mode session created.',
        isDemoMode: true,
        user: {
          ...toPublicUser(demoUser),
          isEmailVerified: true,
        },
        profile,
      })
    );
  } catch (err: unknown) {
    reqLogger.error('Failed to initialize demo session', { err });
    return res.status(500).json({ error: 'Failed to initialize demo session.' });
  }
});

authController.post(
  ['/api/auth/logout', '/api/logout', '/auth/logout', '/logout'],
  async (req, res) => {
    const token = extractSessionToken(req);

    if (token) {
      const adapter = getDatabaseAdapter();
      const session = await authRepository.findSessionByToken(token).catch(() => null);
      const userId = session?.userId;

      await adapter.revokeToken(token, userId, 'USER_LOGOUT').catch(() => {});
      await adapter.deleteSessionByToken(token).catch(() => {});

      if (session) {
        await authRepository.deleteSession(session.id).catch(() => {});
        persistentSqlite.deleteSession(session.id);
        db.recordAuditEvent({
          userId: session.userId,
          eventType: 'USER_LOGOUT',
          description: 'Session terminated and revoked on client sign out.',
          ipAddress: req.ip,
        });
      }
    }
    clearAuthCookies(req, res);
    return res.json({ message: 'Logged out successfully.' });
  }
);

authController.get(
  ['/api/auth/me', '/api/me', '/auth/me', '/me'],
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'me'), 'auth');
    const userId = req.userId!;
    const user = await authRepository.findUserById(userId);

    if (!user) {
      return res.status(404).json({ error: 'User account not found.', code: 'USER_NOT_FOUND' });
    }

    let profile: UserProfile | null = await authRepository.findProfileByUserId(userId);
    if (!profile) {
      profile = buildDefaultProfile(user.id, 'INR');
      authRepository.createProfileBestEffort(profile).catch((profSaveErr: unknown) => {
        reqLogger.warn('Non-fatal fallback profile creation warning in /me', { err: profSaveErr });
      });
    }

    const csrfToken = ensureCsrfCookie(req, res);
    return res.json({
      user: toPublicUser(user, true),
      profile,
      csrfToken,
    });
  }
);

authController.post(
  '/api/auth/password/change',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'pwd-change'), 'auth');
    try {
      const userId = req.userId!;
      const ip = req.ip || '127.0.0.1';
      const { currentPassword, newPassword, mfaCode } = req.body || {};
      const user = await authRepository.findUserById(userId);

      if (!user) return res.status(404).json({ error: 'User not found' });
      if (!currentPassword || !newPassword) {
        return res.status(400).json({
          error: 'Current password and new password are required.',
          code: 'MISSING_REQUIRED_FIELDS',
        });
      }

      if (!verifyPassword(String(currentPassword), user.passwordHash, user.salt)) {
        return res.status(401).json({
          error: 'Current password verification failed.',
          code: 'REAUTH_FAILED',
        });
      }

      // Require second-factor reauthentication if MFA is enabled
      if (user.mfaEnabled) {
        const mfaCheck = await verifyMfaFactorForUser(user, mfaCode);
        if (!mfaCheck.valid) {
          return res.status(401).json({
            error: mfaCheck.error || 'MFA reauthentication is required to change your password.',
            code: mfaCheck.code || 'MFA_REAUTH_REQUIRED',
          });
        }
      }

      if (String(currentPassword) === String(newPassword)) {
        return res.status(400).json({
          error: 'New password must be different from your current password.',
          code: 'PASSWORD_UNCHANGED',
        });
      }

      const strength = validatePasswordStrength(String(newPassword));
      if (!strength.isValid) {
        return res.status(400).json({ error: strength.error, code: 'WEAK_PASSWORD' });
      }

      const { hash, salt } = hashPassword(String(newPassword));
      const nowIso = new Date().toISOString();
      await authRepository.updateUser({
        id: userId,
        passwordHash: hash,
        salt,
        passwordChangedAt: nowIso,
        updatedAt: nowIso,
      });

      // Rotate current session and revoke all other active sessions across devices
      const rotated = createSignedSessionToken(userId);
      const rotatedSession = buildSessionRecord(
        req,
        userId,
        rotated.sessionId,
        rotated.token,
        rotated.expiresAt,
        ip,
        req.sessionId
      );
      await authRepository.rotateSession(
        req.sessionId,
        rotatedSession,
        'PASSWORD_CHANGED_ROTATION'
      );
      const revokedOthers = await authRepository.revokeAllSessions(
        userId,
        rotated.sessionId,
        'PASSWORD_CHANGED_OTHER_DEVICES'
      );

      db.recordAuditEvent({
        userId,
        eventType: 'PASSWORD_CHANGED',
        description: `Password changed with Argon2id. Current session rotated; ${revokedOthers} other device sessions revoked.`,
        ipAddress: ip,
      });

      return res.json(
        formatSessionAuthPayload(req, res, rotated.token, {
          message:
            'Password updated successfully. Session rotated and other device sessions revoked.',
          revokedOtherSessionsCount: revokedOthers,
        })
      );
    } catch (err: unknown) {
      reqLogger.error('Failed to update password', { err });
      return res.status(500).json({ error: 'Failed to update password.' });
    }
  }
);

authController.post('/api/auth/forgot-password', async (req, res) => {
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'forgot'), 'auth');
  try {
    const ip = req.ip || '127.0.0.1';
    const adapter = getDatabaseAdapter();
    const rateCheck = await adapter.checkRateLimit(`forgot-ip:${ip}`, 6, 300000);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        error: `Too many password reset requests. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
        code: 'RATE_LIMIT_EXCEEDED',
      });
    }

    const { email } = req.body || {};
    if (!email || typeof email !== 'string' || !EMAIL_REGEX.test(normalizeEmail(email))) {
      return res.status(400).json({
        error: 'Please enter a valid email address.',
        code: 'INVALID_EMAIL',
      });
    }

    const normalized = normalizeEmail(email);
    const emailHashKey = hashOpaqueToken(normalized).slice(7, 39);
    const acctLimit = await adapter.checkRateLimit(`forgot-acct:${emailHashKey}`, 4, 300000);
    if (!acctLimit.allowed) {
      // Return generic 200 to prevent account enumeration via per-email rate limit discrepancy
      return res.json({
        message:
          'If an account exists with this email, password reset instructions have been dispatched.',
      });
    }

    const user = await authRepository.findUserByEmailStrict(normalized);

    if (user) {
      const resetToken = generateSecureToken(32);
      const expiresAt = Date.now() + 15 * 60 * 1000;
      await adapter.savePasswordResetToken(resetToken, user.id, expiresAt);

      await sendPasswordResetEmail({
        to: user.email,
        name: user.name,
        token: resetToken,
      });

      db.recordAuditEvent({
        userId: user.id,
        eventType: 'PASSWORD_RESET_REQUESTED',
        description: 'Single-use password reset token issued with 15-minute expiration.',
        ipAddress: ip,
      });
    } else {
      // Small constant-work token generation so non-existent email path does not short-circuit noticeably
      generateSecureToken(32);
    }

    // Strictly generic response: NEVER return resetToken or indicate account existence
    return res.json({
      message:
        'If an account exists with this email, password reset instructions have been dispatched.',
    });
  } catch (err: unknown) {
    reqLogger.error('Failed to process password reset request', { err });
    return res.status(500).json({ error: 'Failed to process password reset request.' });
  }
});

authController.post('/api/auth/reset-password', async (req, res) => {
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'reset'), 'auth');
  try {
    const ip = req.ip || '127.0.0.1';
    const adapter = getDatabaseAdapter();
    const rateCheck = await adapter.checkRateLimit(`reset-ip:${ip}`, 10, 300000);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        error: `Too many password reset attempts. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
        code: 'RATE_LIMIT_EXCEEDED',
      });
    }

    const { token, newPassword } = req.body || {};
    if (!token || !newPassword || typeof token !== 'string' || typeof newPassword !== 'string') {
      return res.status(400).json({
        error: 'Reset token and new password are required.',
        code: 'MISSING_REQUIRED_FIELDS',
      });
    }

    // Validate password strength before consuming token
    const strength = validatePasswordStrength(newPassword);
    if (!strength.isValid) {
      return res.status(400).json({ error: strength.error, code: 'WEAK_PASSWORD' });
    }

    // Atomic single-use token consumption prevents concurrent double-use
    const consumed = await adapter.consumePasswordResetTokenAtomic(token);
    if (!consumed) {
      return res.status(400).json({
        error: 'Password reset token is invalid, expired, or already used.',
        code: 'INVALID_RESET_TOKEN',
      });
    }

    const user = await authRepository.findUserById(consumed.userId);
    if (!user) {
      return res.status(400).json({
        error: 'Password reset token is invalid, expired, or already used.',
        code: 'INVALID_RESET_TOKEN',
      });
    }

    const { hash, salt } = hashPassword(newPassword);
    const nowIso = new Date().toISOString();
    await authRepository.updateUser({
      id: user.id,
      passwordHash: hash,
      salt,
      passwordChangedAt: nowIso,
      updatedAt: nowIso,
    });

    // Documented policy: password recovery invalidates ALL existing sessions across all devices
    const revokedCount = await authRepository.revokeAllSessions(
      user.id,
      undefined,
      'PASSWORD_RESET_REVOKE_ALL'
    );
    clearAuthCookies(req, res);

    db.recordAuditEvent({
      userId: user.id,
      eventType: 'PASSWORD_RESET_COMPLETED',
      description: `Password reset completed via single-use token. Revoked ${revokedCount} active sessions across all devices.`,
      ipAddress: ip,
    });

    return res.json({
      message:
        'Password has been reset successfully. All active sessions have been revoked. Please sign in with your new password.',
      revokedSessionsCount: revokedCount,
    });
  } catch (err: unknown) {
    reqLogger.error('Failed to reset password', { err });
    return res.status(500).json({ error: 'Failed to reset password.' });
  }
});

authController.post('/api/auth/verify-email', async (req, res) => {
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'verify-email'), 'auth');
  try {
    const ip = req.ip || '127.0.0.1';
    const adapter = getDatabaseAdapter();
    const rateCheck = await adapter.checkRateLimit(`verify-email:${ip}`, 15, 300000);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        error: `Too many verification attempts. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
        code: 'RATE_LIMIT_EXCEEDED',
      });
    }

    const { token } = req.body || {};
    if (!token || typeof token !== 'string') {
      return res.status(400).json({
        error: 'Verification token is required.',
        code: 'MISSING_VERIFICATION_TOKEN',
      });
    }

    // Atomic single-use consumption guarantees concurrent requests cannot double-consume
    const consumed = await adapter.consumeEmailVerificationTokenAtomic(token);
    if (!consumed) {
      return res.status(400).json({
        error: 'Email verification token is invalid, expired, or already used.',
        code: 'INVALID_VERIFICATION_TOKEN',
      });
    }

    const user = await authRepository.findUserById(consumed.userId);
    if (!user) {
      return res.status(400).json({
        error: 'Email verification token is invalid, expired, or already used.',
        code: 'INVALID_VERIFICATION_TOKEN',
      });
    }

    await authRepository.updateUser({
      id: user.id,
      isEmailVerified: true,
      updatedAt: new Date().toISOString(),
    });

    db.recordAuditEvent({
      userId: user.id,
      eventType: 'EMAIL_VERIFIED',
      description: `Email ${user.email} verified via atomic single-use token.`,
      ipAddress: ip,
    });

    return res.json({ message: 'Email address verified successfully.', isEmailVerified: true });
  } catch (err: unknown) {
    reqLogger.error('Email verification failed', { err });
    return res.status(500).json({ error: 'Email verification failed.' });
  }
});

authController.post(
  '/api/auth/resend-verification',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'resend'), 'auth');
    try {
      const userId = req.userId!;
      const adapter = getDatabaseAdapter();
      const rateCheck = await adapter.checkRateLimit(`resend-verify:${userId}`, 4, 300000);
      if (!rateCheck.allowed) {
        return res.status(429).json({
          error: `Too many verification email requests. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
          code: 'RATE_LIMIT_EXCEEDED',
        });
      }

      const user = await authRepository.findUserById(userId);
      if (!user) return res.status(404).json({ error: 'User not found' });

      if (user.isEmailVerified) {
        return res.json({
          message: 'Your email address is already verified.',
          isEmailVerified: true,
        });
      }

      const verifyToken = generateSecureToken(32);
      const expiresAt = Date.now() + 24 * 3600 * 1000;
      await adapter.saveEmailVerificationToken(verifyToken, userId, expiresAt);

      const emailResult = await sendVerificationEmail({
        to: user.email,
        name: user.name,
        token: verifyToken,
      });

      // Never return raw verificationToken in API responses
      return res.json({
        message: emailResult.blocked
          ? 'Verification token generated, but live email delivery is awaiting email provider configuration.'
          : 'Verification email dispatched.',
        emailDelivery: {
          delivered: emailResult.delivered,
          blocked: emailResult.blocked,
          provider: emailResult.provider,
        },
      });
    } catch (err: unknown) {
      reqLogger.error('Failed to resend verification email', { err });
      return res.status(500).json({ error: 'Failed to resend verification email.' });
    }
  }
);

authController.post(
  '/api/security/mfa/setup',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'mfa-setup'), 'auth');
    try {
      const userId = req.userId!;
      const user = await authRepository.findUserById(userId);
      if (!user) return res.status(404).json({ error: 'User not found' });

      const secret = generateBase32Secret(32);
      const encryptedPendingSecret = encryptMfaSecret(secret);
      const { rawCodes, hashedCodes } = generateRecoveryCodes(8);
      const otpAuthUrl = buildOtpAuthUri(user.email, secret, 'CipherLedger AI');
      const qrCodeUri = await generateLocalQrDataUri(otpAuthUrl);
      const pendingExpiresAt = Date.now() + 15 * 60 * 1000;

      // Persist encrypted pending secret & salted recovery code hashes durably in PostgreSQL
      await authRepository.updateUser({
        id: userId,
        pendingMfaSecret: encryptedPendingSecret,
        pendingMfaRecoveryCodes: hashedCodes,
        pendingMfaExpiresAt: pendingExpiresAt,
      });

      return res.json({
        secret,
        otpAuthUrl,
        recoveryCodes: rawCodes,
        qrCodeUri,
        expiresInSeconds: 900,
      });
    } catch (err: unknown) {
      reqLogger.error('Failed to initiate MFA setup', { err });
      return res.status(500).json({ error: 'Failed to initiate MFA setup.' });
    }
  }
);

authController.post(
  '/api/security/mfa/verify',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'mfa-verify'), 'auth');
    try {
      const ip = req.ip || '127.0.0.1';
      const userId = req.userId!;
      const adapter = getDatabaseAdapter();
      const rateCheck = await adapter.checkRateLimit(`mfa-verify:${userId}`, 6, 60000);
      if (!rateCheck.allowed) {
        return res.status(429).json({
          error: `Too many verification attempts. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
          code: 'RATE_LIMIT_EXCEEDED',
        });
      }

      const { code } = req.body || {};
      const user = await authRepository.findUserById(userId);
      if (!user) return res.status(404).json({ error: 'User not found' });

      const cleanCode = String(code || '').trim();
      if (!cleanCode || !/^\d{6}$/.test(cleanCode)) {
        return res.status(400).json({
          error: 'Please enter a valid 6-digit numeric TOTP code.',
          code: 'INVALID_TOTP_FORMAT',
        });
      }

      // Strictly use server-persisted encrypted pending MFA secret (never trust client-supplied secrets)
      if (
        !user.pendingMfaSecret ||
        (user.pendingMfaExpiresAt && Date.now() > user.pendingMfaExpiresAt)
      ) {
        return res.status(400).json({
          error: 'No active MFA setup in progress or setup expired. Please start setup again.',
          code: 'MFA_SETUP_EXPIRED',
        });
      }

      const verification = verifyTOTPWithStep(cleanCode, user.pendingMfaSecret, 1, 30);
      if (!verification.valid || verification.matchedStep === undefined) {
        return res.status(400).json({
          error:
            'Invalid verification code. Please enter the current 6-digit code from your authenticator app.',
          code: 'INVALID_TOTP_CODE',
        });
      }

      const nowIso = new Date().toISOString();
      await authRepository.updateUser({
        id: userId,
        mfaEnabled: true,
        mfaSecret: user.pendingMfaSecret,
        mfaRecoveryCodes: user.pendingMfaRecoveryCodes || [],
        pendingMfaSecret: undefined,
        pendingMfaRecoveryCodes: undefined,
        pendingMfaExpiresAt: undefined,
        mfaLastUsedStep: verification.matchedStep,
        updatedAt: nowIso,
      });

      // Rotate session upon MFA enrollment
      const rotated = createSignedSessionToken(userId);
      const rotatedSession = buildSessionRecord(
        req,
        userId,
        rotated.sessionId,
        rotated.token,
        rotated.expiresAt,
        ip,
        req.sessionId
      );
      await authRepository.rotateSession(req.sessionId, rotatedSession, 'MFA_ENABLED_ROTATION');

      db.recordAuditEvent({
        userId,
        eventType: 'MFA_ENABLED',
        description:
          'RFC 6238 TOTP Multi-Factor Authentication activated with AES-256-GCM encrypted secret and replay protection.',
        ipAddress: ip,
      });

      return res.json(
        formatSessionAuthPayload(req, res, rotated.token, {
          success: true,
          mfaEnabled: true,
          message: 'Multi-Factor Authentication (RFC 6238 TOTP) verified and activated.',
        })
      );
    } catch (err: unknown) {
      reqLogger.error('Failed to verify MFA activation', { err });
      return res.status(500).json({ error: 'Failed to verify MFA activation.' });
    }
  }
);

authController.post(
  '/api/security/mfa/disable',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(
      String(res.locals.correlationId || 'mfa-disable'),
      'auth'
    );
    try {
      const userId = req.userId!;
      const ip = req.ip || '127.0.0.1';
      const { password, mfaCode } = req.body || {};
      const user = await authRepository.findUserById(userId);

      if (!user) return res.status(404).json({ error: 'User not found' });
      if (!password) {
        return res.status(400).json({
          error: 'Password is required to disable Multi-Factor Authentication.',
          code: 'REAUTH_PASSWORD_REQUIRED',
        });
      }

      if (!verifyPassword(String(password), user.passwordHash, user.salt)) {
        return res.status(401).json({
          error: 'Password re-authentication failed.',
          code: 'REAUTH_FAILED',
        });
      }

      // Require second-factor reauthentication before disabling active MFA
      if (user.mfaEnabled) {
        const factorCheck = await verifyMfaFactorForUser(user, mfaCode);
        if (!factorCheck.valid) {
          return res.status(401).json({
            error:
              factorCheck.error || 'Current TOTP code or recovery code is required to disable MFA.',
            code: factorCheck.code || 'MFA_REAUTH_REQUIRED',
          });
        }
      }

      await authRepository.updateUser({
        id: userId,
        mfaEnabled: false,
        mfaSecret: undefined,
        mfaRecoveryCodes: undefined,
        pendingMfaSecret: undefined,
        pendingMfaRecoveryCodes: undefined,
        pendingMfaExpiresAt: undefined,
        mfaLastUsedStep: undefined,
        updatedAt: new Date().toISOString(),
      });

      const rotated = createSignedSessionToken(userId);
      const rotatedSession = buildSessionRecord(
        req,
        userId,
        rotated.sessionId,
        rotated.token,
        rotated.expiresAt,
        ip,
        req.sessionId
      );
      await authRepository.rotateSession(req.sessionId, rotatedSession, 'MFA_DISABLED_ROTATION');

      db.recordAuditEvent({
        userId,
        eventType: 'MFA_DISABLED',
        description:
          'Multi-Factor Authentication disabled following password and second-factor re-authentication.',
        ipAddress: ip,
      });

      return res.json(
        formatSessionAuthPayload(req, res, rotated.token, {
          success: true,
          mfaEnabled: false,
          message: 'Multi-Factor Authentication has been disabled.',
        })
      );
    } catch (err: unknown) {
      reqLogger.error('Failed to disable MFA', { err });
      return res.status(500).json({ error: 'Failed to disable MFA.' });
    }
  }
);

authController.post(
  '/api/security/mfa/recovery-codes/regenerate',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'mfa-regen'), 'auth');
    try {
      const userId = req.userId!;
      const ip = req.ip || '127.0.0.1';
      const { password, mfaCode } = req.body || {};
      const user = await authRepository.findUserById(userId);

      if (!user) return res.status(404).json({ error: 'User not found' });
      if (!user.mfaEnabled || !user.mfaSecret) {
        return res.status(400).json({
          error: 'MFA must be enabled before regenerating recovery codes.',
          code: 'MFA_NOT_ENABLED',
        });
      }

      if (!password || !verifyPassword(String(password), user.passwordHash, user.salt)) {
        return res.status(401).json({
          error: 'Password re-authentication failed.',
          code: 'REAUTH_FAILED',
        });
      }

      const totpCheck = verifyTOTPWithStep(String(mfaCode || '').trim(), user.mfaSecret, 1, 30);
      if (!totpCheck.valid || totpCheck.matchedStep === undefined) {
        return res.status(401).json({
          error: 'A valid current 6-digit TOTP code is required to regenerate recovery codes.',
          code: 'MFA_REAUTH_REQUIRED',
        });
      }

      const adapter = getDatabaseAdapter();
      const claimed = await adapter.claimTotpTimeStepAtomic(userId, totpCheck.matchedStep);
      if (!claimed) {
        return res.status(401).json({
          error:
            'This verification code has already been used. Please wait for the next 30-second code.',
          code: 'TOTP_REPLAY_DETECTED',
        });
      }

      const { rawCodes, hashedCodes } = generateRecoveryCodes(8);
      await authRepository.updateUser({
        id: userId,
        mfaRecoveryCodes: hashedCodes,
        mfaLastUsedStep: totpCheck.matchedStep,
      });

      db.recordAuditEvent({
        userId,
        eventType: 'MFA_RECOVERY_CODES_REGENERATED',
        description: 'Regenerated 8 single-use high-entropy MFA recovery codes.',
        ipAddress: ip,
      });

      return res.json({
        recoveryCodes: rawCodes,
        message:
          'New single-use recovery codes generated. Previous unused recovery codes are now invalid.',
      });
    } catch (err: unknown) {
      reqLogger.error('Failed to regenerate MFA recovery codes', { err });
      return res.status(500).json({ error: 'Failed to regenerate recovery codes.' });
    }
  }
);

authController.patch(
  '/api/profile/onboarding',
  authenticate,
  validateBody(onboardingSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const profile =
        (await authRepository.findProfileByUserId(userId)) || buildDefaultProfile(userId, 'INR');

      const {
        preferredCurrency,
        monthlyIncomeRange,
        majorCategories,
        budgetThresholds,
        privacySettings,
      } = req.body || {};

      if (preferredCurrency) profile.preferredCurrency = preferredCurrency;
      if (monthlyIncomeRange) profile.monthlyIncomeRange = monthlyIncomeRange;
      if (majorCategories) profile.majorCategories = majorCategories;
      if (budgetThresholds) profile.budgetThresholds = budgetThresholds;
      if (privacySettings) {
        profile.privacySettings = { ...profile.privacySettings, ...privacySettings };
      }
      profile.onboardingCompleted = true;

      const updated = (await authRepository.updateProfile(profile)) || profile;

      return res.json({ message: 'Onboarding preferences saved successfully.', profile: updated });
    } catch {
      return res.status(500).json({ error: 'Failed to save onboarding preferences.' });
    }
  }
);
