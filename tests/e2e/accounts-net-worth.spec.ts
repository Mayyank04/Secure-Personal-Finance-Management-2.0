import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-09');

test.describe('Phase 09 — Accounts Lifecycle, Reconciliation & Net Worth E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('manages multi-currency accounts, credit limits, statement reconciliation, balance history, archiving, and mobile layout', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Register fresh USD user via HttpOnly cookie session
    const email = `phase09_acc_${Date.now()}@cipherledger.test`;
    const regStatus = await page.evaluate(
      async ({ userEmail }) => {
        const { csrfToken } = await fetch('/api/auth/csrf', { credentials: 'include' }).then((r) =>
          r.json()
        );
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Auth-Mode': 'cookie',
            'X-CSRF-Token': csrfToken,
          },
          body: JSON.stringify({
            name: 'Accounts Auditor',
            email: userEmail,
            password: 'AccountsE2E!2026',
            currency: 'USD',
          }),
        });
        const reg = await res.json();
        await fetch('/api/profile/onboarding', {
          method: 'PATCH',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Auth-Mode': 'cookie',
            'X-CSRF-Token': reg.csrfToken || csrfToken,
          },
          body: JSON.stringify({ preferredCurrency: 'USD' }),
        });
        return res.status;
      },
      { userEmail: email }
    );
    expect(regStatus).toBe(201);

    await page.reload();
    await page
      .locator('aside[aria-label="Primary navigation"]')
      .getByRole('button', { name: 'Accounts' })
      .click();
    await expect(page.getByTestId('accounts-view')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('no-live-bank-notice')).toContainText(
      /does not claim live bank connectivity/i
    );

    // 1. Create a Savings account (USD)
    await page.getByTestId('add-account-btn').click();
    await page.getByLabel('Account Name').fill('Emergency High-Yield Savings');
    await page.getByLabel('Institution / Custodian').fill('Ally Bank');
    await page.getByLabel('Account Type').selectOption('SAVINGS');
    await page.getByLabel('Account Currency').selectOption('USD');
    await page.getByLabel(/Opening Balance/i).fill('6000');
    await page.getByTestId('save-account-submit-btn').click();
    await expect(page.getByRole('heading', { name: 'Emergency High-Yield Savings' })).toBeVisible({
      timeout: 10000,
    });

    // 2. Create a Credit Card with limit & balance owed (USD)
    await page.getByTestId('add-account-btn').click();
    await page.getByLabel('Account Name').fill('Sapphire Preferred');
    await page.getByLabel('Institution / Custodian').fill('Chase');
    await page.getByLabel('Account Type').selectOption('CREDIT_CARD');
    await page.getByLabel('Account Currency').selectOption('USD');
    await page.getByLabel(/Opening Balance Owed/i).fill('500');
    await page.getByLabel(/Credit Limit/i).fill('5000');
    await page.getByTestId('save-account-submit-btn').click();
    await expect(page.getByRole('heading', { name: 'Sapphire Preferred' })).toBeVisible({
      timeout: 10000,
    });

    // 3. Create an EUR Real Asset for multi-currency check
    await page.getByTestId('add-account-btn').click();
    await page.getByLabel('Account Name').fill('Euro Treasury Note');
    await page.getByLabel('Institution / Custodian').fill('Interactive Brokers');
    await page.getByLabel('Account Type').selectOption('ASSET');
    await page.getByLabel('Account Currency').selectOption('EUR');
    await page.getByLabel(/Opening Balance/i).fill('1500');
    await page.getByTestId('save-account-submit-btn').click();
    await expect(page.getByRole('heading', { name: 'Euro Treasury Note' })).toBeVisible({
      timeout: 10000,
    });

    // Verify reconciled totals & multi-currency strip
    await expect(page.getByTestId('accounts-multi-currency-strip')).toBeVisible();
    await expect(page.getByTestId('accounts-kpi-assets')).toContainText('$7,500');
    await expect(page.getByTestId('accounts-kpi-liabilities')).toContainText('$500');
    await expect(page.getByTestId('accounts-kpi-net-worth')).toContainText('$7,000');

    // 4. Open History & Reconcile on Savings account and post a statement adjustment
    await page
      .locator('article', { hasText: 'Emergency High-Yield Savings' })
      .getByRole('button', { name: /History & Reconcile/i })
      .click();
    await expect(page.getByTestId('account-reconciliation-panel')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('reconciliation-status-badge')).toHaveText('RECONCILED');

    await page.getByLabel('Target statement balance').fill('6250');
    await page.getByLabel('Reconciliation note').fill('Quarterly interest accrual');
    await page.getByTestId('submit-reconcile-adjustment-btn').click();
    await expect(page.getByText(/Quarterly interest accrual/i)).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('accounts-kpi-net-worth')).toContainText('$7,250');

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'accounts-reconcile-1440-dark.png'),
      fullPage: true,
    });

    // 5. Archive Euro Treasury Note -> excluded from active view & net worth until Show Archived checked
    await page
      .locator('article', { hasText: 'Euro Treasury Note' })
      .getByRole('button', { name: /Archive Euro Treasury Note/i })
      .click();
    await expect(page.getByRole('heading', { name: 'Euro Treasury Note' })).toBeHidden({
      timeout: 10000,
    });
    await expect(page.getByTestId('accounts-kpi-net-worth')).toContainText('$5,750');

    await page.getByTestId('toggle-show-archived').check();
    await expect(page.getByRole('heading', { name: 'Euro Treasury Note' })).toBeVisible();
    await expect(page.locator('article', { hasText: 'Euro Treasury Note' })).toContainText(
      'ARCHIVED'
    );

    // 6. Light mode & Mobile 390x844 overflow check
    await page.getByTestId('theme-toggle-btn').click();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'accounts-1440-light.png'),
      fullPage: false,
    });
    await page.getByTestId('theme-toggle-btn').click();
    await page.waitForTimeout(250);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth + 1);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'accounts-390-dark.png'),
      fullPage: false,
    });

    expect(pageErrors).toEqual([]);
  });
});
