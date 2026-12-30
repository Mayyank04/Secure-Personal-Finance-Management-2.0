import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-07');

test.describe('Phase 07 — Landing, Authentication, Verification & Onboarding Flows', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('renders premium landing page with interactive preview, feature tabs, FAQ accordion, and zero overflow across desktop & mobile', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    await expect(page.getByText('Understand your money. Verify every record.')).toBeVisible();
    await expect(page.getByText('Illustrative Preview')).toBeVisible();

    // Interactive preview currency switch + privacy mask
    const balanceEl = page.getByTestId('landing-preview-balance');
    await expect(balanceEl).toContainText('₹');
    await page.getByRole('button', { name: 'USD', exact: true }).click();
    await expect(balanceEl).toContainText('$');
    await page.getByRole('button', { name: 'Mask sample amounts' }).click();
    await expect(balanceEl).toHaveText('••••••');
    await page.getByRole('button', { name: 'Reveal sample amounts' }).click();
    await expect(balanceEl).toContainText('$');

    // Interactive capability tabs
    await page.getByRole('tab', { name: /Explainable AI/i }).click();
    await expect(
      page.getByText(/Statistical anomaly detection and PII-redacted assistant/i)
    ).toBeVisible();

    await page.getByRole('tab', { name: /SHA-256 Merkle Audit Trail/i }).click();
    await expect(
      page.getByText(/Local cryptographic ledger \(not a public blockchain\)/i)
    ).toBeVisible();

    // Accessible FAQ accordion
    const bankFaq = page.getByRole('button', {
      name: /Does CipherLedger connect directly to my live bank account/i,
    });
    await expect(bankFaq).toHaveAttribute('aria-expanded', 'false');
    await bankFaq.click();
    await expect(bankFaq).toHaveAttribute('aria-expanded', 'true');
    await expect(
      page.getByText(/CipherLedger does not claim live bank aggregation/i)
    ).toBeVisible();

    // Capture full desktop dark & light landing screenshots
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'landing-1440-dark.png'),
      fullPage: true,
    });

    await page.getByTestId('landing-theme-toggle').click();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'landing-1440-light.png'),
      fullPage: false,
    });
    await page.getByTestId('landing-theme-toggle').click();
    await page.waitForTimeout(250);

    // Check responsive zero horizontal overflow across 6 viewports
    for (const vp of [
      { width: 360, height: 800 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1024, height: 768 },
      { width: 1440, height: 900 },
      { width: 1920, height: 1080 },
    ]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(
        overflow.scrollWidth,
        `Landing horizontal overflow at ${vp.width}x${vp.height}`
      ).toBeLessThanOrEqual(overflow.innerWidth + 1);
    }

    // Mobile landing screenshot
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'landing-390-dark.png'),
      fullPage: false,
    });

    expect(pageErrors).toEqual([]);
  });

  test('launches isolated demo mode clearly labeled and separate from personal accounts', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    await page.getByTestId('landing-demo-btn').click();
    await expect(page.getByText(/Isolated Demo/i).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('onboarding-modal')).toBeHidden();

    expect(pageErrors).toEqual([]);
  });

  test('completes desktop registration with interrupted-signup recovery, password visibility toggle, refresh-resumable 4-step onboarding, and real account persistence', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const uniqueEmail = `phase07_desktop_${Date.now()}@cipherledger.test`;
    const strongPassword = 'Phase07!SecureVault26';

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Open signup & test interrupted signup draft persistence (never stores password!)
    await page.getByTestId('landing-create-account-btn').click();
    await page.getByLabel('Full Name').fill('Elena Vance');
    await page.getByLabel('Email Address').fill(uniqueEmail);
    await page.getByLabel('Vault Password').fill('weak');

    // Verify password visibility toggle works
    const pwdInput = page.getByLabel('Vault Password');
    await expect(pwdInput).toHaveAttribute('type', 'password');
    await page.getByTestId('toggle-password-visibility').click();
    await expect(pwdInput).toHaveAttribute('type', 'text');
    await page.getByTestId('toggle-password-visibility').click();
    await expect(pwdInput).toHaveAttribute('type', 'password');

    // Weak password rejected client-side before submission
    await page.getByTestId('auth-submit-btn').click();
    await expect(page.getByTestId('auth-error-alert')).toContainText(/five security requirements/i);

    // Screenshot signup modal with strength checklist
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'auth-signup-1440-dark.png'),
      fullPage: false,
    });

    // Simulate interrupted signup (page refresh) -> non-secret draft recovers, password is NOT persisted
    const storedDraft = await page.evaluate(() => window.sessionStorage.getItem('cl_signup_draft'));
    expect(storedDraft).toContain(uniqueEmail);
    expect(storedDraft).not.toContain('weak');

    await page.reload();
    await page.getByTestId('landing-create-account-btn').click();
    await expect(page.getByLabel('Full Name')).toHaveValue('Elena Vance');
    await expect(page.getByLabel('Email Address')).toHaveValue(uniqueEmail);
    await expect(page.getByLabel('Vault Password')).toHaveValue('');

    // Complete signup cleanly
    await page.getByLabel('Vault Password').fill(strongPassword);
    await page.getByTestId('auth-submit-btn').click();

    // Onboarding wizard opens on Step 1
    const onboarding = page.getByTestId('onboarding-modal');
    await expect(onboarding).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('onboarding-step-indicator')).toContainText('Step 1 of 4');

    // Choose USD and advance to Step 2
    await page.getByTestId('onboarding-currency-USD').click();
    await page.getByTestId('onboarding-continue-btn').click();
    await expect(page.getByTestId('onboarding-step-indicator')).toContainText('Step 2 of 4');

    // Reload mid-onboarding -> verify wizard automatically reopens at Step 2!
    await page.reload();
    await expect(onboarding).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('onboarding-step-indicator')).toContainText('Step 2 of 4');

    // Advance to Step 3 and create a real financial account
    await page.getByTestId('onboarding-continue-btn').click();
    await expect(page.getByTestId('onboarding-step-indicator')).toContainText('Step 3 of 4');
    await page.getByLabel('Account Name').fill('Primary Checking');
    await page.getByLabel('Bank or Institution').fill('First Republic Demo');
    await page.getByLabel(/Opening Balance/i).fill('2500');

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'onboarding-step3-1440-dark.png'),
      fullPage: false,
    });

    await page.getByTestId('onboarding-continue-btn').click();
    await expect(page.getByTestId('onboarding-step-indicator')).toContainText('Step 4 of 4');

    // Enable optional first monthly budget & finish
    await page.getByLabel('Set budget now').check();
    await page.getByLabel(/Monthly Spending Limit/i).fill('3000');
    await page.getByTestId('onboarding-finish-btn').click();

    await expect(onboarding).toBeHidden({ timeout: 10000 });

    // Verify account & budget actually persisted via API
    const persistedCheck = await page.evaluate(async () => {
      const [accRes, bgtRes] = await Promise.all([
        fetch('/api/accounts', { credentials: 'include' }).then((r) => r.json()),
        fetch('/api/budgets', { credentials: 'include' }).then((r) => r.json()),
      ]);
      return { accounts: accRes.accounts || [], budgets: bgtRes.budgets || [] };
    });
    expect(
      persistedCheck.accounts.some(
        (a: { name: string; currentBalance: number }) =>
          a.name === 'Primary Checking' && Number(a.currentBalance) === 2500
      )
    ).toBe(true);
    expect(
      persistedCheck.budgets.some((b: { totalBudget: number }) => Number(b.totalBudget) === 3000)
    ).toBe(true);

    // Email verification reminder banner visible for unverified new account
    await expect(page.getByTestId('email-verification-banner')).toBeVisible();

    // Test expired verification link while authenticated -> strips URL param + offers Resend Verification
    await page.goto('/?verifyEmailToken=expired_invalid_token_phase07');
    await expect(page.getByTestId('verify-email-expired-alert')).toBeVisible({ timeout: 10000 });
    expect(page.url()).not.toContain('verifyEmailToken');

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'auth-expired-verify-1440-dark.png'),
      fullPage: false,
    });

    await page.getByTestId('resend-verification-btn').click();
    await expect(page.getByText(/Verification/i).first()).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test('handles expired password reset link cleanly and completes mobile 390x844 registration & onboarding without overflow', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 390, height: 844 });

    // 1. Test expired password reset deep-link
    await page.goto('/?resetPasswordToken=expired_reset_token_phase07');
    expect(page.url()).not.toContain('resetPasswordToken');
    await expect(page.getByLabel('Single-Use Reset Token')).toHaveValue(
      'expired_reset_token_phase07'
    );
    await page.getByLabel('New Vault Password', { exact: true }).fill('FreshVault!2026');
    await page.getByLabel('Confirm New Password', { exact: true }).fill('FreshVault!2026');
    await page.getByTestId('auth-submit-btn').click();
    await expect(page.getByTestId('auth-error-alert')).toContainText(/invalid, expired/i);
    await expect(page.getByRole('button', { name: /Request a New Reset Link/i })).toBeVisible();

    // Switch to signup on mobile 390x844
    await page.getByRole('button', { name: /Back to Sign In/i }).click();
    await page.getByRole('button', { name: /Create a free account/i }).click();

    const mobileEmail = `phase07_mobile_${Date.now()}@cipherledger.test`;
    await page.getByLabel('Full Name').fill('Mobile Tester');
    await page.getByLabel('Email Address').fill(mobileEmail);
    await page.getByLabel('Vault Password').fill('MobileVault!2026');
    await page.getByTestId('auth-submit-btn').click();

    const onboarding = page.getByTestId('onboarding-modal');
    await expect(onboarding).toBeVisible({ timeout: 10000 });

    // Check zero overflow on mobile onboarding
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth + 1);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'onboarding-step1-390-dark.png'),
      fullPage: false,
    });

    // Advance through all 4 steps skipping optional account & budget
    await page.getByTestId('onboarding-continue-btn').click();
    await page.getByTestId('onboarding-continue-btn').click();
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await page.getByTestId('onboarding-continue-btn').click();
    await page.getByTestId('onboarding-finish-btn').click();

    await expect(onboarding).toBeHidden({ timeout: 10000 });
    expect(pageErrors).toEqual([]);
  });
});
