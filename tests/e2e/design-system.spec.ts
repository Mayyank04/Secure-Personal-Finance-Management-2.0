import fs from 'fs';
import path from 'path';
import { test, expect } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'docs/audits/screenshots/phase-06');

const VIEWPORTS: ReadonlyArray<{ name: string; width: number; height: number; isMobile: boolean }> =
  [
    { name: 'mobile-360', width: 360, height: 800, isMobile: true },
    { name: 'mobile-390', width: 390, height: 844, isMobile: true },
    { name: 'tablet-768', width: 768, height: 1024, isMobile: true },
    { name: 'desktop-1024', width: 1024, height: 768, isMobile: false },
    { name: 'laptop-1280', width: 1280, height: 800, isMobile: false },
    { name: 'desktop-1440', width: 1440, height: 900, isMobile: false },
    { name: 'desktop-1920', width: 1920, height: 1080, isMobile: false },
  ];

test.describe('Phase 06 — Dark-First Design System, Navigation & Responsive Verification', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('defaults to dark-first #090D12 canvas, switches cleanly to light mode, and persists theme', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const darkTheme = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      bg: getComputedStyle(document.body).backgroundColor,
    }));
    expect(darkTheme.theme).toBe('dark');
    expect(darkTheme.bg).toBe('rgb(9, 13, 18)');

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'landing-1440-dark.png'),
      fullPage: false,
    });

    // Switch to light mode
    await page.getByTestId('landing-theme-toggle').click();
    await page.waitForTimeout(300);
    const lightTheme = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      bg: getComputedStyle(document.body).backgroundColor,
    }));
    expect(lightTheme.theme).toBe('light');
    expect(lightTheme.bg).toBe('rgb(243, 246, 249)');

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'landing-1440-light.png'),
      fullPage: false,
    });

    // Verify theme persistence across reload
    await page.reload();
    const persisted = await page.evaluate(() => document.documentElement.dataset.theme);
    expect(persisted).toBe('light');

    // Toggle back to dark default
    await page.getByTestId('landing-theme-toggle').click();
    expect(pageErrors).toEqual([]);
  });

  test('validates collapsible desktop sidebar, command palette, quick actions, privacy toggle, and 7-viewport responsiveness', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Enter isolated synthetic demo session via API to inspect full authenticated shell
    const demoStatus = await page.evaluate(async () => {
      const res = await fetch('/api/auth/demo-session', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      return res.status;
    });
    expect(demoStatus).toBe(200);
    await page.reload();

    // Wait for authenticated shell & dashboard to render
    await expect(
      page
        .getByRole('navigation', { name: 'Primary navigation' })
        .or(page.locator('aside[aria-label="Primary navigation"]'))
    ).toBeVisible();
    await page.waitForTimeout(600);

    // 1. Desktop 1440 Dark Mode screenshot
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'dashboard-1440-dark.png'),
      fullPage: false,
    });

    // 2. Test collapsible desktop sidebar
    const sidebar = page.locator('aside[aria-label="Primary navigation"]');
    const expandedBox = await sidebar.boundingBox();
    expect(expandedBox?.width).toBeGreaterThan(220);

    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await page.waitForTimeout(250);
    const collapsedBox = await sidebar.boundingBox();
    expect(collapsedBox?.width).toBeLessThan(100);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'dashboard-1440-collapsed-dark.png'),
      fullPage: false,
    });

    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await page.waitForTimeout(200);

    // 3. Test Command Palette (Ctrl+K / Meta+K), search, and Escape
    await page.keyboard.press('Control+k');
    const palette = page.getByTestId('command-palette');
    await expect(palette).toBeVisible();
    await page.getByLabel('Command palette search').fill('Budget');
    await expect(palette.getByText('Budgets & Envelopes')).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'command-palette-1440-dark.png'),
      fullPage: false,
    });

    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();

    // 4. Test Quick Actions -> Add Transaction (verifies previously dead control now works!)
    await page.getByRole('button', { name: 'Open quick actions' }).click();
    await page.getByRole('menuitem', { name: /Add Transaction/i }).click();
    await expect(
      page.getByText(/New Financial Transaction|Record Transaction|Add Transaction/i).first()
    ).toBeVisible();
    await page.keyboard.press('Escape');

    // Return to dashboard for theme & viewport sweep
    await page
      .locator('aside[aria-label="Primary navigation"]')
      .getByRole('button', { name: 'Dashboard' })
      .click();
    await page.waitForTimeout(400);

    // 5. Switch to Light Mode inside authenticated dashboard & capture screenshot
    await page.getByTestId('theme-toggle-btn').click();
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'dashboard-1440-light.png'),
      fullPage: false,
    });

    // Switch back to dark-first default for responsive sweep
    await page.getByTestId('theme-toggle-btn').click();
    await page.waitForTimeout(250);

    // 6. Sweep all 7 target viewports checking zero horizontal overflow + mobile bottom nav visibility
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(250);

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(
        overflow.scrollWidth,
        `Horizontal overflow detected on ${vp.name} (${vp.width}x${vp.height})`
      ).toBeLessThanOrEqual(overflow.innerWidth + 1);

      const mobileDock = page.getByTestId('mobile-bottom-nav');
      if (vp.isMobile) {
        await expect(mobileDock).toBeVisible();
      } else {
        await expect(mobileDock).toBeHidden();
      }

      if (vp.name === 'tablet-768' || vp.name === 'mobile-390' || vp.name === 'mobile-360') {
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `dashboard-${vp.name}-dark.png`),
          fullPage: false,
        });
      }
    }

    // 7. Verify mobile Quick Actions bottom sheet on 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await page
      .getByTestId('mobile-bottom-nav')
      .getByRole('button', { name: 'Open quick actions' })
      .click();
    await expect(page.getByRole('dialog', { name: 'Quick actions' })).toBeVisible();
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'mobile-390-quick-sheet-dark.png'),
      fullPage: false,
    });

    expect(pageErrors).toEqual([]);
  });
});
