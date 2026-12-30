import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-11');

test.describe('Phase 11 — Budgets, Rollover, Savings Goals & Withdrawals E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('validates transaction-derived budgets with rollover/alerts/FX disclosure and goal contributions/withdrawals/history across themes & mobile', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Register fresh USD user and seed accounts + October/November transactions + October budget
    const email = `phase11_plan_${Date.now()}@cipherledger.test`;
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
            name: 'Planning Analyst',
            email: userEmail,
            password: 'PlanningE2E!2026',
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

        const usdAcc = await fetch('/api/accounts', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            name: 'Operating Checking',
            institution: 'Mercury Bank',
            accountType: 'BANK',
            currency: 'USD',
            openingBalance: 6000,
          }),
        }).then((r) => r.json());

        const eurAcc = await fetch('/api/accounts', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            name: 'Euro Travel Card',
            institution: 'Wise Europe',
            accountType: 'BANK',
            currency: 'EUR',
            openingBalance: 500,
          }),
        }).then((r) => r.json());

        // Previous month budget (2026-11) with $1000 cap & $650 spent -> $350 rollover into 2026-12!
        await fetch('/api/budgets', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            month: '2026-11',
            totalBudget: 1000,
            rolloverEnabled: false,
            categoryBudgets: [{ category: 'Groceries', allocatedAmount: 500 }],
          }),
        });
        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            accountId: usdAcc.account.id,
            description: 'November Groceries',
            amount: 650,
            type: 'EXPENSE',
            category: 'Groceries',
            date: '2026-11-12',
          }),
        });

        // Current month (2026-12): $1,250 Groceries expense - $50 refund = $1,200 net + €75 FX expense
        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            accountId: usdAcc.account.id,
            description: 'December Groceries Bulk',
            amount: 1250,
            type: 'EXPENSE',
            category: 'Groceries',
            date: '2026-12-08',
          }),
        });
        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            accountId: usdAcc.account.id,
            description: 'December Groceries Refund',
            amount: 50,
            type: 'REFUND',
            category: 'Groceries',
            date: '2026-12-10',
          }),
        });
        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            accountId: eurAcc.account.id,
            description: 'Paris Rail Pass',
            amount: 75,
            type: 'EXPENSE',
            category: 'Travel',
            date: '2026-12-11',
          }),
        });

        return { regStatus: regRes.status, usdAccId: usdAcc.account.id };
      },
      { userEmail: email }
    );

    expect(seeded.regStatus).toBe(201);

    await page.reload();

    // 1. Navigate to Budgets and create 2026-12 budget ($1,000 base + $350 rollover = $1,350 cap, Groceries $900 -> EXCEEDED alert!)
    await page
      .locator('aside[aria-label="Primary navigation"]')
      .getByRole('button', { name: 'Budgets' })
      .click();
    await expect(page.getByTestId('budgets-view')).toBeVisible({ timeout: 10000 });

    await page.getByTestId('create-budget-btn').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Budget Month (YYYY-MM)').fill('2026-12');
    await dialog.getByLabel(/Total Monthly Cap/).fill('1000');
    await dialog.getByLabel('Groceries allocation').fill('900');
    await dialog.getByLabel('Food allocation').fill('250');
    await dialog.getByTestId('submit-budget-btn').click();

    await expect(page.getByTestId('budget-kpi-spent')).toContainText('$1,200', { timeout: 10000 });
    await expect(page.getByTestId('budget-kpi-effective')).toContainText('$1,350');
    await expect(page.getByTestId('budget-alerts-banner')).toBeVisible();
    await expect(page.getByTestId('budget-fx-disclosure')).toContainText('EUR');

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'budgets-dark-1440.png'),
      fullPage: true,
    });

    // Verify Light Theme on Budgets
    await page.getByRole('button', { name: /switch to light theme/i }).click();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'budgets-light-1440.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: /switch to dark theme/i }).click();
    await page.waitForTimeout(300);

    // 2. Navigate to Savings Goals
    await page
      .locator('aside[aria-label="Primary navigation"]')
      .getByRole('button', { name: 'Savings Goals' })
      .click();
    await expect(page.getByTestId('goals-view')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('goals-accounting-notice')).toContainText(/never double-counts/i);

    // Create a Goal ($1,000 target, $200 starting, linked to Operating Checking)
    await page.getByTestId('create-goal-btn').click();
    await dialog.getByLabel('Goal Title').fill('6-Month Emergency Reserve');
    await dialog.getByLabel(/Target Amount/).fill('1000');
    await dialog.getByLabel(/Starting Saved Amount/).fill('200');
    await dialog.getByLabel('Monthly Contribution Plan').fill('400');
    await dialog.getByLabel('Earmarked Account (Optional)').selectOption(seeded.usdAccId);
    await dialog.getByTestId('submit-goal-btn').click();

    await expect(page.getByRole('heading', { name: '6-Month Emergency Reserve' })).toBeVisible({
      timeout: 10000,
    });

    // Contribute $900 -> crosses $1,000 target (Completed!)
    await page.getByRole('button', { name: 'Contribute', exact: true }).click();
    await dialog.getByLabel(/Amount \(USD\)/).fill('900');
    await dialog.getByLabel('Notes (Optional)').fill('Year-end bonus allocation');
    await dialog.getByTestId('submit-goal-transfer-btn').click();
    await expect(page.getByTestId('goals-kpi-saved')).toContainText('$1,100', { timeout: 10000 });
    await expect(page.getByTestId('goals-kpi-completed')).toContainText('1 / 1');

    // Withdraw $100 -> back to $1,000 (still Completed)
    await page.getByRole('button', { name: 'Withdraw', exact: true }).click();
    await dialog.getByLabel(/Amount \(USD\)/).fill('100');
    await dialog.getByLabel('Notes (Optional)').fill('Minor rebalance');
    await dialog.getByTestId('submit-goal-transfer-btn').click();
    await expect(page.getByTestId('goals-kpi-saved')).toContainText('$1,000', { timeout: 10000 });

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'goals-dark-1440.png'),
      fullPage: true,
    });

    // Inspect Goal Activity Ledger modal
    await page.getByRole('button', { name: 'History for 6-Month Emergency Reserve' }).click();
    await expect(page.getByRole('heading', { name: 'Goal Activity Ledger' })).toBeVisible();
    await expect(page.getByText('Year-end bonus allocation')).toBeVisible();
    await expect(page.getByText('Minor rebalance')).toBeVisible();
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    // Mobile 390x844 overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(hasOverflow).toBe(false);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'goals-mobile-390.png'),
      fullPage: true,
    });

    expect(pageErrors).toEqual([]);
  });
});
