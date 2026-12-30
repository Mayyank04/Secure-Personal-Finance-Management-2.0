import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import app, { initDb } from '../../server.js';

describe('API Foundation Smoke & Contract Tests (Supertest)', () => {
  beforeAll(async () => {
    if (!process.env.DATABASE_URL) {
      process.env.SQLITE_STORAGE_DIR = '/tmp/cipherledger-vitest-smoke';
    }
    process.env.DEMO_MODE = 'true';
    await initDb();
  });

  it('serves GET /api/live with correlation ID and security headers', async () => {
    const res = await request(app).get('/api/live');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.headers['x-request-id']).toMatch(/^[A-Za-z0-9._-]{8,64}$/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['x-xss-protection']).toBeUndefined();
  });

  it('preserves valid incoming X-Request-Id and rejects malformed IDs', async () => {
    const echoed = await request(app).get('/api/live').set('X-Request-Id', 'corr-smoke-12345678');
    expect(echoed.headers['x-request-id']).toBe('corr-smoke-12345678');

    const sanitized = await request(app)
      .get('/api/live')
      .set('X-Request-Id', '<script>alert(1)</script>');
    expect(sanitized.headers['x-request-id']).not.toContain('<script>');
    expect(sanitized.headers['x-request-id']).toMatch(/^[A-Za-z0-9._-]{8,64}$/);
  });

  it('serves GET /api/health and GET /api/ready as connected', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.database).toBe('connected');

    const ready = await request(app).get('/api/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.ready).toBe(true);
    expect(ready.body.database).toBe('connected');
  });

  it('returns structured JSON 404 for unknown /api/* routes', async () => {
    const res = await request(app).get('/api/this-route-does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('API_ROUTE_NOT_FOUND');
    expect(res.body.correlationId).toBeTruthy();
  });

  it('returns centralized 400 MALFORMED_JSON for broken JSON payloads', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email": "broken');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('MALFORMED_JSON');
    expect(res.body.correlationId).toBeTruthy();
  });

  it('enforces auth on protected routes and validates Zod-backed security endpoints', async () => {
    const unauth = await request(app).get('/api/security/overview');
    expect(unauth.status).toBe(401);

    const demoLogin = await request(app).post('/api/auth/demo-session').send({});
    expect(demoLogin.status).toBe(200);
    expect(demoLogin.body.token).toBeTruthy();

    const token = demoLogin.body.token as string;
    const overview = await request(app)
      .get('/api/security/overview')
      .set('Authorization', `Bearer ${token}`);
    expect(overview.status).toBe(200);
    expect(overview.body.accountSecurity).toBeDefined();

    // Invalid timeout (< 5 min) caught by Zod validateBody middleware
    const badTimeout = await request(app)
      .patch('/api/security/session-timeout')
      .set('Authorization', `Bearer ${token}`)
      .send({ timeoutMinutes: 1 });
    expect(badTimeout.status).toBe(400);
    expect(badTimeout.body.code).toBe('VALIDATION_ERROR');

    // Valid timeout succeeds
    const okTimeout = await request(app)
      .patch('/api/security/session-timeout')
      .set('Authorization', `Bearer ${token}`)
      .send({ timeoutMinutes: 45 });
    expect(okTimeout.status).toBe(200);
    expect(okTimeout.body.timeoutMinutes).toBe(45);
  });

  it('ensures dist/client (when built) contains zero server bundles, sourcemaps, or env files', () => {
    const clientDir = path.join(process.cwd(), 'dist', 'client');
    if (!fs.existsSync(clientDir)) {
      return;
    }

    const walk = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      return entries.flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
      });
    };

    const files = walk(clientDir);
    const forbidden = files.filter(
      (f) => f.endsWith('.cjs') || f.endsWith('.map') || path.basename(f).startsWith('.env')
    );
    expect(forbidden).toEqual([]);
  });
});
