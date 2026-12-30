import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import pg from 'pg';
import request from 'supertest';
import { PostgresAdapter, setDatabaseAdapter } from '../../server/db/index.js';
import { LATEST_MIGRATION_VERSION } from '../../server/db/migrations/index.js';
import { generateTOTPCode } from '../../server/security.js';
import {
  clearCapturedEmails,
  getLatestCapturedEmail,
  getCapturedEmails,
  getEmailDeliveryStatus,
} from '../../server/services/emailService.js';
import { resetEnvConfigCache } from '../../server/config/env.js';
import { db } from '../../server/db.js';
import app from '../../server.js';

const { Pool } = pg;

const TEST_DB_URL = process.env.DATABASE_URL?.trim();
const HAS_POSTGRES = Boolean(
  TEST_DB_URL && (TEST_DB_URL.startsWith('postgres://') || TEST_DB_URL.startsWith('postgresql://'))
);

function parseSetCookies(setCookieHeader: string | string[] | undefined): Record<string, string> {
  const arr = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const out: Record<string, string> = {};
  for (const raw of arr) {
    const firstPart = raw.split(';')[0];
    const eq = firstPart.indexOf('=');
    if (eq > 0) {
      out[firstPart.slice(0, eq).trim()] = decodeURIComponent(firstPart.slice(eq + 1).trim());
    }
  }
  return out;
}

function cookieJarHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
}

describe.skipIf(!HAS_POSTGRES)('Phase 03 — Authentication, MFA, Recovery, Cookies & CSRF', () => {
  let adapter: PostgresAdapter;

  beforeAll(async () => {
    clearCapturedEmails();
    const adminPool = new Pool({ connectionString: TEST_DB_URL });
    const client = await adminPool.connect();
    try {
      await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    } finally {
      client.release();
      await adminPool.end();
    }

    db.clearAll();
    adapter = new PostgresAdapter(TEST_DB_URL!);
    await adapter.init();
    setDatabaseAdapter(adapter);
  });

  afterAll(async () => {
    clearCapturedEmails();
    if (adapter) {
      await adapter.close();
    }
  });

  it('registers with Argon2id, sets HttpOnly/SameSite cookies, omits verification/session tokens in browser mode, and enforces atomic single-use email verification', async () => {
    const email = `p03_verify_${Date.now()}@cipherledger.test`;
    const password = 'VaultPassword!2026';

    const reg = await request(app)
      .post('/api/auth/register')
      .set('X-Auth-Mode', 'cookie')
      .send({ name: 'Alice PhaseThree', email, password, currency: 'INR' });

    expect(reg.status).toBe(201);
    expect(reg.body.authenticated).toBe(true);
    // CRITICAL: Never leak raw verification tokens or browser session tokens in JSON
    expect(reg.body.verificationToken).toBeUndefined();
    expect(reg.body.token).toBeUndefined();
    expect(reg.body.user?.email).toBe(email);

    // Check Set-Cookie attributes
    const rawSetCookies: string[] = Array.isArray(reg.headers['set-cookie'])
      ? reg.headers['set-cookie']
      : [String(reg.headers['set-cookie'] || '')];
    const sessionSetCookie = rawSetCookies.find((c) => c.startsWith('cl_session='));
    const csrfSetCookie = rawSetCookies.find((c) => c.startsWith('cl_csrf='));
    expect(sessionSetCookie).toContain('HttpOnly');
    expect(sessionSetCookie).toContain('SameSite=Lax');
    expect(csrfSetCookie).toContain('SameSite=Lax');
    expect(csrfSetCookie).not.toContain('HttpOnly');

    const cookies = parseSetCookies(rawSetCookies);
    expect(cookies.cl_session).toBeTruthy();
    expect(cookies.cl_csrf).toBeTruthy();

    // Verify PostgreSQL schema version and hashed-at-rest storage
    const health = await adapter.healthCheck();
    expect(health.migrationVersion).toBe(LATEST_MIGRATION_VERSION);

    const userRows = await adapter.query(
      `SELECT password_hash, is_email_verified FROM users WHERE email = $1;`,
      [email]
    );
    expect(userRows[0].password_hash.startsWith('$argon2id$v=19$')).toBe(true);
    expect(Number(userRows[0].is_email_verified)).toBe(0);

    const sessionRows = await adapter.query(`SELECT token FROM sessions WHERE user_id = $1;`, [
      reg.body.user.id,
    ]);
    expect(sessionRows).toHaveLength(1);
    expect(sessionRows[0].token.startsWith('sha256:')).toBe(true);
    expect(sessionRows[0].token).not.toBe(cookies.cl_session);

    const verifRows = await adapter.query(
      `SELECT token FROM email_verification_tokens WHERE user_id = $1;`,
      [reg.body.user.id]
    );
    expect(verifRows).toHaveLength(1);
    expect(verifRows[0].token.startsWith('sha256:')).toBe(true);

    // Reject tokens in URL query parameters
    const queryTokRes = await request(app).get(
      `/api/auth/me?token=${encodeURIComponent(cookies.cl_session)}`
    );
    expect(queryTokRes.status).toBe(401);

    // Retrieve dispatched verification token from dev-only mail capture outbox
    const captured = getLatestCapturedEmail(email, 'EMAIL_VERIFICATION');
    expect(captured).not.toBeNull();
    expect(captured!.token.length).toBeGreaterThanOrEqual(32);
    expect(verifRows[0].token).not.toBe(captured!.token);

    // Concurrent single-use email verification race: 5 simultaneous requests -> strictly 1 succeeds
    const concurrentVerifs = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app).post('/api/auth/verify-email').send({ token: captured!.token })
      )
    );
    const verifSuccesses = concurrentVerifs.filter((r) => r.status === 200);
    const verifFailures = concurrentVerifs.filter((r) => r.status === 400);
    expect(verifSuccesses).toHaveLength(1);
    expect(verifFailures).toHaveLength(4);

    const afterVerify = await adapter.query(
      `SELECT is_email_verified FROM users WHERE email = $1;`,
      [email]
    );
    expect(Number(afterVerify[0].is_email_verified)).toBe(1);
  });

  it('enforces CSRF double-submit & Origin validation on cookie-authenticated mutations', async () => {
    const email = `p03_csrf_${Date.now()}@cipherledger.test`;
    const reg = await request(app)
      .post('/api/auth/register')
      .set('X-Auth-Mode', 'cookie')
      .send({ name: 'CSRF User', email, password: 'CsrfPassword!2026', currency: 'INR' });
    expect(reg.status).toBe(201);

    const cookies = parseSetCookies(reg.headers['set-cookie']);
    const jar = cookieJarHeader(cookies);

    // GET succeeds with HttpOnly cookie
    const meRes = await request(app).get('/api/auth/me').set('Cookie', jar);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe(email);

    // Mutation WITHOUT X-CSRF-Token is rejected (403)
    const missingCsrf = await request(app)
      .post('/api/auth/resend-verification')
      .set('Cookie', jar)
      .send({});
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.body.code).toBe('CSRF_TOKEN_MISSING');

    // Mutation with WRONG X-CSRF-Token is rejected (403)
    const wrongCsrf = await request(app)
      .post('/api/auth/resend-verification')
      .set('Cookie', jar)
      .set('X-CSRF-Token', 'f'.repeat(64))
      .send({});
    expect(wrongCsrf.status).toBe(403);
    expect(wrongCsrf.body.code).toBe('CSRF_TOKEN_INVALID');

    // Mutation from untrusted Origin is rejected (403)
    const evilOrigin = await request(app)
      .post('/api/auth/resend-verification')
      .set('Cookie', jar)
      .set('Origin', 'https://attacker.example.com')
      .set('X-CSRF-Token', cookies.cl_csrf)
      .send({});
    expect(evilOrigin.status).toBe(403);
    expect(evilOrigin.body.code).toBe('CSRF_ORIGIN_INVALID');

    // Mutation WITH matching CSRF cookie + header succeeds and does NOT leak verificationToken
    const validMutation = await request(app)
      .post('/api/auth/resend-verification')
      .set('Cookie', jar)
      .set('X-CSRF-Token', cookies.cl_csrf)
      .send({});
    expect(validMutation.status).toBe(200);
    expect(validMutation.body.verificationToken).toBeUndefined();
  });

  it('prevents account enumeration, enforces distributed rate limiting, and transparently upgrades legacy PBKDF2 passwords to Argon2id', async () => {
    const legacyEmail = `p03_legacy_${Date.now()}@cipherledger.test`;
    const legacyPassword = 'LegacyVault!2026';
    const legacySalt = crypto.randomBytes(32).toString('hex');
    const legacyHash = crypto
      .pbkdf2Sync(legacyPassword, legacySalt, 100000, 64, 'sha512')
      .toString('hex');
    const nowIso = new Date().toISOString();

    await adapter.execute(
      `INSERT INTO users (id, email, name, password_hash, salt, role, mfa_enabled, is_email_verified, session_timeout_minutes, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'USER', 0, 1, 30, $6, $6);`,
      ['usr-legacy-pbkdf2', legacyEmail, 'Legacy PBKDF2 User', legacyHash, legacySalt, nowIso]
    );

    // Invalid credentials return generic 401 for existing and non-existent accounts
    const wrongPw = await request(app)
      .post('/api/auth/login')
      .send({ email: legacyEmail, password: 'WrongPassword!999' });
    const missingUser = await request(app)
      .post('/api/auth/login')
      .send({ email: 'does-not-exist-999@cipherledger.test', password: 'WrongPassword!999' });
    expect(wrongPw.status).toBe(401);
    expect(missingUser.status).toBe(401);
    expect(wrongPw.body.error).toBe(missingUser.body.error);

    // Successful login transparently rehashes PBKDF2 -> Argon2id in PostgreSQL
    const okLogin = await request(app)
      .post('/api/auth/login')
      .set('X-Auth-Mode', 'cookie')
      .send({ email: legacyEmail, password: legacyPassword });
    expect(okLogin.status).toBe(200);

    const upgradedRows = await adapter.query(`SELECT password_hash FROM users WHERE email = $1;`, [
      legacyEmail,
    ]);
    expect(upgradedRows[0].password_hash.startsWith('$argon2id$v=19$')).toBe(true);

    // Generic forgot-password response prevents account enumeration & never returns resetToken
    const forgotExisting = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: legacyEmail });
    const forgotUnknown = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'nobody_here_12345@cipherledger.test' });
    expect(forgotExisting.status).toBe(200);
    expect(forgotUnknown.status).toBe(200);
    expect(forgotExisting.body).toEqual(forgotUnknown.body);
    expect(forgotExisting.body.resetToken).toBeUndefined();

    // Distributed PostgreSQL per-account rate limit blocks brute-force on a target email
    const targetEmail = `p03_ratelimit_${Date.now()}@cipherledger.test`;
    let hit429 = false;
    for (let i = 0; i < 8; i++) {
      const attempt = await request(app)
        .post('/api/auth/login')
        .send({ email: targetEmail, password: 'BadPassword!2026' });
      if (attempt.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });

  it('encrypts MFA secrets at rest, prevents TOTP replay, enforces atomic single-use recovery codes, and requires reauth before MFA disable', async () => {
    const email = `p03_mfa_${Date.now()}@cipherledger.test`;
    const password = 'MfaVaultPassword!2026';

    const reg = await request(app)
      .post('/api/auth/register')
      .set('X-Auth-Mode', 'cookie')
      .send({ name: 'MFA Owner', email, password, currency: 'USD' });
    expect(reg.status).toBe(201);
    const userId = reg.body.user.id;
    let cookies = parseSetCookies(reg.headers['set-cookie']);

    // 1. Setup MFA -> returns real QR + 8 high-entropy recovery codes, stores ENCRYPTED pending secret in PG
    const setupRes = await request(app)
      .post('/api/security/mfa/setup')
      .set('Cookie', cookieJarHeader(cookies))
      .set('X-CSRF-Token', cookies.cl_csrf)
      .send({});
    expect(setupRes.status).toBe(200);
    expect(setupRes.body.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setupRes.body.otpAuthUrl).toContain('otpauth://totp/');
    expect(setupRes.body.qrCodeUri.startsWith('data:image/svg+xml;utf8,')).toBe(true);
    expect(setupRes.body.recoveryCodes).toHaveLength(8);

    const pendingRows = await adapter.query(
      `SELECT pending_mfa_secret, pending_mfa_recovery_codes_json FROM users WHERE id = $1;`,
      [userId]
    );
    expect(pendingRows[0].pending_mfa_secret.startsWith('enc:v1:')).toBe(true);
    expect(pendingRows[0].pending_mfa_secret).not.toContain(setupRes.body.secret);
    expect(pendingRows[0].pending_mfa_recovery_codes_json).toContain('rc:v1:');

    // 2. Verify MFA ignores attacker-supplied secret in body and activates using server pending secret
    const attackerSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    const attackerCode = generateTOTPCode(attackerSecret);
    const rejectedVerify = await request(app)
      .post('/api/security/mfa/verify')
      .set('Cookie', cookieJarHeader(cookies))
      .set('X-CSRF-Token', cookies.cl_csrf)
      .send({ code: attackerCode, secret: attackerSecret });
    expect(rejectedVerify.status).toBe(400);

    const enrollmentTotp = generateTOTPCode(setupRes.body.secret);
    const oldSessionCookie = cookies.cl_session;
    const verifyRes = await request(app)
      .post('/api/security/mfa/verify')
      .set('Cookie', cookieJarHeader(cookies))
      .set('X-CSRF-Token', cookies.cl_csrf)
      .send({ code: enrollmentTotp });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.mfaEnabled).toBe(true);

    // Session was rotated on MFA activation -> old cookie must be rejected
    cookies = parseSetCookies(verifyRes.headers['set-cookie']);
    expect(cookies.cl_session).not.toBe(oldSessionCookie);
    const oldSessAttempt = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `cl_session=${encodeURIComponent(oldSessionCookie)}`);
    expect(oldSessAttempt.status).toBe(401);

    // Active MFA secret in PostgreSQL is AES-256-GCM encrypted
    const activeRows = await adapter.query(
      `SELECT mfa_secret, mfa_last_used_step FROM users WHERE id = $1;`,
      [userId]
    );
    expect(activeRows[0].mfa_secret.startsWith('enc:v1:')).toBe(true);
    expect(Number(activeRows[0].mfa_last_used_step)).toBeGreaterThan(0);

    // 3. Login triggers MFA challenge; TOTP replay of the same 30s code is rejected
    const loginRes = await request(app)
      .post('/api/auth/login')
      .set('X-Auth-Mode', 'cookie')
      .send({ email, password });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.mfaRequired).toBe(true);
    const mfaTicket1 = loginRes.body.mfaTicket;

    const ticketRows = await adapter.query(
      `SELECT ticket FROM mfa_challenge_tickets WHERE user_id = $1;`,
      [userId]
    );
    expect(ticketRows[0].ticket.startsWith('sha256:')).toBe(true);
    expect(ticketRows[0].ticket).not.toBe(mfaTicket1);

    const replayTotpRes = await request(app)
      .post('/api/auth/mfa/challenge')
      .set('X-Auth-Mode', 'cookie')
      .send({ mfaTicket: mfaTicket1, code: enrollmentTotp });
    expect(replayTotpRes.status).toBe(401);
    expect(replayTotpRes.body.code).toBe('TOTP_REPLAY_DETECTED');

    // 4. Concurrent recovery code race across 3 fresh MFA tickets: strictly 1 succeeds
    const loginRes2 = await request(app).post('/api/auth/login').send({ email, password });
    const loginRes3 = await request(app).post('/api/auth/login').send({ email, password });
    const tickets = [mfaTicket1, loginRes2.body.mfaTicket, loginRes3.body.mfaTicket];
    const recoveryCode0 = setupRes.body.recoveryCodes[0];

    const recoveryRace = await Promise.all(
      tickets.map((tkt) =>
        request(app)
          .post('/api/auth/mfa/challenge')
          .set('X-Auth-Mode', 'cookie')
          .send({ mfaTicket: tkt, code: recoveryCode0 })
      )
    );
    const recoveryWinners = recoveryRace.filter((r) => r.status === 200);
    const recoveryLosers = recoveryRace.filter((r) => r.status === 401);
    expect(recoveryWinners).toHaveLength(1);
    expect(recoveryLosers).toHaveLength(2);

    const winnerCookies = parseSetCookies(recoveryWinners[0].headers['set-cookie']);

    // 5. Reauthentication enforced before password change & MFA disable
    const pwdNoMfa = await request(app)
      .post('/api/auth/password/change')
      .set('Cookie', cookieJarHeader(winnerCookies))
      .set('X-CSRF-Token', winnerCookies.cl_csrf)
      .send({ currentPassword: password, newPassword: 'NewMfaPassword!2027' });
    expect(pwdNoMfa.status).toBe(401);

    const disableNoMfa = await request(app)
      .post('/api/security/mfa/disable')
      .set('Cookie', cookieJarHeader(winnerCookies))
      .set('X-CSRF-Token', winnerCookies.cl_csrf)
      .send({ password });
    expect(disableNoMfa.status).toBe(401);

    // Disabling MFA with password + second unused recovery code succeeds and rotates session
    const disableOk = await request(app)
      .post('/api/security/mfa/disable')
      .set('Cookie', cookieJarHeader(winnerCookies))
      .set('X-CSRF-Token', winnerCookies.cl_csrf)
      .send({ password, mfaCode: setupRes.body.recoveryCodes[1] });
    expect(disableOk.status).toBe(200);
    expect(disableOk.body.mfaEnabled).toBe(false);
  });

  it('supports cross-device session revocation, rejects expired sessions, and revokes ALL sessions on atomic password reset', async () => {
    const email = `p03_sessions_${Date.now()}@cipherledger.test`;
    const initialPassword = 'MultiDevice!2026';
    const nextPassword = 'ResetPassword!2027';

    const reg = await request(app)
      .post('/api/auth/register')
      .set('X-Auth-Mode', 'cookie')
      .send({ name: 'Session User', email, password: initialPassword, currency: 'EUR' });
    expect(reg.status).toBe(201);
    const devA = parseSetCookies(reg.headers['set-cookie']);

    const loginB = await request(app)
      .post('/api/auth/login')
      .set('X-Auth-Mode', 'cookie')
      .set('User-Agent', 'Mobile Safari iOS')
      .send({ email, password: initialPassword });
    expect(loginB.status).toBe(200);
    const devB = parseSetCookies(loginB.headers['set-cookie']);

    const loginC = await request(app)
      .post('/api/auth/login')
      .set('X-Auth-Mode', 'cookie')
      .set('User-Agent', 'Firefox Desktop')
      .send({ email, password: initialPassword });
    expect(loginC.status).toBe(200);
    const devC = parseSetCookies(loginC.headers['set-cookie']);

    // List sessions from Device A: 3 active sessions, zero token/hash leaked
    const sessListRes = await request(app)
      .get('/api/security/sessions')
      .set('Cookie', cookieJarHeader(devA));
    expect(sessListRes.status).toBe(200);
    expect(sessListRes.body.sessions).toHaveLength(3);
    for (const s of sessListRes.body.sessions) {
      expect(s.token).toBeUndefined();
    }

    // Revoke one remote session (Device B) from Device A
    const remoteTarget = sessListRes.body.sessions.find(
      (s: { isCurrent: boolean; browser: string }) => !s.isCurrent && s.browser.includes('Safari')
    );
    expect(remoteTarget).toBeDefined();

    const revokeB = await request(app)
      .delete(`/api/security/sessions/${remoteTarget.id}`)
      .set('Cookie', cookieJarHeader(devA))
      .set('X-CSRF-Token', devA.cl_csrf);
    expect(revokeB.status).toBe(200);

    // Device B is immediately rejected (401); no HMAC resurrection
    const devBMe = await request(app).get('/api/auth/me').set('Cookie', cookieJarHeader(devB));
    expect(devBMe.status).toBe(401);

    // Device A & Device C remain active
    const devCMe = await request(app).get('/api/auth/me').set('Cookie', cookieJarHeader(devC));
    expect(devCMe.status).toBe(200);

    // Simulate an expired session in PostgreSQL and verify rejection
    const expiredLogin = await request(app)
      .post('/api/auth/login')
      .set('X-Auth-Mode', 'cookie')
      .send({ email, password: initialPassword });
    const expiredCookies = parseSetCookies(expiredLogin.headers['set-cookie']);
    const expSession = await adapter.getSessionByToken(expiredCookies.cl_session);
    expect(expSession).not.toBeNull();
    await adapter.execute(`UPDATE sessions SET expires_at = $1 WHERE id = $2;`, [
      Date.now() - 5000,
      expSession!.id,
    ]);
    const expRes = await request(app)
      .get('/api/auth/me')
      .set('Cookie', cookieJarHeader(expiredCookies));
    expect(expRes.status).toBe(401);
    expect(expRes.body.code).toBe('SESSION_EXPIRED');

    // Request password reset -> capture token -> 4 concurrent reset attempts -> strictly 1 succeeds
    const forgotRes = await request(app).post('/api/auth/forgot-password').send({ email });
    expect(forgotRes.status).toBe(200);
    expect(forgotRes.body.resetToken).toBeUndefined();

    const resetMail = getLatestCapturedEmail(email, 'PASSWORD_RESET');
    expect(resetMail).not.toBeNull();

    const concurrentResets = await Promise.all(
      Array.from({ length: 4 }, () =>
        request(app)
          .post('/api/auth/reset-password')
          .send({ token: resetMail!.token, newPassword: nextPassword })
      )
    );
    expect(concurrentResets.filter((r) => r.status === 200)).toHaveLength(1);
    expect(concurrentResets.filter((r) => r.status === 400)).toHaveLength(3);

    // Policy check: ALL existing sessions (Device A & Device C) invalidated upon password reset
    const devAAfterReset = await request(app)
      .get('/api/auth/me')
      .set('Cookie', cookieJarHeader(devA));
    const devCAfterReset = await request(app)
      .get('/api/auth/me')
      .set('Cookie', cookieJarHeader(devC));
    expect(devAAfterReset.status).toBe(401);
    expect(devCAfterReset.status).toBe(401);

    // Old password rejected, new password works, logout revokes & clears cookies
    const oldPwLogin = await request(app)
      .post('/api/auth/login')
      .send({ email, password: initialPassword });
    expect(oldPwLogin.status).toBe(401);

    const newPwLogin = await request(app)
      .post('/api/auth/login')
      .set('X-Auth-Mode', 'cookie')
      .send({ email, password: nextPassword });
    expect(newPwLogin.status).toBe(200);
    const freshCookies = parseSetCookies(newPwLogin.headers['set-cookie']);

    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', cookieJarHeader(freshCookies))
      .set('X-CSRF-Token', freshCookies.cl_csrf);
    expect(logoutRes.status).toBe(200);
    expect(String(logoutRes.headers['set-cookie'])).toContain('Max-Age=0');

    const postLogoutMe = await request(app)
      .get('/api/auth/me')
      .set('Cookie', cookieJarHeader(freshCookies));
    expect(postLogoutMe.status).toBe(401);
  });

  it('blocks dev mail capture and marks live email delivery blocked in production without provider credentials', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevProvider = process.env.EMAIL_PROVIDER;
    const prevResend = process.env.RESEND_API_KEY;
    const prevWebhook = process.env.EMAIL_WEBHOOK_URL;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.EMAIL_PROVIDER;
      delete process.env.RESEND_API_KEY;
      delete process.env.EMAIL_WEBHOOK_URL;
      resetEnvConfigCache();

      const status = getEmailDeliveryStatus();
      expect(status.provider).toBe('disabled');
      expect(status.liveDeliveryConfigured).toBe(false);
      expect(status.status).toBe('blocked_no_provider');
      expect(getCapturedEmails()).toEqual([]);

      const outboxProbe = await request(app).get('/api/dev/mail-outbox');
      expect(outboxProbe.status).toBe(404);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevProvider !== undefined) process.env.EMAIL_PROVIDER = prevProvider;
      else delete process.env.EMAIL_PROVIDER;
      if (prevResend !== undefined) process.env.RESEND_API_KEY = prevResend;
      else delete process.env.RESEND_API_KEY;
      if (prevWebhook !== undefined) process.env.EMAIL_WEBHOOK_URL = prevWebhook;
      else delete process.env.EMAIL_WEBHOOK_URL;
      resetEnvConfigCache();
    }
  });
});
