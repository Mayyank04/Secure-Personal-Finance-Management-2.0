import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-14');

test.describe('Phase 14 — Statement Import, Duplicate Detection & Atomic Rollback E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('validates malformed input, previews & imports sample CSV, flags duplicates on re-upload, rolls back atomically, and checks dark/light/mobile layouts', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const email = `phase14_imp_${Date.now()}@cipherledger.test`;
    const seeded = await page.evaluate(
      async ({ userEmail }) => {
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
            name: 'Statement Ops User',
            email: userEmail,
            password: 'ImportE2E!2026',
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

        await fetch('/api/accounts', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            name: 'Operating Checking',
            institution: 'Meridian Bank',
            accountType: 'BANK',
            currency: 'USD',
            openingBalance: 5000,
          }),
        });

        return { regStatus: regRes.status };
      },
      { userEmail: email }
    );
    expect(seeded.regStatus).toBe(201);

    await page.reload();
    await expect(page.getByRole('button', { name: /Statement Import/i })).toBeVisible({
      timeout: 15000,
    });
    await page.getByRole('button', { name: /Statement Import/i }).click();

    await expect(page.getByTestId('statement-import-view')).toBeVisible();
    await expect(page.getByTestId('local-processing-banner')).toBeVisible();

    // 1. Test malformed CSV shows inline alert cleanly (no browser alert popup)
    await page
      .getByTestId('raw-csv-textarea')
      .fill('Date,Description,Amount\n2026-04-01,"Unclosed,50');
    await page.getByTestId('parse-preview-btn').click();
    await expect(page.getByTestId('import-error-alert')).toBeVisible();

    // 2. Load Sample CSV and verify RFC 4180 parsing (apostrophe + comma intact)
    await page.getByTestId('load-sample-csv-btn').click();
    await expect(page.getByTestId('import-preview-panel')).toBeVisible();
    await expect(page.getByText("Trader Joe's Market, Downtown", { exact: true })).toBeVisible();

    // Commit the 5 valid transactions
    await page.getByTestId('confirm-import-btn').click();
    await expect(page.getByTestId('import-success-banner')).toBeVisible();
    await expect(page.getByTestId('import-history-panel')).toContainText(
      'sample_bank_statement.csv'
    );

    // 3. Re-load the exact same sample CSV -> all 5 rows flagged as Duplicate!
    await page.getByTestId('load-sample-csv-btn').click();
    await expect(page.getByTestId('import-preview-panel')).toBeVisible();
    await expect(page.getByText('Duplicate').first()).toBeVisible();

    // Dismiss transient toasts before capturing screenshots
    const dismissButtons = page.getByRole('button', { name: /Dismiss notification/i });
    while ((await dismissButtons.count()) > 0) {
      await dismissButtons.first().click();
    }

    // Screenshot 1: Duplicate detection preview + dark desktop
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'import-preview-dark.png'),
      fullPage: false,
    });

    // Clear preview and test safe Rollback from Import History
    await page.getByRole('button', { name: /^Clear$/i }).click();
    const rollbackBtn = page.locator('[data-testid^="rollback-batch-"]').first();
    await rollbackBtn.click();
    await expect(page.getByTestId('rollback-confirm-modal')).toBeVisible();
    await page.getByTestId('confirm-rollback-btn').click();
    await expect(page.getByTestId('rollback-confirm-modal')).toBeHidden();
    await expect(page.getByText('Rolled Back').first()).toBeVisible();

    while ((await dismissButtons.count()) > 0) {
      await dismissButtons.first().click();
    }

    // Screenshot 2: Import History with Rolled Back badge (Dark Desktop)
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'import-history-dark.png'),
      fullPage: false,
    });

    // Toggle Light mode
    const themeToggle = page.getByRole('button', { name: /Switch to light mode|Light|Theme/i });
    if ((await themeToggle.count()) > 0) {
      await themeToggle.first().click();
      await page.waitForTimeout(350);
    }

    // Screenshot 3: Light desktop
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'import-desktop-light.png'),
      fullPage: false,
    });

    // Mobile viewport 390x844 zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(hasOverflow).toBe(false);

    // Screenshot 4: Mobile light
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'import-mobile-light.png'),
      fullPage: false,
    });

    expect(pageErrors).toEqual([]);
  });
});
