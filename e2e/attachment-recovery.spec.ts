import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('a replacement draft keeps file confirmation and the composer visible', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page);
  await page.goto('/');
  const field = page.getByRole('textbox', { name: 'Message Local familiar' });
  await field.fill('Review this route.');
  await page.getByLabel('Select text attachments').setInputFiles({
    name: 'route.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('Take the alternate path.'),
  });
  await expect(page.getByRole('button', { name: 'Remove route.md' })).toBeVisible();
  await field.press('Enter');
  const stop = page.getByRole('button', { name: 'Stop run' });
  await expect(stop).toBeVisible();
  await field.fill('Check the packing list instead.');
  await stop.click();
  const use = page.getByRole('button', { name: 'Use files' });
  await expect(use).toBeInViewport({ ratio: 1 });
  const wrap = page.locator('.fr-composer-wrap');
  await expect.poll(() => wrap.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThan(2);
  await field.press('Enter');
  expect(await page.evaluate(() => window.__covenFixture.inputs?.length)).toBe(1);
  await use.focus();
  await page.keyboard.press('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Check the packing list instead.');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
});
