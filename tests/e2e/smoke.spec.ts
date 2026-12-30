import { test, expect } from '@playwright/test';

test.describe('Phase 01 Production Build & API Smoke E2E', () => {
  test('renders landing page cleanly with zero console errors and working signup trigger', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');
    await expect(page.getByText('Institutional Security for Personal Capital')).toBeVisible();

    // Verify our strict-TS fix: "Create Account with MFA" opens signup modal
    await page.getByRole('button', { name: /Create Account with MFA/i }).click();
    await expect(
      page.getByRole('button', { name: /Initialize Cryptographic Vault/i })
    ).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test('exposes /api/live with correlation ID and returns JSON 404 for unknown API paths', async ({
    request,
  }) => {
    const live = await request.get('/api/live');
    expect(live.status()).toBe(200);
    expect(live.headers()['x-request-id']).toBeTruthy();
    const liveJson = await live.json();
    expect(liveJson.status).toBe('ok');

    const missing = await request.get('/api/nonexistent-phase01-check');
    expect(missing.status()).toBe(404);
    const missingJson = await missing.json();
    expect(missingJson.code).toBe('API_ROUTE_NOT_FOUND');
  });

  test('authenticates via HttpOnly cookies without storing session tokens in localStorage', async ({
    page,
    context,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');
    await page.getByRole('button', { name: /Create Account with MFA/i }).click();

    const uniqueEmail = `e2e_cookie_${Date.now()}@cipherledger.test`;
    await page.getByPlaceholder('e.g. Sarah Jenkins').fill('Cookie Auth E2E');
    await page.getByPlaceholder('name@example.com').fill(uniqueEmail);
    await page.getByPlaceholder('••••••••••••').fill('CookieVault!2026');
    await page.getByRole('button', { name: /Initialize Cryptographic Vault/i }).click();

    // Wait for registration & authenticated session cookie
    await expect
      .poll(async () => {
        const cookies = await context.cookies();
        return cookies.some((c) => c.name === 'cl_session' && c.httpOnly === true);
      })
      .toBe(true);

    const cookies = await context.cookies();
    const sessionCookie = cookies.find((c) => c.name === 'cl_session');
    const csrfCookie = cookies.find((c) => c.name === 'cl_csrf');
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(sessionCookie?.sameSite).toBe('Lax');
    expect(csrfCookie?.httpOnly).toBe(false);

    // Verify zero auth tokens written to localStorage
    const storedToken = await page.evaluate(() =>
      window.localStorage.getItem('fintech_session_token')
    );
    expect(storedToken).toBeNull();

    // Reload page and confirm HttpOnly session persists seamlessly
    await page.reload();
    const sessionProbe = await page.evaluate(async () => {
      const r = await fetch('/api/auth/session', { credentials: 'include' });
      return r.json();
    });
    expect(sessionProbe.authenticated).toBe(true);
    expect(sessionProbe.user.email).toBe(uniqueEmail);
    expect(pageErrors).toEqual([]);
  });

  test('does NOT expose backend server bundles, sourcemaps, or env files via HTTP', async ({
    request,
  }) => {
    const probePaths = ['/server.cjs', '/server.cjs.map', '/index.cjs', '/index.cjs.map', '/.env'];
    for (const probePath of probePaths) {
      const res = await request.get(probePath);
      const body = await res.text();
      expect(body).not.toContain('SESSION_SECRET');
      expect(body).not.toContain('DATABASE_URL');
      expect(body).not.toContain('"mappings":');
      expect(body).not.toContain('require("express")');
    }
  });
});
