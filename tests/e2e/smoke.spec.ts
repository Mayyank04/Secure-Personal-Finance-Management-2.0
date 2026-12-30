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
