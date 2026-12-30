import crypto from 'crypto';
import { Router, type Request } from 'express';
import { getEnvConfig } from '../config/env.js';
import { createRequestLogger } from '../core/logger.js';
import { db } from '../db.js';
import { blockchainAdapter } from '../blockchain.js';
import { persistentSqlite, getDatabaseAdapter } from '../database.js';
import {
  hashPassword,
  verifyPassword,
  validatePasswordStrength,
  generateBase32Secret,
  verifyTOTP,
  generateRecoveryCodes,
  verifyAndConsumeRecoveryCode,
  generateLocalQrDataUri,
  generateSecureToken,
  authRateLimiter,
  mfaRateLimiter,
} from '../security.js';
import {
  authenticate,
  createSignedSessionToken,
  createSignedMfaTicket,
  verifySignedMfaTicket,
  mfaChallengeTickets,
  passwordResetTokens,
  emailVerificationTokens,
  revokedTokens,
} from '../middleware/authenticate.js';
import { authRepository } from '../repositories/authRepository.js';
import { normalizeEmail, buildDefaultProfile, toPublicUser } from '../services/authService.js';
import type { User, UserProfile, UserSession } from '../types.js';

interface AuthenticatedRequest extends Request {
  userId?: string;
  sessionId?: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const authController = Router();

authController.post(
  ['/api/auth/register', '/api/register', '/auth/register', '/register'],
  async (req, res) => {
    const reqLogger = createRequestLogger(String(res.locals.correlationId || 'register'), 'auth');
    try {
      const ip = req.ip || '127.0.0.1';
      const rateCheck = authRateLimiter.check(`register:${ip}`);
      if (!rateCheck.allowed) {
        return res.status(429).json({
          error: `Too many registration attempts. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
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

      const adapter = getDatabaseAdapter();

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

      const existingInMemory = Array.from(db.users.values()).find(
        (u) => u.email.toLowerCase() === normalizedEmail
      );
      if (existingInDb || existingInMemory) {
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
        sessionTimeoutMinutes: 30,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastLoginAt: nowIso,
        lastLoginIp: ip,
      };

      const newProfile: UserProfile = buildDefaultProfile(userId, String(currency || 'INR'));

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

      const verifyToken = generateSecureToken(24);
      const verifyExpiresAt = Date.now() + 24 * 3600 * 1000;
      try {
        await adapter.saveEmailVerificationToken(verifyToken, userId, verifyExpiresAt);
      } catch (tokenErr: unknown) {
        reqLogger.warn('Non-critical verification token save warning', { err: tokenErr });
      }
      emailVerificationTokens.set(verifyToken, {
        userId,
        expiresAt: verifyExpiresAt,
        used: false,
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
      const newSession: UserSession = {
        id: sessionId,
        token: sessionToken,
        userId,
        device: req.headers['user-agent']?.includes('Mobile')
          ? 'Mobile Device'
          : 'Desktop Workstation',
        browser: req.headers['user-agent'] || 'Modern Web Client',
        ip,
        location: 'Primary Secured Location',
        createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
        expiresAt: sessionExpiresAt,
        isCurrent: true,
      };

      try {
        await authRepository.persistSession(newSession);
      } catch (sessErr: unknown) {
        reqLogger.warn('Database session persist error during registration', { err: sessErr });
      }

      try {
        persistentSqlite.syncFromMemoryDb(db);
      } catch {
        // best-effort sqlite mirror sync
      }

      try {
        db.recordAuditEvent({
          userId,
          eventType: 'USER_REGISTERED',
          description: `Account created for ${newUser.email} with PBKDF2 cryptography.`,
          ipAddress: ip,
        });
      } catch {
        // non-blocking audit log
      }

      return res.status(201).json({
        message: 'Registration successful. Verification token generated.',
        token: sessionToken,
        verificationToken: verifyToken,
        user: toPublicUser(newUser),
        profile: newProfile,
      });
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
      const rateCheck = authRateLimiter.check(`login:${ip}`);
      if (!rateCheck.allowed) {
        return res.status(429).json({
          error: `Too many sign in attempts. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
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
      const adapter = getDatabaseAdapter();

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
        user =
          Array.from(db.users.values()).find((u) => u.email.toLowerCase() === normalizedEmail) ||
          null;
      }

      if (!user || !verifyPassword(password, user.passwordHash, user.salt)) {
        return res.status(401).json({
          error: 'Invalid email or password.',
          code: 'INVALID_CREDENTIALS',
        });
      }

      if (user.mfaEnabled) {
        const mfaTicket = createSignedMfaTicket(user.id);
        const mfaExpiresAt = Date.now() + 5 * 60 * 1000;
        try {
          await adapter.saveMfaChallengeTicket(mfaTicket, user.id, mfaExpiresAt);
        } catch (ticketErr: unknown) {
          reqLogger.warn('Non-fatal MFA ticket save warning', { err: ticketErr });
        }
        mfaChallengeTickets.set(mfaTicket, {
          userId: user.id,
          expiresAt: mfaExpiresAt,
        });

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
      try {
        await adapter.updateUser({
          id: user.id,
          lastLoginAt: user.lastLoginAt,
          lastLoginIp: user.lastLoginIp,
        });
      } catch (updateErr: unknown) {
        reqLogger.warn('Non-fatal user activity update warning', { err: updateErr });
      }
      db.users.set(user.id, user);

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

      const { sessionId, token: sessionToken, expiresAt: sessionExpiresAt } = sessionTokenData;
      const newSession: UserSession = {
        id: sessionId,
        token: sessionToken,
        userId: user.id,
        device: req.headers['user-agent']?.includes('Mobile')
          ? 'Mobile Device'
          : 'Desktop Workstation',
        browser: req.headers['user-agent'] || 'Modern Web Client (TLS 1.3)',
        ip,
        location: 'Primary Secured Location',
        createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
        expiresAt: sessionExpiresAt,
        isCurrent: true,
      };

      try {
        await authRepository.persistSession(newSession);
      } catch (sessErr: unknown) {
        reqLogger.warn('Non-fatal session persistence warning during login', { err: sessErr });
      }

      try {
        await adapter.hydrateUserTenantData(user.id, db);
      } catch (hydrateErr: unknown) {
        reqLogger.warn('Non-fatal tenant data hydration warning during login', { err: hydrateErr });
      }

      try {
        persistentSqlite.syncFromMemoryDb(db);
      } catch {
        // best-effort sqlite mirror sync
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
          description: 'Authenticated successfully with password verification.',
          ipAddress: ip,
        });
      } catch {
        // non-blocking audit log
      }

      return res.json({
        message: 'Authentication successful',
        token: sessionToken,
        user: toPublicUser(user),
        profile,
      });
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
    const rateCheck = mfaRateLimiter.check(`mfa-challenge:${ip}`);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        error: `Too many MFA attempts. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
      });
    }

    const { mfaTicket, code } = req.body || {};
    if (!mfaTicket || !code) {
      return res
        .status(400)
        .json({ error: 'MFA challenge ticket and verification code are required.' });
    }

    const adapter = getDatabaseAdapter();
    let verifiedTicket = verifySignedMfaTicket(mfaTicket);
    if (!verifiedTicket.valid || !verifiedTicket.userId) {
      const dbTicket = await adapter.getMfaChallengeTicket(mfaTicket);
      if (dbTicket && dbTicket.expiresAt >= Date.now()) {
        verifiedTicket = { valid: true, userId: dbTicket.userId };
      }
    }

    if (!verifiedTicket.valid || !verifiedTicket.userId) {
      mfaChallengeTickets.delete(mfaTicket);
      await adapter.consumeMfaChallengeTicket(mfaTicket).catch(() => {});
      return res
        .status(401)
        .json({ error: 'MFA challenge ticket expired or invalid. Please sign in again.' });
    }

    const user = await authRepository.findUserById(verifiedTicket.userId);
    if (!user || !user.mfaSecret) {
      mfaChallengeTickets.delete(mfaTicket);
      await adapter.consumeMfaChallengeTicket(mfaTicket).catch(() => {});
      return res.status(401).json({ error: 'MFA configuration not found for user.' });
    }

    const inputCode = String(code).trim();
    let isTotpValid = false;

    if (/^\d{6}$/.test(inputCode)) {
      isTotpValid = verifyTOTP(inputCode, user.mfaSecret, 1, 30);
    }

    let isRecoveryValid = false;
    if (!isTotpValid && user.mfaRecoveryCodes && user.mfaRecoveryCodes.length > 0) {
      const recoveryCheck = verifyAndConsumeRecoveryCode(inputCode, user.mfaRecoveryCodes);
      if (recoveryCheck.valid) {
        isRecoveryValid = true;
        user.mfaRecoveryCodes = recoveryCheck.remainingHashedCodes;
        await adapter
          .updateUser({ id: user.id, mfaRecoveryCodes: user.mfaRecoveryCodes })
          .catch(() => {});
        db.recordAuditEvent({
          userId: user.id,
          eventType: 'MFA_RECOVERY_CODE_USED',
          description: `Single-use recovery code used. ${user.mfaRecoveryCodes.length} recovery codes remaining.`,
          ipAddress: ip,
        });
      }
    }

    if (!isTotpValid && !isRecoveryValid) {
      return res.status(401).json({ error: 'Invalid MFA verification code or recovery key.' });
    }

    mfaChallengeTickets.delete(mfaTicket);
    await adapter.consumeMfaChallengeTicket(mfaTicket).catch(() => {});

    user.lastLoginAt = new Date().toISOString();
    user.lastLoginIp = ip;
    await adapter
      .updateUser({ id: user.id, lastLoginAt: user.lastLoginAt, lastLoginIp: user.lastLoginIp })
      .catch(() => {});
    db.users.set(user.id, user);

    let sessionTokenData;
    try {
      sessionTokenData = createSignedSessionToken(user.id);
    } catch (secErr: unknown) {
      reqLogger.error('Session secret configuration error during MFA challenge', { err: secErr });
      return res.status(503).json({
        success: false,
        error: {
          code: 'MISSING_SESSION_SECRET',
          message:
            'Server authentication configuration incomplete. Missing SESSION_SECRET in Vercel environment variables.',
        },
        message:
          'Server authentication configuration incomplete. Missing SESSION_SECRET in Vercel environment variables.',
      });
    }

    const { sessionId, token: sessionToken, expiresAt: sessionExpiresAt } = sessionTokenData;
    const newSession: UserSession = {
      id: sessionId,
      token: sessionToken,
      userId: user.id,
      device: req.headers['user-agent']?.includes('Mobile')
        ? 'Mobile Device'
        : 'Desktop Workstation',
      browser: req.headers['user-agent'] || 'Modern Web Client (TLS 1.3)',
      ip,
      location: 'Primary Secured Location',
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      expiresAt: sessionExpiresAt,
      isCurrent: true,
    };
    await authRepository.persistSession(newSession);
    await adapter.hydrateUserTenantData(user.id, db);
    persistentSqlite.syncFromMemoryDb(db);

    const profile: UserProfile | null = await authRepository.findProfileByUserId(user.id);

    db.recordAuditEvent({
      userId: user.id,
      eventType: 'USER_LOGIN_MFA_SUCCESS',
      description: isRecoveryValid
        ? 'Authenticated successfully via single-use backup recovery key.'
        : 'Authenticated successfully via RFC 6238 TOTP hardware/software token.',
      ipAddress: ip,
    });

    return res.json({
      message: 'MFA verification successful',
      token: sessionToken,
      user: toPublicUser(user),
      profile,
    });
  } catch (err: unknown) {
    reqLogger.error('MFA challenge verification failed', { err });
    return res.status(500).json({ error: 'MFA challenge verification failed.' });
  }
});

authController.post('/api/auth/demo-session', (req, res) => {
  const reqLogger = createRequestLogger(String(res.locals.correlationId || 'demo'), 'auth');
  try {
    const cfg = getEnvConfig();
    if (cfg.isProduction && !cfg.demoMode) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'DEMO_MODE_DISABLED',
          message:
            'Demo login is disabled in production environments without explicit DEMO_MODE=true configuration.',
        },
        message: 'Demo login is disabled in production environments.',
      });
    }

    const demoUserId = 'usr-demo-fintech-01';
    let demoUser = db.users.get(demoUserId);

    if (!demoUser) {
      db.seedDemoAccount();
      demoUser = db.users.get(demoUserId);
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
        success: false,
        error: {
          code: 'MISSING_SESSION_SECRET',
          message:
            'Server authentication configuration incomplete. Missing SESSION_SECRET in Vercel environment variables.',
        },
        message:
          'Server authentication configuration incomplete. Missing SESSION_SECRET in Vercel environment variables.',
      });
    }

    const { sessionId, token: sessionToken } = sessionTokenData;
    const newSession: UserSession = {
      id: sessionId,
      token: sessionToken,
      userId: demoUserId,
      device: 'Demo Mode Session (Isolated Sandbox)',
      browser: req.headers['user-agent'] || 'Modern Web Browser',
      ip: req.ip || '127.0.0.1',
      location: 'Demo Sandbox Instance',
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      isCurrent: true,
    };
    db.sessions.set(sessionId, newSession);

    const profile = db.profiles.get(demoUserId) || null;

    return res.json({
      message: 'Explicit demo mode session created.',
      token: sessionToken,
      isDemoMode: true,
      user: {
        ...toPublicUser(demoUser),
        isEmailVerified: true,
      },
      profile,
    });
  } catch (err: unknown) {
    reqLogger.error('Failed to initialize demo session', { err });
    return res.status(500).json({ error: 'Failed to initialize demo session.' });
  }
});

authController.post(
  ['/api/auth/logout', '/api/logout', '/auth/logout', '/logout'],
  async (req, res) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7)
      : (req.headers['x-session-token'] as string);

    if (token) {
      revokedTokens.add(token);
      const adapter = getDatabaseAdapter();
      const session = await authRepository.findSessionByToken(token);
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

    return res.json({
      user: toPublicUser(user, true),
      profile,
    });
  }
);

authController.post('/api/auth/password/change', authenticate, (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.userId!;
    const { currentPassword, newPassword } = req.body || {};
    const user = db.users.get(userId);

    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current password and new password are required.' });
    }

    if (!verifyPassword(currentPassword, user.passwordHash, user.salt)) {
      return res.status(401).json({ error: 'Current password verification failed.' });
    }

    const strength = validatePasswordStrength(newPassword);
    if (!strength.isValid) {
      return res.status(400).json({ error: strength.error });
    }

    const { hash, salt } = hashPassword(newPassword);
    user.passwordHash = hash;
    user.salt = salt;
    user.updatedAt = new Date().toISOString();

    const currentSessionId = req.sessionId;
    for (const s of db.sessions.values()) {
      if (s.userId === userId && s.id !== currentSessionId) {
        db.sessions.delete(s.id);
      }
    }

    db.recordAuditEvent({
      userId,
      eventType: 'PASSWORD_CHANGED',
      description: 'Password changed successfully. All other active sessions invalidated.',
      ipAddress: req.ip,
    });

    return res.json({ message: 'Password updated successfully. Other device sessions revoked.' });
  } catch {
    return res.status(500).json({ error: 'Failed to update password.' });
  }
});

authController.post('/api/auth/forgot-password', async (req, res) => {
  try {
    const ip = req.ip || '127.0.0.1';
    const adapter = getDatabaseAdapter();
    const rateCheck = await adapter.checkRateLimit(`forgot:${ip}`, 4, 300000);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        error: `Too many password reset requests. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
      });
    }

    const { email } = req.body || {};
    if (!email) {
      return res.status(400).json({ error: 'Email address is required.' });
    }

    const normalized = normalizeEmail(String(email));
    const user = await authRepository.findUserByEmail(normalized);

    let resetToken = '';
    if (user) {
      resetToken = generateSecureToken(32);
      const expiresAt = Date.now() + 15 * 60 * 1000;
      await adapter.savePasswordResetToken(resetToken, user.id, expiresAt);
      passwordResetTokens.set(resetToken, {
        userId: user.id,
        expiresAt,
        used: false,
      });

      db.recordAuditEvent({
        userId: user.id,
        eventType: 'PASSWORD_RESET_REQUESTED',
        description: 'Password reset token generated with 15-minute expiration.',
        ipAddress: ip,
      });
    }

    return res.json({
      message:
        'If an account exists with this email, password reset instructions have been dispatched.',
      resetToken: resetToken || undefined,
    });
  } catch {
    return res.status(500).json({ error: 'Failed to process password reset request.' });
  }
});

authController.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { token, newPassword } = req.body || {};
    if (!token || !newPassword) {
      return res.status(400).json({ error: 'Reset token and new password are required.' });
    }

    const adapter = getDatabaseAdapter();
    let record = await adapter.getPasswordResetToken(token);
    if (!record) {
      const memoryRecord = passwordResetTokens.get(token);
      if (memoryRecord) {
        record = { token, ...memoryRecord };
      }
    }

    if (!record || record.used || record.expiresAt < Date.now()) {
      return res
        .status(400)
        .json({ error: 'Password reset token is invalid, expired, or already used.' });
    }

    const user = await authRepository.findUserById(record.userId);
    if (!user) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    const strength = validatePasswordStrength(newPassword);
    if (!strength.isValid) {
      return res.status(400).json({ error: strength.error });
    }

    const { hash, salt } = hashPassword(newPassword);
    user.passwordHash = hash;
    user.salt = salt;
    user.updatedAt = new Date().toISOString();

    record.used = true;
    passwordResetTokens.delete(token);
    await adapter.consumePasswordResetToken(token);
    await adapter.updateUser({ id: user.id, passwordHash: hash, salt, updatedAt: user.updatedAt });
    db.users.set(user.id, user);

    for (const s of db.sessions.values()) {
      if (s.userId === user.id) {
        await authRepository.deleteSession(s.id).catch(() => {});
      }
    }

    db.recordAuditEvent({
      userId: user.id,
      eventType: 'PASSWORD_RESET_COMPLETED',
      description: 'Password reset completed successfully using one-time verification token.',
      ipAddress: req.ip,
    });

    return res.json({
      message: 'Password has been reset successfully. Please sign in with your new password.',
    });
  } catch {
    return res.status(500).json({ error: 'Failed to reset password.' });
  }
});

authController.post('/api/auth/verify-email', async (req, res) => {
  try {
    const { token } = req.body || {};
    if (!token) {
      return res.status(400).json({ error: 'Verification token is required.' });
    }

    const adapter = getDatabaseAdapter();
    let record = await adapter.getEmailVerificationToken(token);
    if (!record) {
      const memoryRecord = emailVerificationTokens.get(token);
      if (memoryRecord) {
        record = { token, ...memoryRecord };
      }
    }

    if (!record || record.used || record.expiresAt < Date.now()) {
      return res
        .status(400)
        .json({ error: 'Email verification token is invalid, expired, or already used.' });
    }

    const user = await authRepository.findUserById(record.userId);
    if (!user) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    user.isEmailVerified = true;
    user.updatedAt = new Date().toISOString();
    record.used = true;
    emailVerificationTokens.delete(token);
    await adapter.consumeEmailVerificationToken(token);
    await adapter.updateUser({ id: user.id, isEmailVerified: true, updatedAt: user.updatedAt });
    db.users.set(user.id, user);

    db.recordAuditEvent({
      userId: user.id,
      eventType: 'EMAIL_VERIFIED',
      description: `Email ${user.email} marked verified on cryptographic audit log.`,
      ipAddress: req.ip,
    });

    return res.json({ message: 'Email address verified successfully.', isEmailVerified: true });
  } catch {
    return res.status(500).json({ error: 'Email verification failed.' });
  }
});

authController.post(
  '/api/auth/resend-verification',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const adapter = getDatabaseAdapter();
      const user = await authRepository.findUserById(userId);
      if (!user) return res.status(404).json({ error: 'User not found' });

      if (user.isEmailVerified) {
        return res.json({
          message: 'Your email address is already verified.',
          isEmailVerified: true,
        });
      }

      const verifyToken = generateSecureToken(24);
      const expiresAt = Date.now() + 24 * 3600 * 1000;
      await adapter.saveEmailVerificationToken(verifyToken, userId, expiresAt);
      emailVerificationTokens.set(verifyToken, {
        userId,
        expiresAt,
        used: false,
      });

      return res.json({
        message: 'Verification email dispatched.',
        verificationToken: verifyToken,
      });
    } catch {
      return res.status(500).json({ error: 'Failed to resend verification email.' });
    }
  }
);

authController.post(
  '/api/security/mfa/setup',
  authenticate,
  async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.userId!;
      const user = db.users.get(userId);
      if (!user) return res.status(404).json({ error: 'User not found' });

      const secret = generateBase32Secret(16);
      const { rawCodes, hashedCodes } = generateRecoveryCodes(8);
      const otpAuthUrl = `otpauth://totp/AegisFinance:${encodeURIComponent(user.email)}?secret=${secret}&issuer=AegisFinance&period=30&digits=6`;
      const localQrDataUri = await generateLocalQrDataUri(otpAuthUrl);

      const pendingUser = user as User & {
        pendingMfaSecret?: string;
        pendingRecoveryCodes?: string[];
      };
      pendingUser.pendingMfaSecret = secret;
      pendingUser.pendingRecoveryCodes = hashedCodes;

      return res.json({
        secret,
        otpAuthUrl,
        recoveryCodes: rawCodes,
        qrCodeUri: localQrDataUri,
      });
    } catch {
      return res.status(500).json({ error: 'Failed to initiate MFA setup.' });
    }
  }
);

authController.post('/api/security/mfa/verify', authenticate, (req: AuthenticatedRequest, res) => {
  try {
    const ip = req.ip || '127.0.0.1';
    const rateCheck = mfaRateLimiter.check(`mfa-verify:${ip}`);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        error: `Too many verification attempts. Please try again in ${rateCheck.retryAfterSeconds} seconds.`,
      });
    }

    const userId = req.userId!;
    const { code, secret, recoveryCodes } = req.body || {};
    const user = db.users.get(userId) as
      (User & { pendingMfaSecret?: string; pendingRecoveryCodes?: string[] }) | undefined;

    if (!user) return res.status(404).json({ error: 'User not found' });

    const cleanCode = String(code || '').trim();
    if (!cleanCode || !/^\d{6}$/.test(cleanCode)) {
      return res.status(400).json({ error: 'Please enter a valid 6-digit numeric TOTP code.' });
    }

    const targetSecret = secret || user.pendingMfaSecret;
    if (!targetSecret) {
      return res
        .status(400)
        .json({ error: 'No active MFA setup in progress. Please start setup again.' });
    }

    const isValid = verifyTOTP(cleanCode, targetSecret, 1, 30);
    if (!isValid) {
      return res.status(400).json({
        error:
          'Invalid verification code. Please enter the current 6-digit code from your authenticator app.',
      });
    }

    user.mfaEnabled = true;
    user.mfaSecret = targetSecret;
    if (Array.isArray(recoveryCodes) && recoveryCodes.length > 0) {
      user.mfaRecoveryCodes = recoveryCodes.map((c: string) =>
        c.length === 64
          ? c
          : crypto.createHash('sha256').update(c.trim().toUpperCase()).digest('hex')
      );
    } else if (user.pendingRecoveryCodes) {
      user.mfaRecoveryCodes = user.pendingRecoveryCodes;
    }
    delete user.pendingMfaSecret;
    delete user.pendingRecoveryCodes;
    user.updatedAt = new Date().toISOString();

    persistentSqlite.syncFromMemoryDb(db);

    db.recordAuditEvent({
      userId,
      eventType: 'MFA_ENABLED',
      description: 'RFC 6238 TOTP Multi-Factor Authentication successfully activated.',
      ipAddress: ip,
    });

    return res.json({
      success: true,
      mfaEnabled: true,
      message: 'Multi-Factor Authentication (RFC 6238 TOTP) verified and activated.',
    });
  } catch {
    return res.status(500).json({ error: 'Failed to verify MFA activation.' });
  }
});

authController.post('/api/security/mfa/disable', authenticate, (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.userId!;
    const { password } = req.body || {};
    const user = db.users.get(userId);

    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!password) {
      return res
        .status(400)
        .json({ error: 'Password is required to disable Multi-Factor Authentication.' });
    }

    if (!verifyPassword(password, user.passwordHash, user.salt)) {
      return res.status(401).json({ error: 'Password re-authentication failed.' });
    }

    user.mfaEnabled = false;
    user.mfaSecret = undefined;
    user.mfaRecoveryCodes = undefined;
    user.updatedAt = new Date().toISOString();

    persistentSqlite.syncFromMemoryDb(db);

    db.recordAuditEvent({
      userId,
      eventType: 'MFA_DISABLED',
      description: 'Multi-Factor Authentication disabled following password re-authentication.',
      ipAddress: req.ip,
    });

    return res.json({
      success: true,
      mfaEnabled: false,
      message: 'Multi-Factor Authentication has been disabled.',
    });
  } catch {
    return res.status(500).json({ error: 'Failed to disable MFA.' });
  }
});

authController.patch('/api/profile/onboarding', authenticate, (req: AuthenticatedRequest, res) => {
  const userId = req.userId!;
  const profile = db.profiles.get(userId);
  if (!profile) return res.status(404).json({ error: 'Profile not found' });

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
  if (privacySettings) profile.privacySettings = { ...profile.privacySettings, ...privacySettings };
  profile.onboardingCompleted = true;

  return res.json({ message: 'Onboarding preferences saved successfully.', profile });
});
