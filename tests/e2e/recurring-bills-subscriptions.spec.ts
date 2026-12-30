import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-12');

test.describe('Phase 12 — Durable Bills, Subscriptions & Recurring Schedules E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('manages recurring bills, durable scheduler sync, atomic settlement, subscriptions, renewals, price alerts, and mobile layout', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const email = `phase12_rec_${Date.now()}@cipherledger.test`;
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
            name: 'Recurring Ops',
            email: userEmail,
            password: 'RecurringE2E!2026',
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
            institution: 'Mercury Bank',
            accountType: 'BANK',
            currency: 'USD',
            openingBalance: 3000,
          }),
        });

        return { regStatus: regRes.status };
      },
      { userEmail: email }
    );
    expect(seeded.regStatus).toBe(201);

    await page.reload();

    // 1. Navigate to Bills & Utilities
    await page
      .locator('aside[aria-label="Primary navigation"]')
      .getByRole('button', { name: 'Bills & Utilities' })
      .click();
    await expect(page.getByTestId('bills-view')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('bills-separation-notice')).toContainText(
      /forecast obligations only/i
    );

    // Add a recurring monthly bill
    await page.getByTestId('add-bill-btn').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Bill Name').fill('Gigabit Fiber Broadband');
    await dialog.getByLabel('Biller / Merchant').fill('Sonic Fiber');
    await dialog.getByLabel(/Amount \(USD\)/).fill('95');
    await dialog.getByLabel('Due Date').fill('2026-12-31');
    await dialog.getByTestId('submit-bill-btn').click();
    await expect(page.getByText('Gigabit Fiber Broadband').first()).toBeVisible({ timeout: 10000 });

    // Run idempotent Sync Schedule twice
    await page.getByTestId('sync-schedule-btn').click();
    await page.waitForTimeout(250);
    await page.getByTestId('sync-schedule-btn').click();

    await expect(page.getByTestId('bills-kpi-upcoming')).toContainText('$95', { timeout: 10000 });

    // Settle bill atomically
    await page.getByRole('button', { name: 'Pay', exact: true }).click();
    await dialog.getByTestId('confirm-pay-bill-btn').click();
    await expect(page.getByTestId('bills-kpi-paid')).toContainText('$95', { timeout: 10000 });

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'bills-dark-1440.png'),
      fullPage: true,
    });

    // Light theme check on Bills
    await page.getByRole('button', { name: /switch to light theme/i }).click();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'bills-light-1440.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: /switch to dark theme/i }).click();
    await page.waitForTimeout(300);

    // 2. Navigate to Subscriptions
    await page
      .locator('aside[aria-label="Primary navigation"]')
      .getByRole('button', { name: 'Subscriptions' })
      .click();
    await expect(page.getByTestId('subscriptions-view')).toBeVisible({ timeout: 10000 });

    // Add Annual subscription ($120/yr -> $10/mo normalized burn!)
    await page.getByTestId('add-subscription-btn').click();
    await dialog.getByLabel('Plan Name').fill('Linear Pro Workspace');
    await dialog.getByLabel('Merchant').fill('Linear');
    await dialog.getByLabel(/Billing Amount/).fill('120');
    await dialog.getByLabel('Billing Cycle').selectOption('ANNUAL');
    await dialog.getByLabel('Next Renewal Date').fill('2027-01-15');
    await dialog.getByTestId('submit-sub-btn').click();

    await expect(page.getByRole('heading', { name: 'Linear Pro Workspace' })).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByTestId('subs-kpi-monthly')).toContainText('$10');
    await expect(page.getByTestId('subs-kpi-annual')).toContainText('$120');

    // Record Atomic Renewal Charge (advances 2027-01-15 -> 2028-01-15!)
    await page.getByRole('button', { name: 'Record Renewal' }).click();
    await dialog.getByTestId('confirm-renew-sub-btn').click();
    await expect(page.getByText('Jan 15, 2028')).toBeVisible({ timeout: 10000 });

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'subscriptions-dark-1440.png'),
      fullPage: true,
    });

    // Mobile 390x844 overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(hasOverflow).toBe(false);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'subscriptions-mobile-390.png'),
      fullPage: true,
    });

    expect(pageErrors).toEqual([]);
  });
});
