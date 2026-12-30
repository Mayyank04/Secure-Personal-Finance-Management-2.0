import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-13');

test.describe('Phase 13 — Debt, Loans, Amortization & Prepayment E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('manages zero-interest and variable-rate loans, prepayment simulator, linked repayment, light/dark themes, and mobile layout', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const email = `phase13_loans_${Date.now()}@cipherledger.test`;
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
            name: 'Debt Planning User',
            email: userEmail,
            password: 'LoansE2E!2026',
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

        const accRes = await fetch('/api/accounts', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            name: 'Primary Checking',
            institution: 'Meridian Bank',
            accountType: 'BANK',
            currency: 'USD',
            openingBalance: 25000,
          }),
        });
        const acc = await accRes.json();

        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            accountId: acc.account.id,
            date: new Date().toISOString().split('T')[0],
            description: 'Monthly Payroll Deposit',
            amount: 8000,
            type: 'INCOME',
            category: 'Salary',
            paymentMethod: 'Bank Transfer',
            merchant: 'Meridian Payroll',
          }),
        });

        return { regStatus: regRes.status };
      },
      { userEmail: email }
    );
    expect(seeded.regStatus).toBe(201);

    await page.reload();
    await expect(page.getByRole('button', { name: /Debt & Loans/i })).toBeVisible({
      timeout: 15000,
    });
    await page.getByRole('button', { name: /Debt & Loans/i }).click();

    await expect(page.getByTestId('debt-tracker-view')).toBeVisible();
    await expect(page.getByTestId('lender-disclaimer-banner')).toBeVisible();

    // 1. Add a 0% APR zero-interest loan through UI
    await page.getByTestId('add-loan-btn').click();
    await expect(page.getByTestId('loan-form-modal')).toBeVisible();
    await page.locator('#loan-name-input').fill('Zero-APR Studio Hardware');
    await page.locator('#loan-lender-input').fill('Apex Equipment');
    await page.locator('#loan-type-select').selectOption('OTHER');
    await page.locator('#loan-rate-type-select').selectOption('FIXED');
    await page.locator('#loan-principal-input').fill('1200');
    await page.locator('#loan-balance-input').fill('1200');
    await page.locator('#loan-apr-input').fill('0');
    await page.locator('#loan-tenure-input').fill('6');
    await page.getByTestId('submit-loan-btn').click();

    await expect(page.getByRole('heading', { name: 'Zero-APR Studio Hardware' })).toBeVisible();
    await expect(page.getByText('0% APR').first()).toBeVisible();

    // 2. Add a Variable-Rate vehicle loan through UI
    await page.getByTestId('add-loan-btn').click();
    await expect(page.getByTestId('loan-form-modal')).toBeVisible();
    await page.locator('#loan-name-input').fill('EV Floating Auto Loan');
    await page.locator('#loan-lender-input').fill('Meridian Auto Finance');
    await page.locator('#loan-type-select').selectOption('VEHICLE_LOAN');
    await page.locator('#loan-rate-type-select').selectOption('VARIABLE');
    await page.locator('#loan-principal-input').fill('18000');
    await page.locator('#loan-balance-input').fill('15000');
    await page.locator('#loan-apr-input').fill('8.5');
    await page.locator('#loan-tenure-input').fill('36');
    await page.getByTestId('submit-loan-btn').click();

    await expect(page.getByRole('heading', { name: 'EV Floating Auto Loan' })).toBeVisible();
    await expect(page.getByText('Variable APR').first()).toBeVisible();

    // 3. Open Amortization Schedule & Prepayment Simulator on Variable-Rate loan
    const scheduleButtons = page.locator('[data-testid^="loan-schedule-btn-"]');
    await scheduleButtons.first().click();
    await expect(page.getByTestId('amortization-modal')).toBeVisible();
    await expect(page.getByText(/Rounding policy:/i)).toBeVisible();

    // Run prepayment simulation
    await page.locator('#prepay-lump-sum').fill('2500');
    await page.locator('#prepay-extra-monthly').fill('150');
    await page.getByTestId('run-prepayment-btn').click();
    await expect(page.getByTestId('prepayment-results')).toBeVisible();

    // Screenshot 1: Amortization & Prepayment Simulator Modal (Dark Desktop)
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'loans-amortization-dark.png'),
      fullPage: false,
    });

    await page.getByRole('button', { name: /Close amortization modal/i }).click();
    await expect(page.getByTestId('amortization-modal')).toBeHidden();

    // 4. Record linked payment on the first active loan
    const payButtons = page.locator('[data-testid^="loan-pay-btn-"]');
    await payButtons.first().click();
    await expect(page.getByTestId('record-payment-modal')).toBeVisible();
    await page.getByTestId('confirm-loan-payment-btn').click();
    await expect(page.getByTestId('record-payment-modal')).toBeHidden();

    // Dismiss transient toasts so full portfolio cards and mobile KPIs are unobstructed in visual audit
    const dismissButtons = page.getByRole('button', { name: /Dismiss notification/i });
    while ((await dismissButtons.count()) > 0) {
      await dismissButtons.first().click();
    }

    // Screenshot 2: Debt & Loans Portfolio (Dark Desktop 1440x900)
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'loans-desktop-dark.png'),
      fullPage: false,
    });

    // 5. Toggle Light Theme and verify contrast & clean styling
    const themeToggle = page.getByRole('button', { name: /Switch to light mode|Light|Theme/i });
    if ((await themeToggle.count()) > 0) {
      await themeToggle.first().click();
      await page.waitForTimeout(350);
    }
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'loans-desktop-light.png'),
      fullPage: false,
    });

    // 6. Mobile viewport check (390x844, zero horizontal overflow)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(hasOverflow).toBe(false);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'loans-mobile-light.png'),
      fullPage: false,
    });

    expect(pageErrors).toEqual([]);
  });
});
