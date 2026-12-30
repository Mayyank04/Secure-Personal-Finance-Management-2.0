import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-20');

test.describe('Phase 20 — Financial Reports, Secure Exports & Durable Notifications E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('renders reconciled monthly, annual, spending, net-worth, and budget reports, exports CSV & PDF, manages durable notifications & preferences, and verifies themes + mobile layout', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const email = `phase20_reports_${Date.now()}@cipherledger.test`;
    const today = new Date().toISOString().slice(0, 10);
    const currentMonth = today.slice(0, 7);

    await page.evaluate(
      async ({ userEmail, currMonth, todayDate }) => {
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
            name: 'Priya Nair',
            email: userEmail,
            password: 'ReportsE2E!2026',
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

        // Multi-currency accounts (USD Checking + EUR Travel Savings)
        const usdAcc = await fetch('/api/accounts', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            name: 'Meridian Operating Checking',
            institution: 'Meridian Bank',
            accountType: 'BANK',
            currency: 'USD',
            openingBalance: 14500,
          }),
        }).then((r) => r.json());

        const eurAcc = await fetch('/api/accounts', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            name: 'Euro Reserve Savings',
            institution: 'Nordic Vault',
            accountType: 'SAVINGS',
            currency: 'EUR',
            openingBalance: 2800,
          }),
        }).then((r) => r.json());

        // Active loan for Net Worth reconciliation
        await fetch('/api/loans', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            loanName: 'Vehicle Financing',
            lender: 'Horizon Credit',
            loanType: 'VEHICLE_LOAN',
            principal: 6000,
            outstandingBalance: 4200,
            interestRate: 5.9,
            tenureMonths: 36,
            startDate: '2025-06-01',
            dueDate: todayDate,
            maturityDate: '2028-06-01',
          }),
        });

        // Monthly Budget (configured lower than spend so alert sync creates BUDGET_EXCEEDED)
        await fetch('/api/budgets', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            month: currMonth,
            totalBudget: 1800,
            categoryBudgets: [
              { category: 'Rent', allocatedAmount: 1200 },
              { category: 'Groceries', allocatedAmount: 400 },
              { category: 'Food', allocatedAmount: 200 },
            ],
          }),
        });

        // Overdue bill for BILL_REMINDER alert sync
        await fetch('/api/bills', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            name: 'Cloud Backup Hosting',
            amount: 45,
            category: 'Utilities',
            dueDate: '2025-12-01',
            frequency: 'MONTHLY',
            accountId: usdAcc.account.id,
          }),
        });

        // Seed realistic monthly transactions across USD + EUR
        const seedTxs = [
          {
            description: 'Senior Engineering Payroll',
            amount: 6400,
            type: 'INCOME',
            category: 'Salary',
            merchant: 'Meridian Corp',
            paymentMethod: 'Bank Transfer',
            accountId: usdAcc.account.id,
            date: `${currMonth}-01`,
          },
          {
            description: 'Apartment Monthly Lease',
            amount: 1350,
            type: 'EXPENSE',
            category: 'Rent',
            merchant: 'Harbor Properties',
            paymentMethod: 'Bank Transfer',
            accountId: usdAcc.account.id,
            date: `${currMonth}-02`,
          },
          {
            description: 'Organic Market Groceries',
            amount: 342.5,
            type: 'EXPENSE',
            category: 'Groceries',
            merchant: 'Whole Foods',
            paymentMethod: 'Debit Card',
            accountId: usdAcc.account.id,
            date: `${currMonth}-05`,
          },
          {
            description: 'Neighborhood Bistro Dinner',
            amount: 186.4,
            type: 'EXPENSE',
            category: 'Food',
            merchant: 'Cedar Bistro',
            paymentMethod: 'Credit Card',
            accountId: usdAcc.account.id,
            date: `${currMonth}-08`,
          },
          {
            description: 'Fiber & Electric Utilities',
            amount: 164.0,
            type: 'EXPENSE',
            category: 'Utilities',
            merchant: 'City Grid Utility',
            paymentMethod: 'Debit Card',
            accountId: usdAcc.account.id,
            date: `${currMonth}-10`,
          },
          {
            description: 'Zurich Conference Rail Pass',
            amount: 215.0,
            type: 'EXPENSE',
            category: 'Travel',
            merchant: 'SBB CFF FFS',
            paymentMethod: 'Debit Card',
            accountId: eurAcc.account.id,
            date: `${currMonth}-11`,
          },
        ];

        for (const tx of seedTxs) {
          await fetch('/api/transactions', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify(tx),
          });
        }
      },
      { userEmail: email, currMonth: currentMonth, todayDate: today }
    );

    await page.reload();
    await expect(page.getByRole('button', { name: 'Reports', exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // 1. Open Reports -> Monthly view with Multi-Currency Disclosure & Chart
    await page.getByRole('button', { name: 'Reports', exact: true }).click();
    await expect(page.getByTestId('reports-view')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Multi-Currency Period Disclosure')).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText('Local Statement Attestation (SHA-256)')).toBeVisible();

    // Test CSV Export via signed ticket
    const csvDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('export-csv-btn').click();
    const csvDownload = await csvDownloadPromise;
    expect(csvDownload.suggestedFilename()).toContain('cipherledger-monthly-report-');
    await expect(page.getByTestId('reports-action-notice')).toContainText('signed download ticket');

    // Test PDF Export with vector charts & page numbering
    const pdfDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('export-pdf-btn').click();
    const pdfDownload = await pdfDownloadPromise;
    expect(pdfDownload.suggestedFilename()).toContain('cipherledger-monthly-');

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);

    // Screenshot 1: Dark 1440x900 Monthly Report + Multi-Currency Disclosure + Bar Chart
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '01-reports-monthly-dark.png'),
      fullPage: true,
    });

    // 2. Check Annual, Spending, Budget, and Net Worth tabs
    await page.getByTestId('reports-tab-annual').click();
    await expect(page.getByText(/Monthly Income vs\. Expenses/i)).toBeVisible({ timeout: 8_000 });

    await page.getByTestId('reports-tab-spending').click();
    await expect(page.getByText('Top Merchants')).toBeVisible({ timeout: 8_000 });

    await page.getByTestId('reports-tab-budget').click();
    await expect(page.getByText('Category Variance Ledger')).toBeVisible({ timeout: 8_000 });

    await page.getByTestId('reports-tab-net-worth').click();
    await expect(page.getByText('Per-Currency Balance Sheet Partition')).toBeVisible({
      timeout: 8_000,
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);

    // Screenshot 2: Dark 1440x900 Net Worth Balance Sheet
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '02-reports-networth-dark.png'),
      fullPage: true,
    });

    // 3. Notifications & Preferences tab -> Sync Alerts, toggle Read/Unread, save Preference -> Light Mode screenshot
    await page.getByTestId('reports-tab-notifications').click();
    await expect(page.getByTestId('notifications-center')).toBeVisible({ timeout: 8_000 });

    await page.getByTestId('sync-alerts-btn').click();
    await expect(page.getByTestId('reports-action-notice')).toContainText('Alert sync complete:', {
      timeout: 8_000,
    });

    // Verify honest unconfigured external channel badges
    await expect(page.getByTestId('delivery-capabilities-card')).toContainText('NOT CONFIGURED');

    // Toggle first notification read/unread
    const markReadBtn = page.getByRole('button', { name: 'Mark Read' }).first();
    await expect(markReadBtn).toBeVisible({ timeout: 8_000 });
    await markReadBtn.click();
    await expect(page.getByRole('button', { name: 'Mark Unread' }).first()).toBeVisible({
      timeout: 8_000,
    });

    // Toggle Light Theme
    await page.getByTestId('theme-toggle-btn').click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(350);

    // Screenshot 3: Light 1440x900 Notifications Inbox + Saved Preferences + Honest Channel Capabilities
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '03-notifications-prefs-light.png'),
      fullPage: true,
    });

    // 4. Switch back to Dark Mode -> Monthly Tab -> Mobile 390x844 layout check
    await page.getByTestId('theme-toggle-btn').click();
    await page.waitForTimeout(350);
    await page.getByTestId('reports-tab-monthly').click();
    await expect(page.getByText('Category Outflow Breakdown')).toBeVisible({ timeout: 8_000 });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(2);

    // Screenshot 4: Mobile 390x844 Dark Monthly Report
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '04-reports-mobile-390.png'),
      fullPage: true,
    });

    expect(pageErrors).toEqual([]);
  });
});
