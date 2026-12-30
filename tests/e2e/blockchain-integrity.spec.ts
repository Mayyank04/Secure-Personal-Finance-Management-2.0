import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-19');

test.describe('Phase 19 — Cryptographic Audit Integrity & Isolated Tamper Sandbox E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('verifies full chain audit, append-only correction lineage, individual transaction proof, isolated tamper sandbox, signed checkpoints, themes, and mobile layout', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const email = `phase19_ledger_${Date.now()}@cipherledger.test`;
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
            name: 'Ananya Verma',
            email: userEmail,
            password: 'LedgerAuditE2E!2026',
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
            name: 'Audit Checking',
            institution: 'Meridian Bank',
            accountType: 'BANK',
            currency: 'USD',
            openingBalance: 6500,
          }),
        });
        const acc = await accRes.json();
        const accountId = acc.account.id;

        const tx1Res = await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            description: 'Cloud Infrastructure Invoice',
            amount: 245.75,
            type: 'EXPENSE',
            category: 'Other',
            paymentMethod: 'Debit Card',
            merchant: 'Meridian Cloud',
            accountId,
            date: new Date().toISOString().slice(0, 10),
          }),
        });
        const tx1 = await tx1Res.json();

        // Update category to trigger an append-only Rev #2 correction record!
        await fetch(`/api/transactions/${tx1.transaction.id}`, {
          method: 'PATCH',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            category: 'Utilities',
            description: 'Cloud Infrastructure Invoice (Verified Utilities)',
          }),
        });

        await fetch('/api/transactions', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            description: 'Whole Foods Groceries',
            amount: 118.4,
            type: 'EXPENSE',
            category: 'Groceries',
            paymentMethod: 'Debit Card',
            merchant: 'Whole Foods',
            accountId,
            date: new Date().toISOString().slice(0, 10),
          }),
        });
      },
      { userEmail: email }
    );

    await page.reload();
    await expect(page.getByRole('button', { name: 'Audit Chain', exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // 1. Navigate to Audit Chain & verify full database chain + single block
    await page.getByRole('button', { name: 'Audit Chain', exact: true }).click();
    await expect(page.getByTestId('blockchain-audit-view')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('verify-full-chain-btn').click();
    await expect(page.getByTestId('full-chain-audit-result')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/Full Database Audit Passed/i)).toBeVisible();

    await page.getByTestId('verify-single-block-btn').click();
    await expect(page.getByTestId('single-block-verification-result')).toBeVisible({
      timeout: 8_000,
    });

    // Screenshot 1: Dark 1440x900 Block Explorer + Full Chain Audit Passed
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '01-audit-explorer-dark.png'),
      fullPage: true,
    });

    // 2. Verify Individual Transaction with 2-revision append-only lineage
    await page.getByTestId('audit-tab-verify-record').click();
    await expect(page.getByTestId('tx-verification-result')).toBeVisible({ timeout: 10_000 });
    const updatedOption = await page.locator('#verify-tx-select option').evaluateAll((opts) => {
      const match = opts.find((o) => o.textContent?.includes('Cloud Infrastructure Invoice'));
      return match ? (match as HTMLOptionElement).value : '';
    });
    if (updatedOption) {
      await page.locator('#verify-tx-select').selectOption(updatedOption);
      await page.getByTestId('verify-transaction-btn').click();
      await expect(page.getByText('Append-Only Revision History (2 anchors)')).toBeVisible({
        timeout: 8_000,
      });
    }
    await expect(page.getByText('Cryptographic Proof Verified')).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));

    // Screenshot 2: Dark 1440x900 Individual Transaction Verification + Append-Only 2-Revision History
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '02-audit-verify-tx-dark.png'),
      fullPage: true,
    });

    // 3. Isolated Tamper Lab -> run Reordered Records scenario -> Light Mode screenshot
    await page.getByTestId('audit-tab-sandbox').click();
    await expect(page.getByTestId('tamper-sandbox-result')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('sandbox-scenario-REORDERED_RECORDS').click();
    await expect(page.getByText('Intra-Block Record Reordering Detection')).toBeVisible({
      timeout: 8_000,
    });

    await page.getByTestId('theme-toggle-btn').click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(350);

    // Screenshot 3: Light 1440x900 Isolated Tamper Sandbox
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '03-audit-sandbox-trust-light.png'),
      fullPage: true,
    });

    // 4. Switch back to dark mode -> Trust Model & Signed Checkpoints -> Mobile 390x844
    await page.getByTestId('theme-toggle-btn').click();
    await page.waitForTimeout(350);

    await page.getByTestId('audit-tab-trust').click();
    await expect(page.getByTestId('checkpoints-panel')).toBeVisible({ timeout: 8_000 });
    await page.getByTestId('create-checkpoint-btn').click();
    await expect(page.getByText('HMAC VALID').first()).toBeVisible({ timeout: 8_000 });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(2);

    // Screenshot 4: Mobile 390x844 Dark Trust Model & Signed Checkpoints
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '04-audit-mobile-390.png'),
      fullPage: true,
    });

    expect(pageErrors).toEqual([]);
  });
});
