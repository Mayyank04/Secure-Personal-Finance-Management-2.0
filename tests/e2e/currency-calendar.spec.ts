import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-16');

test.describe('Phase 16 — Currency Converter & Financial Calendar E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('verifies authoritative financial calendar, timezone switching, week/timeline views, ICS export, currency converter stale/error handling, themes, and mobile layout', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const now = new Date();
    const yyyy = now.getUTCFullYear();
    const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
    const daysInCurrMonth = new Date(Date.UTC(yyyy, now.getUTCMonth() + 1, 0)).getUTCDate();
    const todayDay = now.getUTCDate();
    const dueSoonDay = String(Math.min(todayDay + 1, daysInCurrMonth)).padStart(2, '0');
    const upcomingDay = String(Math.min(todayDay, daysInCurrMonth)).padStart(2, '0');
    const billDate = `${yyyy}-${mm}-${dueSoonDay}`;
    const subDate = `${yyyy}-${mm}-${upcomingDay}`;
    const incomeDate = `${yyyy}-${mm}-01`;

    const email = `phase16_cal_fx_${Date.now()}@cipherledger.test`;
    const seeded = await page.evaluate(
      async ({ userEmail, bDate, sDate, iDate }) => {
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
            name: 'Calendar FX User',
            email: userEmail,
            password: 'CalendarFxE2E!2026',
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
            name: 'Operating Checking',
            institution: 'Meridian Bank',
            accountType: 'BANK',
            currency: 'USD',
            openingBalance: 6500,
          }),
        });
        const acc = await accRes.json();
        const accountId = acc.account.id;

        await fetch('/api/bills', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            name: 'Apartment Rent',
            merchant: 'Harbor Lofts',
            amount: 1850,
            category: 'Rent',
            dueDate: bDate,
            frequency: 'MONTHLY',
            reminderDaysBefore: 5,
            accountId,
          }),
        });

        await fetch('/api/subscriptions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            name: 'Cloud Backup Pro',
            merchant: 'Backblaze',
            amount: 18,
            frequency: 'MONTHLY',
            nextBillingDate: sDate,
            reminderDaysBefore: 3,
            accountId,
          }),
        });

        await fetch('/api/loans', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            loanName: 'EV Auto Loan',
            lender: 'Pacific Credit Union',
            loanType: 'VEHICLE_LOAN',
            rateType: 'FIXED',
            principal: 24000,
            outstandingBalance: 19500,
            interestRate: 5.2,
            tenureMonths: 48,
            dueDate: sDate,
            startDate: '2025-06-01',
          }),
        });

        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            description: 'Monthly Payroll Deposit',
            amount: 5400,
            type: 'INCOME',
            category: 'Salary',
            paymentMethod: 'Bank Transfer',
            merchant: 'Meridian Tech Inc',
            accountId,
            date: iDate,
          }),
        });

        return { regStatus: regRes.status };
      },
      { userEmail: email, bDate: billDate, sDate: subDate, iDate: incomeDate }
    );
    expect(seeded.regStatus).toBe(201);

    await page.reload();

    // 1. Navigate to Financial Calendar
    await expect(page.getByRole('button', { name: /Calendar/i }).first()).toBeVisible({
      timeout: 15000,
    });
    await page
      .getByRole('button', { name: /Calendar/i })
      .first()
      .click();
    await expect(page.getByTestId('calendar-view')).toBeVisible();
    await expect(page.getByTestId('calendar-month-grid')).toBeVisible();

    // Authoritative recorded inflows should show $5,400 (NOT hardcoded ₹95,000!)
    await expect(page.getByTestId('calendar-metric-inflows')).toContainText('$5,400');
    await expect(page.getByTestId('calendar-reminders-panel')).toBeVisible();
    await expect(page.getByTestId('calendar-reminders-panel')).toContainText('Apartment Rent');

    // Screenshot 1: Calendar Desktop Dark (1440x900)
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '01-calendar-desktop-dark.png'),
      fullPage: true,
    });

    // Click a day with events -> Day Detail card opens
    await page.getByTestId(`calendar-day-${billDate}`).click();
    await expect(page.getByTestId('calendar-day-detail')).toBeVisible();
    await expect(page.getByTestId('calendar-day-detail')).toContainText('Apartment Rent');

    // Switch timezone -> reloads cleanly
    await page.getByTestId('calendar-timezone-select').selectOption('America/New_York');
    await expect(page.getByTestId('calendar-month-grid')).toContainText('America/New_York');

    // Switch to Week View and Timeline View
    await page.getByTestId('calendar-tab-week').click();
    await expect(page.getByTestId('calendar-week-view')).toBeVisible();
    await page.getByTestId('calendar-tab-timeline').click();
    await expect(page.getByTestId('calendar-timeline-view')).toBeVisible();
    await expect(page.getByTestId('calendar-timeline-view')).toContainText('EV Auto Loan');

    // Test RFC 5545 .ics export
    const [icsResponse] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/calendar/export-ics')),
      page.getByTestId('calendar-export-ics-btn').click(),
    ]);
    expect(icsResponse.status()).toBe(200);
    const icsBody = await icsResponse.text();
    expect(icsBody).toContain('BEGIN:VCALENDAR');
    expect(icsBody).toContain('DTEND;VALUE=DATE:');
    expect(icsBody).toContain('BEGIN:VALARM');
    expect(icsBody).toContain('Apartment Rent');
    expect(icsBody).toContain('EV Auto Loan');
    await expect(page.getByTestId('calendar-feedback-banner')).toBeVisible();

    // 2. Open Currency Converter Modal via Quick Actions & verify deterministic stale-rate indicator + JPY rounding
    await page.route('**/api/exchange-rates*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          base: 'USD',
          rates: {
            USD: 1,
            INR: 85.4,
            EUR: 0.915,
            GBP: 0.785,
            JPY: 151.8,
            CAD: 1.37,
            AUD: 1.53,
            SGD: 1.34,
            AED: 3.6725,
            CHF: 0.88,
            CNY: 7.21,
          },
          timestamp: '2026-08-20T09:00:00.000Z',
          fetchedAt: '2026-08-20T09:00:00.000Z',
          expiresAt: '2026-08-20T10:00:00.000Z',
          source: 'STALE_CACHE',
          isStale: true,
          staleAgeSeconds: 1800,
          staleWarning:
            'Live exchange-rate providers are temporarily unreachable. Showing last verified cached rates.',
          provider: 'ExchangeRate-API Open Access',
          providerUrl: 'https://open.er-api.com/v6/latest/USD',
          attribution: 'Rates by ExchangeRate-API (Open Access)',
        }),
      });
    });

    await page.getByRole('button', { name: /Open quick actions/i }).click();
    await page.getByRole('menuitem', { name: /Currency Converter/i }).click();
    await expect(page.getByTestId('currency-converter-modal')).toBeVisible();
    await expect(page.getByTestId('fx-stale-banner')).toBeVisible();
    await expect(page.getByTestId('fx-source-badge')).toContainText('STALE CACHE');

    // Convert 100 USD -> JPY (0 decimals -> ¥15,180 JPY)
    await page.getByTestId('fx-amount-input').fill('100');
    await page.getByTestId('fx-to-currency').selectOption('JPY');
    await expect(page.getByTestId('fx-conversion-result')).toContainText('15,180');
    await expect(page.getByTestId('fx-conversion-result')).toContainText('JPY');
    await page.waitForTimeout(250);

    // Screenshot 2: Currency Converter Modal Dark (1440x900)
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '02-currency-converter-dark.png'),
      fullPage: false,
    });

    // Close modal
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('currency-converter-modal')).not.toBeVisible();

    // 3. Switch back to Month view + Light Theme screenshot
    await page.getByTestId('calendar-tab-month').click();
    await page.getByTestId('theme-toggle-btn').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.waitForTimeout(350);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '03-calendar-desktop-light.png'),
      fullPage: true,
    });

    // 4. Switch back to dark & Mobile 390x844 layout verification
    await page.getByTestId('theme-toggle-btn').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2
    );
    expect(hasHorizontalOverflow).toBe(false);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '04-calendar-mobile-390.png'),
      fullPage: true,
    });

    expect(pageErrors).toEqual([]);
  });
});
