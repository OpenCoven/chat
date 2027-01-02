import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('delayed version checks keep a keyboard retry and reveal blocked daemon guidance', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const about = dialog.getByRole('button', { name: 'About', exact: true });
  await about.click();
  await page.evaluate(() => {
    type Host = { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke;
    host.invoke = async (command, args) => {
      if (command !== 'setup_check' || !args?.diagnosticsOnly) return invoke(command, args);
      window.__covenFixture.calls.push('delayed-version');
      return new Promise((resolve, reject) => {
        window.addEventListener(
          'finish-version',
          (event) => {
            const status = (event as CustomEvent).detail;
            if (status === 'failed') {
              reject(new Error('Temporary failure'));
              return;
            }
            resolve({
              path: '/fixture/bin/coven',
              support: {
                state: 'qualified',
                source: 'external',
                cli: 'coven v0.5.5',
                daemonCheck: status,
                wardAudit: 'current',
              },
            });
          },
          { once: true },
        );
      });
    };
  });
  const finish = (status: 'failed' | 'blocked' | 'clear') =>
    page.evaluate(
      (detail) => window.dispatchEvent(new CustomEvent('finish-version', { detail })),
      status,
    );
  const check = dialog.getByRole('button', { name: 'Check Coven version' });
  const pending = dialog.getByRole('button', { name: 'Checking Coven…' });
  const warning = dialog.getByText(/running Coven daemon/);
  await check.press('Enter');
  await expect(pending).toBeFocused();
  await page.keyboard.press('Enter');
  await finish('failed');
  await expect(dialog.getByText(/could not check Coven/)).toBeVisible();
  await expect(check).toBeFocused();
  expect(
    await page.evaluate(() =>
      window.__covenFixture.calls.filter((call) => call === 'delayed-version'),
    ),
  ).toHaveLength(1);

  await page.keyboard.press('Enter');
  await expect(pending).toBeFocused();
  await finish('blocked');
  await expect(warning).toBeInViewport({ ratio: 1 });
  await expect(check).toBeFocused();
  await expect(check).toBeInViewport({ ratio: 1 });

  await check.press('Enter');
  await expect(pending).toBeFocused();
  await about.focus();
  const scroll = dialog.getByRole('region', { name: 'Settings content' });
  await scroll.evaluate((node) => node.scrollTo(0, 0));
  await finish('blocked');
  await expect(warning).toBeVisible();
  await expect(about).toBeFocused();
  expect(await scroll.evaluate((node) => node.scrollTop)).toBe(0);

  await page.setViewportSize({ width: 1080, height: 740 });
  await check.press('Enter');
  await expect(pending).toBeFocused();
  await finish('clear');
  await expect(check).toBeFocused();
  await expect(dialog.getByText(/Chat selected coven/)).toBeVisible();
  await expect(warning).toHaveCount(0);
});
