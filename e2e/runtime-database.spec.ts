import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('About shows the database problem and retires it on a fresh check', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'About', exact: true }).click();
  await page.evaluate(() => {
    type Host = { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke;
    let checks = 0;
    host.invoke = async (command, args) => {
      if (command !== 'setup_check' || !args?.diagnosticsOnly) return invoke(command, args);
      return {
        path: '/fixture/coven',
        support: {
          state: 'qualified',
          source: 'managed',
          cli: 'coven v0.5.5',
          wardAudit: ++checks === 1 ? 'busy' : 'current',
          daemonCheck: 'clear',
          matchesLaunchPath: true,
        },
      };
    };
  });
  const check = dialog.getByRole('button', { name: 'Check Coven version' });
  await check.click();
  const advice = dialog.getByText(/WARD_BUSY/);
  await expect(advice).toBeInViewport({ ratio: 1 });
  await expect(check).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath('database-busy.png') });
  await page.setViewportSize({ width: 1080, height: 740 });
  await expect(advice).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath('database-wide.png') });
  await check.click();
  await expect(advice).toHaveCount(0);
  await expect(dialog.getByText(/Chat selected coven/)).toBeVisible();
});
