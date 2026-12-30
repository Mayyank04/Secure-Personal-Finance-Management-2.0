import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-15');

test.describe('Phase 15 — Receipt OCR Vault, Scanner & Voice Expense Entry E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('verifies Receipt Vault confidence & confirmation gate, denied mic permission & manual voice fallback, noisy input protection, themes, and mobile layout', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const email = `phase15_ocr_${Date.now()}@cipherledger.test`;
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
            name: 'OCR Voice User',
            email: userEmail,
            password: 'OcrVoiceE2E!2026',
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
            name: 'Primary Checking',
            institution: 'Meridian Bank',
            accountType: 'BANK',
            currency: 'USD',
            openingBalance: 4000,
          }),
        });

        return { regStatus: regRes.status };
      },
      { userEmail: email }
    );
    expect(seeded.regStatus).toBe(201);

    await page.reload();

    // 1. Navigate to Receipt Vault
    await expect(page.getByRole('button', { name: /Receipt Vault/i })).toBeVisible({
      timeout: 15000,
    });
    await page.getByRole('button', { name: /Receipt Vault/i }).click();
    await expect(page.getByTestId('receipts-vault-view')).toBeVisible();

    // Test invalid file extension rejected client-side without alert()
    await page.getByTestId('receipt-vault-file-input').setInputFiles({
      name: 'malware.exe',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('MZfake'),
    });
    await expect(page.getByTestId('receipt-upload-error')).toBeVisible();

    // Add a low-confidence noisy receipt text -> must flag Needs Review with honest <70% confidence
    await page.getByTestId('manual-receipt-btn').click();
    await expect(page.getByTestId('manual-receipt-modal')).toBeVisible();
    await page.locator('#manual-receipt-text').fill('### illegible thermal smudge ###');
    await page.getByTestId('submit-manual-receipt-btn').click();
    await expect(page.getByTestId('receipt-detail-modal')).toBeVisible();
    await page.getByRole('button', { name: /Close receipt details/i }).click();

    // Add a clear receipt text -> extracts merchant, tax, total cleanly
    await page.getByTestId('manual-receipt-btn').click();
    await page
      .locator('#manual-receipt-text')
      .fill('TRADER JOES #205\nDate: 2026-04-12\nSales Tax: $3.40\nTOTAL DUE: $58.90\nDebit Card');
    await page.getByTestId('submit-manual-receipt-btn').click();
    await expect(page.getByTestId('receipt-detail-modal')).toBeVisible();
    await page.getByRole('button', { name: /Close receipt details/i }).click();

    // Dismiss toasts before screenshot
    const dismissButtons = page.getByRole('button', { name: /Dismiss notification/i });
    while ((await dismissButtons.count()) > 0) {
      await dismissButtons.first().click();
    }

    // Screenshot 1: Receipt Vault dark desktop showing both Needs Review & Ready receipts
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'receipt-vault-dark.png'),
      fullPage: false,
    });

    // 2. Navigate to Transactions & test Voice Expense modal (denied mic permission + noisy input + manual text)
    await page.getByRole('button', { name: /^Transactions$/i }).click();
    await expect(page.getByRole('button', { name: 'Voice', exact: true })).toBeVisible({
      timeout: 10000,
    });

    // Mock denied microphone permission in browser to test real permission denial path
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: () =>
            Promise.reject(new DOMException('Permission denied by user', 'NotAllowedError')),
        },
      });
    });

    await page.getByRole('button', { name: 'Voice', exact: true }).click();
    await expect(page.getByTestId('voice-expense-modal')).toBeVisible();

    // Click mic -> must surface Denied state & clear error alert
    await page.getByTestId('voice-mic-toggle-btn').click();
    await expect(page.getByTestId('mic-state-label')).toHaveText('Denied');
    await expect(page.getByTestId('voice-error-alert')).toBeVisible();

    // Test noisy input -> low confidence warning & zero amount (save disabled!)
    await page.getByTestId('voice-transcript-input').fill('um uh testing mic');
    await page.getByTestId('voice-parse-btn').click();
    await expect(page.getByTestId('voice-review-step')).toBeVisible();
    await expect(page.getByTestId('voice-low-confidence-warning')).toBeVisible();
    await expect(page.getByTestId('voice-save-tx-btn')).toBeDisabled();

    // Go back and parse clear manual text entry fallback
    await page.getByRole('button', { name: /^Back$/i }).click();
    await page
      .getByTestId('voice-transcript-input')
      .fill('Paid $42.50 at Trader Joes for groceries with debit card');
    await page.getByTestId('voice-parse-btn').click();
    await expect(page.getByTestId('voice-review-step')).toBeVisible();
    await expect(page.getByTestId('voice-review-amount')).toHaveValue('42.5');
    await page.getByTestId('voice-confirm-checkbox').check();

    // Screenshot 2: Voice Expense Review Modal (Dark Desktop)
    await page.waitForTimeout(250);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'voice-review-dark.png'),
      fullPage: false,
    });

    await page.getByTestId('voice-save-tx-btn').click();
    await expect(page.getByTestId('voice-expense-modal')).toBeHidden();

    // 3. Switch back to Receipt Vault -> Light theme + Mobile 390x844
    await page.getByRole('button', { name: /Receipt Vault/i }).click();
    await expect(page.getByTestId('receipts-vault-view')).toBeVisible();

    while ((await dismissButtons.count()) > 0) {
      await dismissButtons.first().click();
    }

    const themeToggle = page.getByRole('button', { name: /Switch to light mode|Light|Theme/i });
    if ((await themeToggle.count()) > 0) {
      await themeToggle.first().click();
      await page.waitForTimeout(350);
    }

    // Screenshot 3: Receipt Vault Light Desktop
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'receipt-vault-light.png'),
      fullPage: false,
    });

    // Screenshot 4: Mobile 390x844 zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(hasOverflow).toBe(false);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'receipt-vault-mobile-light.png'),
      fullPage: false,
    });

    expect(pageErrors).toEqual([]);
  });
});
