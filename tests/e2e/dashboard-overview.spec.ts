import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-08');

test.describe('Phase 08 — Authoritative Financial Dashboard E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('renders zero-fabrication state for brand-new user, updates cleanly after creating real records, masks currency in privacy mode, handles empty periods, and recovers from failed API requests', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Register a brand-new USD user cleanly via API cookie session
    const email = `phase08_dash_${Date.now()}@cipherledger.test`;
    const regStatus = await page.evaluate(
      async ({ userEmail }) => {
        const csrfRes = await fetch('/api/auth/csrf', { credentials: 'include' });
        const { csrfToken } = await csrfRes.json();
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Auth-Mode': 'cookie',
            'X-CSRF-Token': csrfToken,
          },
          body: JSON.stringify({
            name: 'Dashboard Tester',
            email: userEmail,
            password: 'DashUser!2026',
            currency: 'USD',
          }),
        });
        // Mark onboarding completed so dashboard renders directly
        const regData = await res.json();
        await fetch('/api/profile/onboarding', {
          method: 'PATCH',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Auth-Mode': 'cookie',
            'X-CSRF-Token': regData.csrfToken || csrfToken,
          },
          body: JSON.stringify({ preferredCurrency: 'USD' }),
        });
        return res.status;
      },
      { userEmail: email }
    );
    expect(regStatus).toBe(201);

    await page.reload();
    await expect(page.getByTestId('dashboard-view')).toBeVisible({ timeout: 10000 });

    // 1. Verify brand-new empty user shows ZERO fabricated values and Fresh Ledger banner
    await expect(page.getByTestId('dashboard-new-user-banner')).toBeVisible();
    await expect(page.getByTestId('kpi-net-worth')).toContainText('$0');
    await expect(page.getByText('No budget configured')).toBeVisible();
    await expect(page.getByText('No Score Yet')).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'dashboard-empty-user-1440-dark.png'),
      fullPage: false,
    });

    // 2. Populate real multi-currency accounts, transactions, and budget via API
    await page.evaluate(async () => {
      const csrf = document.cookie
        .split(';')
        .map((c) => c.trim())
        .find((c) => c.startsWith('cl_csrf='))
        ?.split('=')[1];
      const headers = {
        'Content-Type': 'application/json',
        'X-Auth-Mode': 'cookie',
        'X-CSRF-Token': decodeURIComponent(csrf || ''),
      };
      const today = new Date().toISOString().slice(0, 10);
      const month = today.slice(0, 7);

      const accRes = await fetch('/api/accounts', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          name: 'Mercury Operating',
          institution: 'Mercury Bank',
          accountType: 'BANK',
          currency: 'USD',
          openingBalance: 4000,
        }),
      }).then((r) => r.json());

      await fetch('/api/accounts', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          name: 'Euro Travel Vault',
          institution: 'Wise Europe',
          accountType: 'BANK',
          currency: 'EUR',
          openingBalance: 850,
        }),
      });

      const accId = accRes.account.id;
      await fetch('/api/transactions', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          accountId: accId,
          description: 'Monthly Engineering Retainer',
          merchant: 'Northstar Labs',
          amount: 5200,
          type: 'INCOME',
          category: 'Salary',
          date: today,
          paymentMethod: 'Bank Transfer',
        }),
      });

      await fetch('/api/transactions', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          accountId: accId,
          description: 'Apartment Lease',
          merchant: 'Harbor Properties',
          amount: 1650,
          type: 'EXPENSE',
          category: 'Rent',
          date: today,
          paymentMethod: 'Bank Transfer',
        }),
      });

      await fetch('/api/budgets', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          month,
          totalBudget: 2500,
        }),
      });
    });

    await page.getByTestId('dashboard-refresh-btn').click();
    await expect(page.getByTestId('dashboard-new-user-banner')).toBeHidden({ timeout: 10000 });
    await expect(page.getByTestId('multi-currency-strip')).toBeVisible();
    await expect(page.getByTestId('kpi-income')).toContainText('$5,200');
    await expect(page.getByTestId('kpi-expenses')).toContainText('$1,650');
    await expect(page.getByTestId('dashboard-budget-card')).toContainText('66% used');

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'dashboard-populated-1440-dark.png'),
      fullPage: true,
    });

    // 3. Verify Privacy Mode masks monetary figures globally
    await page.getByTestId('dashboard-privacy-toggle').click();
    await expect(page.getByTestId('kpi-net-worth')).toContainText('••••••');
    await expect(page.getByTestId('kpi-income')).toContainText('••••••');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'dashboard-privacy-masked-1440-dark.png'),
      fullPage: false,
    });
    await page.getByTestId('dashboard-privacy-toggle').click();
    await expect(page.getByTestId('kpi-income')).toContainText('$5,200');

    // 4. Verify Accessible Cash Flow Table view toggle
    await page.getByTestId('cashflow-table-toggle').click();
    await expect(page.getByTestId('cashflow-accessible-table')).toBeVisible();

    // 5. Verify Custom Empty Date Period + Reset Filters
    await page.getByTestId('period-btn-CUSTOM').click();
    await page.getByLabel('Start Date').fill('2023-01-01');
    await page.getByLabel('End Date').fill('2023-01-31');
    await page.getByTestId('apply-custom-range-btn').click();
    await expect(page.getByTestId('dashboard-empty-period-banner')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('kpi-income')).toContainText('$0');
    await page.getByTestId('dashboard-reset-filters-btn').click();
    await expect(page.getByTestId('kpi-income')).toContainText('$5,200', { timeout: 10000 });

    // 6. Verify Account Filter switches cleanly to single account currency
    const accountFilter = page.getByTestId('dashboard-account-filter');
    const eurOptionValue = await accountFilter
      .locator('option', { hasText: 'Euro Travel Vault' })
      .getAttribute('value');
    expect(eurOptionValue).toBeTruthy();
    await accountFilter.selectOption(eurOptionValue!);
    await expect(page.getByTestId('dashboard-currency-badge')).toHaveText('EUR');
    await expect(page.getByTestId('kpi-net-worth')).toContainText('€850');
    await page.getByTestId('dashboard-reset-filters-btn').click();

    // 7. Verify Light Mode & Mobile 390x844 zero horizontal overflow
    await page.getByTestId('theme-toggle-btn').click();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'dashboard-populated-1440-light.png'),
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
      path: path.join(SCREENSHOT_DIR, 'dashboard-populated-390-dark.png'),
      fullPage: false,
    });

    // 8. Verify Failed API Request ErrorState & Retry Recovery
    await page.setViewportSize({ width: 1440, height: 900 });
    let failOnce = true;
    await page.route('**/api/dashboard*', async (route) => {
      if (failOnce) {
        failOnce = false;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Simulated database outage for resilience test.' }),
        });
      } else {
        await route.continue();
      }
    });

    await page.getByTestId('dashboard-refresh-btn').click();
    await expect(page.getByTestId('dashboard-error-state')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/Simulated database outage/i)).toBeVisible();
    await page.getByRole('button', { name: /Try again|Retry/i }).click();
    await expect(page.getByTestId('dashboard-view')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('kpi-income')).toContainText('$5,200');

    expect(pageErrors).toEqual([]);
  });
});
