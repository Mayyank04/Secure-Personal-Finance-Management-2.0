import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-21');

async function expectZeroCriticalOrSeriousA11yViolations(
  page: import('@playwright/test').Page,
  label: string
) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();

  const severe = results.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious'
  );
  if (severe.length > 0) {
    const formatted = severe
      .map(
        (v) =>
          `[${v.impact}] ${v.id}: ${v.help} (${v.nodes
            .slice(0, 2)
            .map((n) => n.target.join(' '))
            .join(', ')})`
      )
      .join('\n');
    throw new Error(`WCAG 2.2 AA violations on ${label}:\n${formatted}`);
  }
}

test.describe('Phase 21 — Mobile, PWA Privacy & WCAG 2.2 AA Accessibility', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('validates PWA manifest/icons, enforces zero-API service-worker caching, passes WCAG 2.2 AA axe-core scans, keyboard/focus/zoom/reduced-motion, and mobile layouts', async ({
    page,
    browserName,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // 1. Verify PWA Manifest, Icons & Service Worker Headers
    const manifestRes = await page.request.get('/manifest.webmanifest');
    expect(manifestRes.status()).toBe(200);
    const manifestJson = await manifestRes.json();
    expect(manifestJson.short_name).toBe('CipherLedger');
    expect(manifestJson.display).toBe('standalone');

    const icon192 = await page.request.get('/icons/icon-192.png');
    expect(icon192.status()).toBe(200);
    const iconSvg = await page.request.get('/icons/icon.svg');
    expect(iconSvg.status()).toBe(200);

    const swRes = await page.request.get('/sw.js');
    expect(swRes.status()).toBe(200);
    expect(swRes.headers()['cache-control']).toContain('no-cache');

    // 2. Wait for Landing Page mount, then verify Skip-to-Main-Content Link
    await expect(page.locator('#main-content')).toBeVisible({ timeout: 15_000 });
    const skipLink = page.getByRole('link', { name: 'Skip to main content' });
    await expect(skipLink).toHaveAttribute('href', '#main-content');
    if (browserName === 'webkit') {
      // macOS Safari/WebKit uses Option+Tab (or explicit keyboard focus) for anchor elements
      await skipLink.focus();
    } else {
      await page.keyboard.press('Tab');
    }
    await expect(skipLink).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeVisible();

    // 3. WCAG 2.2 AA Axe Audit on Landing Page (Dark & Light)
    await expectZeroCriticalOrSeriousA11yViolations(page, `Landing Dark (${browserName})`);

    await page.getByTestId('landing-theme-toggle').click();
    await page.waitForTimeout(250);
    await expectZeroCriticalOrSeriousA11yViolations(page, `Landing Light (${browserName})`);
    await page.getByTestId('landing-theme-toggle').click();
    await page.waitForTimeout(250);

    // 4. Accessible Auth Modal Focus Management & Form Error Announcement
    await page.getByRole('button', { name: 'Sign In' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // Submit empty login form -> accessible role="alert" + aria-invalid on email input
    await dialog
      .getByRole('button', { name: /Sign In/i })
      .last()
      .click();
    const alertBox = page.getByTestId('auth-error-alert');
    await expect(alertBox).toBeVisible();
    await expect(alertBox).toHaveAttribute('role', 'alert');
    await expect(page.locator('#auth-email')).toHaveAttribute('aria-invalid', 'true');
    await expectZeroCriticalOrSeriousA11yViolations(page, `Auth Modal Error (${browserName})`);

    // Escape closes dialog cleanly
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();

    // 5. Register synthetic user + seed data to test authenticated views & SW zero-API cache guarantee
    const email = `phase21_a11y_${browserName}_${Date.now()}@cipherledger.test`;
    const today = new Date().toISOString().slice(0, 10);

    await page.evaluate(
      async ({ userEmail, todayDate }) => {
        const { csrfToken } = await fetch('/api/auth/csrf', { credentials: 'include' }).then((r) =>
          r.json()
        );
        const regRes = await fetch('/api/auth/register', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Auth-Mode': 'cookie',
            'X-CSRF-Token': csrfToken,
          },
          body: JSON.stringify({
            name: 'Aarav Kulkarni',
            email: userEmail,
            password: 'A11yPhase21!2026',
            currency: 'USD',
          }),
        });
        const reg = await regRes.json();
        const activeCsrf = reg.csrfToken || csrfToken;
        const headers = {
          'Content-Type': 'application/json',
          'X-Auth-Mode': 'cookie',
          'X-CSRF-Token': activeCsrf,
        };

        await fetch('/api/profile/onboarding', {
          method: 'PATCH',
          credentials: 'include',
          headers,
          body: JSON.stringify({ preferredCurrency: 'USD' }),
        });

        const acc = await fetch('/api/accounts', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            name: 'Mobile Checking',
            institution: 'Meridian Bank',
            accountType: 'BANK',
            currency: 'USD',
            openingBalance: 9200,
          }),
        }).then((r) => r.json());

        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            description: 'Monthly Payroll Deposit',
            amount: 4800,
            type: 'INCOME',
            category: 'Salary',
            merchant: 'Meridian Corp',
            paymentMethod: 'Bank Transfer',
            accountId: acc.account.id,
            date: todayDate,
          }),
        });

        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            description: 'Neighborhood Market',
            amount: 215.4,
            type: 'EXPENSE',
            category: 'Groceries',
            merchant: 'Fresh Mart',
            paymentMethod: 'Debit Card',
            accountId: acc.account.id,
            date: todayDate,
          }),
        });
      },
      { userEmail: email, todayDate: today }
    );

    await page.reload();
    await expect(page.locator('#main-content')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // 6. Verify Service Worker Privacy Invariant: ZERO `/api/` URLs in Browser Cache Storage!
    const cachedApiUrls = await page.evaluate(async () => {
      // Trigger live authenticated API requests
      await fetch('/api/me', { credentials: 'include' });
      await fetch('/api/dashboard', { credentials: 'include' });
      await fetch('/api/reports/monthly', { credentials: 'include' });
      if (!('caches' in window)) return [];
      const names = await caches.keys();
      const apiHits: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const reqs = await cache.keys();
        for (const r of reqs) {
          if (new URL(r.url).pathname.startsWith('/api')) {
            apiHits.push(r.url);
          }
        }
      }
      return apiHits;
    });
    expect(cachedApiUrls).toEqual([]);

    // 7. Authenticated WCAG 2.2 AA Scans: Dashboard (Dark & Light) + Settings PWA Card (Light)
    await expectZeroCriticalOrSeriousA11yViolations(page, `Dashboard Dark (${browserName})`);

    // Navigate to Settings -> verify PWA Install Card & Zero-Financial-Cache Guarantee
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByTestId('pwa-install-card')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Strict Zero-Financial-Cache Guarantee')).toBeVisible();
    await page.getByTestId('theme-toggle-btn').click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(350);
    await expectZeroCriticalOrSeriousA11yViolations(page, `Settings Light (${browserName})`);

    if (browserName === 'chromium') {
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, '03-settings-pwa-light.png'),
        fullPage: true,
      });
    }

    // Switch back to Dark Mode -> Dashboard
    await page.getByTestId('theme-toggle-btn').click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await expect(page.getByText('Neighborhood Market')).toBeVisible({ timeout: 10_000 });

    // 8. Reduced Motion + 200% Zoom Reflow + Multi-Viewport Responsiveness (360..1920)
    await page.emulateMedia({ reducedMotion: 'reduce' });

    const viewports = [
      { width: 1920, height: 1080 },
      { width: 1024, height: 768 },
      { width: 768, height: 1024 },
      { width: 640, height: 450 }, // 200% zoom reflow proxy (1280px / 2)
      { width: 390, height: 844 },
      { width: 360, height: 800 },
    ];

    for (const vp of viewports) {
      await page.setViewportSize(vp);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(180);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(overflow, `Overflow at ${vp.width}x${vp.height} (${browserName})`).toBeLessThanOrEqual(
        2
      );

      if (browserName === 'chromium' && vp.width === 768) {
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, '04-dashboard-tablet-768-dark.png'),
          fullPage: true,
        });
      }

      if (browserName === 'chromium' && vp.width === 390) {
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, '01-mobile-dashboard-390-dark.png'),
          fullPage: false,
        });
      }
    }

    // 9. Verify Mobile Bottom Nav Touch Target Sizes (>= 44x44px) & Quick Actions Focus Trap at 360x800
    const mobileNav = page.getByTestId('mobile-bottom-nav');
    await expect(mobileNav).toBeVisible();
    const minTouchHeight = await mobileNav
      .locator('button')
      .evaluateAll((btns) =>
        Math.min(...btns.map((b) => Math.round(b.getBoundingClientRect().height)))
      );
    expect(minTouchHeight).toBeGreaterThanOrEqual(44);

    await page.getByTestId('mobile-quick-actions-btn').click();
    const quickSheet = page.getByTestId('mobile-quick-actions-sheet');
    await expect(quickSheet).toBeVisible();
    await expect(quickSheet).toHaveAttribute('aria-modal', 'true');

    if (browserName === 'chromium') {
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, '02-mobile-quick-sheet-360-dark.png'),
        fullPage: false,
      });
    }

    // Escape closes Quick Actions sheet cleanly
    await page.keyboard.press('Escape');
    await expect(quickSheet).not.toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});
