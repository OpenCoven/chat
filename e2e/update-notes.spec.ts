import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';
import { tab } from './journeys/journey';

test('long update notes can be read and closed with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page);
  await page.goto('/');
  await page.evaluate(() => {
    type Host = { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke;
    host.invoke = async (command, args) => {
      if (command !== 'updater_check') return invoke(command, args);
      return {
        available: true,
        currentVersion: '0.0.5',
        version: '0.0.6',
        notes: `Build ${'a'.repeat(160)}\n${'An update note.\n'.repeat(40)}Last line.`,
      };
    };
  });
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'About', exact: true }).click();
  const check = dialog.getByRole('button', { name: 'Check for updates' });
  if (await check.isVisible()) await check.click();
  const trigger = dialog.getByRole('button', { name: "What's new" });
  await trigger.press('Enter');
  await tab(page);
  const notes = dialog.getByRole('region', { name: 'Release notes' });
  await expect(notes).toBeFocused();
  expect(await notes.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.keyboard.press('End');
  await expect
    .poll(() => notes.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop))
    .toBeLessThan(2);
  await tab(page, true);
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Space');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
});
