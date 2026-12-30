import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-10');

test.describe('Phase 10 — Atomic Transactions, Account Transfers & Safe Reversals E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('executes expense, refund, atomic transfer, inline category edit, safe reversal, dashboard exclusion, and mobile layout', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Register fresh USD user and seed 2 USD accounts via authenticated cookie session
    const email = `phase10_tx_${Date.now()}@cipherledger.test`;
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
            name: 'Ledger Operator',
            email: userEmail,
            password: 'TransactionsE2E!2026',
            currency: 'USD',
          }),
        });
        const reg = await regRes.json();
        const activeCsrf = reg.csrfToken || csrfToken;

        await fetch('/api/profile/onboarding', {
          method: 'PATCH',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Auth-Mode': 'cookie',
            'X-CSRF-Token': activeCsrf,
          },
          body: JSON.stringify({ preferredCurrency: 'USD' }),
        });

        const acc1Res = await fetch('/api/accounts', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Auth-Mode': 'cookie',
            'X-CSRF-Token': activeCsrf,
          },
          body: JSON.stringify({
            name: 'Primary Checking',
            institution: 'Mercury Bank',
            accountType: 'BANK',
            currency: 'USD',
            openingBalance: 4000,
          }),
        });
        const acc2Res = await fetch('/api/accounts', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Auth-Mode': 'cookie',
            'X-CSRF-Token': activeCsrf,
          },
          body: JSON.stringify({
            name: 'Reserve Savings',
            institution: 'Ally Bank',
            accountType: 'SAVINGS',
            currency: 'USD',
            openingBalance: 1000,
          }),
        });

        return {
          regStatus: regRes.status,
          acc1Id: (await acc1Res.json()).account?.id,
          acc2Id: (await acc2Res.json()).account?.id,
        };
      },
      { userEmail: email }
    );

    expect(seeded.regStatus).toBe(201);
    expect(seeded.acc1Id).toBeTruthy();
    expect(seeded.acc2Id).toBeTruthy();

    await page.reload();
    await page
      .locator('aside[aria-label="Primary navigation"]')
      .getByRole('button', { name: 'Transactions' })
      .click();
    await expect(page.getByTestId('transactions-view')).toBeVisible({ timeout: 10000 });

    // 1. Add Income (+2000)
    await page.getByTestId('open-add-tx-modal-btn').click();
    const txDialog = page.getByRole('dialog');
    await txDialog.getByRole('button', { name: 'Income', exact: true }).click();
    await txDialog.getByLabel('Description', { exact: true }).fill('Biweekly Engineering Payroll');
    await txDialog.getByLabel('Amount', { exact: true }).fill('2000');
    await txDialog.getByLabel('Category', { exact: true }).selectOption('Salary');
    await txDialog.getByTestId('submit-tx-btn').click();
    await expect(
      page.getByRole('button', { name: 'Biweekly Engineering Payroll', exact: true })
    ).toBeVisible({
      timeout: 10000,
    });

    // 2. Add Expense (-320)
    await page.getByTestId('open-add-tx-modal-btn').click();
    await txDialog.getByLabel('Description', { exact: true }).fill('Whole Foods Organic Market');
    await txDialog.getByLabel('Amount', { exact: true }).fill('320');
    await txDialog.getByLabel('Category', { exact: true }).selectOption('Groceries');
    await txDialog.getByTestId('submit-tx-btn').click();
    await expect(
      page.getByRole('button', { name: 'Whole Foods Organic Market', exact: true })
    ).toBeVisible({
      timeout: 10000,
    });

    // 3. Add Refund (+45)
    await page.getByTestId('open-add-tx-modal-btn').click();
    await txDialog.getByRole('button', { name: 'Refund', exact: true }).click();
    await txDialog.getByLabel('Description', { exact: true }).fill('Whole Foods Price Refund');
    await txDialog.getByLabel('Amount', { exact: true }).fill('45');
    await txDialog.getByLabel('Category', { exact: true }).selectOption('Groceries');
    await txDialog.getByTestId('submit-tx-btn').click();
    await expect(
      page.getByRole('button', { name: 'Whole Foods Price Refund', exact: true })
    ).toBeVisible({
      timeout: 10000,
    });

    // 4. Execute Atomic Transfer ($750 Checking -> Savings)
    await page.getByTestId('open-transfer-modal-btn').click();
    await txDialog.getByLabel('From Account', { exact: true }).selectOption(seeded.acc1Id);
    await txDialog.getByLabel('To Account', { exact: true }).selectOption(seeded.acc2Id);
    await txDialog.getByLabel('Amount', { exact: true }).fill('750');
    await txDialog
      .getByLabel('Description (Optional)', { exact: true })
      .fill('Emergency Reserve Sweep');
    await txDialog.getByTestId('submit-transfer-btn').click();
    await expect(
      page.getByRole('button', { name: 'Emergency Reserve Sweep (Out)', exact: true })
    ).toBeVisible({
      timeout: 10000,
    });

    // Capture Dark Desktop Ledger Screenshot
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'transactions-dark-1440.png'),
      fullPage: true,
    });

    // 5. Inspect Expense, run Inline Category Override -> Shopping, then Safe Reversal
    await page.getByRole('button', { name: 'Whole Foods Organic Market', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Transaction Details' })).toBeVisible();
    await page.getByLabel('Quick Category Override').selectOption('Shopping');
    await page.getByTestId('save-inline-category-btn').click();
    await expect(page.getByTestId('save-inline-category-btn')).toBeDisabled({ timeout: 10000 });

    // Capture Details & Reversal Modal Screenshot
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'transactions-details-modal-1440.png'),
      fullPage: false,
    });

    // Trigger Safe Reversal on Whole Foods Organic Market
    await page.getByLabel('Reversal reason').fill('Duplicate charge reversal');
    await page.getByTestId('reverse-tx-btn').click();
    await expect(
      page.getByRole('button', { name: 'Reversal: Whole Foods Organic Market', exact: true })
    ).toBeVisible({
      timeout: 10000,
    });

    // 6. Navigate to Dashboard and confirm Transfer ($750) is NOT counted in Income ($2,000) or Expenses
    await page
      .locator('aside[aria-label="Primary navigation"]')
      .getByRole('button', { name: 'Dashboard' })
      .click();
    await expect(page.getByTestId('kpi-income')).toContainText('$2,000', {
      timeout: 10000,
    });
    await expect(page.getByTestId('kpi-expenses')).toContainText('$0', {
      timeout: 10000,
    });

    // 7. Return to Transactions, test Light mode & Mobile 390x844 layout
    await page
      .locator('aside[aria-label="Primary navigation"]')
      .getByRole('button', { name: 'Transactions' })
      .click();
    await expect(page.getByTestId('transactions-view')).toBeVisible({ timeout: 10000 });

    // Toggle to Light mode and wait for 150ms theme transition to settle
    await page.getByRole('button', { name: /switch to light theme/i }).click();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'transactions-light-1440.png'),
      fullPage: true,
    });

    // Switch back to Dark and check Mobile 390x844 zero horizontal page overflow
    await page.getByRole('button', { name: /switch to dark theme/i }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(hasHorizontalOverflow).toBe(false);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'transactions-mobile-390.png'),
      fullPage: true,
    });

    expect(pageErrors).toEqual([]);
  });
});
