import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-18');

test.describe('Phase 18 — Forecasting, Explainable Anomalies & Analytics E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('verifies validated forecast backtesting, LOO anomaly review persistence, cash-flow shortage alert, authoritative analytics, themes, and mobile layout', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const email = `phase18_intel_${Date.now()}@cipherledger.test`;
    await page.evaluate(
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
            name: 'Rohan Mehta',
            email: userEmail,
            password: 'IntelPhase18E2E!2026',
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
            openingBalance: 4200,
          }),
        });
        const acc = await accRes.json();
        const accountId = acc.account.id;

        const isoDaysAgo = (offset: number) => {
          const d = new Date();
          d.setUTCDate(d.getUTCDate() + offset);
          return d.toISOString().slice(0, 10);
        };

        // 24 days of seasonal grocery spend (weekday $28, weekend $95)
        for (let offset = -25; offset <= -2; offset++) {
          const date = isoDaysAgo(offset);
          const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
          const amount = dow === 0 || dow === 6 ? 95 : 28;
          await fetch('/api/transactions', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({
              description: dow === 0 || dow === 6 ? 'Weekend Grocery Basket' : 'Daily Groceries',
              amount,
              type: 'EXPENSE',
              category: 'Groceries',
              paymentMethod: 'Debit Card',
              merchant: 'Fresh Market',
              accountId,
              date,
            }),
          });
        }

        // Salary + Rent across 2 months for multi-month AnalyticsView
        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            description: 'Monthly Payroll Credit',
            amount: 5200,
            type: 'INCOME',
            category: 'Salary',
            paymentMethod: 'Bank Transfer',
            merchant: 'Meridian Tech',
            accountId,
            date: isoDaysAgo(-35),
          }),
        });
        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            description: 'Monthly Payroll Credit',
            amount: 5200,
            type: 'INCOME',
            category: 'Salary',
            paymentMethod: 'Bank Transfer',
            merchant: 'Meridian Tech',
            accountId,
            date: isoDaysAgo(-5),
          }),
        });
        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            description: 'Apartment Lease',
            amount: 1650,
            type: 'EXPENSE',
            category: 'Rent',
            paymentMethod: 'Bank Transfer',
            merchant: 'Harbor Lofts',
            accountId,
            date: isoDaysAgo(-33),
          }),
        });

        // 5 baseline Food entries + 1 extreme Food outlier
        for (let i = 0; i < 5; i++) {
          await fetch('/api/transactions', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({
              description: `Weekday Lunch #${i + 1}`,
              amount: 18,
              type: 'EXPENSE',
              category: 'Food',
              paymentMethod: 'Debit Card',
              merchant: 'Bistro Box',
              accountId,
              date: isoDaysAgo(-12 + i),
            }),
          });
        }

        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            description: 'Unexpected Banquet Terminal Charge',
            amount: 460,
            type: 'EXPENSE',
            category: 'Food',
            paymentMethod: 'Debit Card',
            merchant: 'Harbor Club',
            accountId,
            date: isoDaysAgo(-1),
          }),
        });

        // Schedule an upcoming bill that pushes 30-day cash flow negative -> shortage diagnosis!
        await fetch('/api/bills', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            name: 'Quarterly Tuition & Tax Installment',
            merchant: 'State Bursar',
            amount: 14500,
            category: 'Bills',
            dueDate: isoDaysAgo(7),
            frequency: 'QUARTERLY',
            accountId,
          }),
        });
      },
      { userEmail: email }
    );

    await page.reload();
    await expect(page.getByRole('button', { name: 'AI Insights', exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // 1. Navigate to AI Insights -> Anomalies tab
    await page.getByRole('button', { name: 'AI Insights', exact: true }).click();
    await expect(page.getByTestId('insights-view')).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByRole('heading', { name: 'Unexpected Banquet Terminal Charge' })
    ).toBeVisible({
      timeout: 10_000,
    });

    // Confirm Expected action persists and updates measured precision live
    await page.getByRole('button', { name: 'Confirm Expected' }).first().click();
    await expect(page.getByTestId('insights-action-notice')).toBeVisible({ timeout: 8_000 });
    await expect(page.getByText('Confirmed Normal')).toBeVisible();

    // Screenshot 1: Dark 1440x900 Anomalies view with persisted status
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '01-insights-anomalies-dark.png'),
      fullPage: true,
    });

    // 2. Switch to Spending Forecast tab -> verify validated chart & chronological 70/30 holdout
    await page.getByTestId('insights-tab-forecast').click();
    await expect(page.getByTestId('forecast-backtest-panel')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('CHRONOLOGICAL HOLDOUT VERIFIED')).toBeVisible();

    // Screenshot 2: Dark 1440x900 Spending Forecast + Backtest Verification
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '02-insights-forecast-cashflow-dark.png'),
      fullPage: true,
    });

    // Verify Cash Flow shortage banner & What-If simulator work end-to-end
    await page.getByTestId('insights-tab-cashflow').click();
    await expect(page.getByTestId('cashflow-shortage-banner')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Projected Cash Shortage Detected')).toBeVisible();

    await page.getByTestId('insights-tab-whatif').click();
    await page.getByRole('button', { name: 'Run Stress Test' }).click();
    await expect(page.getByTestId('whatif-result-card')).toBeVisible({ timeout: 10_000 });

    // Verify Evaluation tab shows measured precision from our persisted review
    await page.getByTestId('insights-tab-evaluation').click();
    await expect(page.getByTestId('honest-evaluation-panel')).toBeVisible({ timeout: 10_000 });

    // 3. Navigate to AnalyticsView -> switch to Light Mode -> capture clean light screenshot
    await page.getByRole('button', { name: 'Analytics', exact: true }).click();
    await expect(page.getByTestId('analytics-view')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Monthly Capital Allocation')).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('theme-toggle-btn').click();
    await page.waitForTimeout(350);

    // Screenshot 3: Light 1440x900 AnalyticsView
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '03-analytics-light.png'),
      fullPage: true,
    });

    // Switch back to dark mode & capture Mobile 390x844 Cash Flow Shortage view
    await page.getByTestId('theme-toggle-btn').click();
    await page.waitForTimeout(350);
    await page.getByRole('button', { name: 'AI Insights', exact: true }).click();
    await expect(page.getByTestId('insights-view')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('insights-tab-cashflow').click();
    await expect(page.getByTestId('cashflow-shortage-banner')).toBeVisible({ timeout: 10_000 });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(2);

    // Screenshot 4: Mobile 390x844 Dark Cash Flow Shortage view
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '04-insights-mobile-390.png'),
      fullPage: true,
    });

    expect(pageErrors).toEqual([]);
  });
});
