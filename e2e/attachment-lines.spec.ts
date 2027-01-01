import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('jump to a line in both the draft and the saved attachment', async ({ page, browserName }) => {
  const source = Array.from({ length: 12008 }, (_, i) => (i === 12003 ? 'Here' : 'x')).join('\r\n');
  await page.setViewportSize({ width: 300, height: 260 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('What happened at line 12004?');
  await page.getByLabel('Select text attachments').setInputFiles({
    name: 'trace.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(source),
  });
  const card = page.getByRole('button', { name: 'Preview trace.txt' });
  await card.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'trace.txt' });
  const field = dialog.getByRole('textbox', { name: 'Go to line' });
  await field.fill('12009');
  await field.press('Enter');
  await expect(field).toBeFocused();
  await expect(dialog.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await field.fill('12004');
  await field.press('Enter');
  const line = dialog.locator('li[aria-current="location"]');
  await expect(line).toBeFocused();
  await expect(line).toHaveText('Here');
  await expect(line).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 480, height: 520 });
  await dialog.getByRole('button', { name: 'Previous' }).click();
  await expect(dialog.getByRole('region', { name: 'File contents' })).toBeFocused();
  await expect(line).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(card).toBeFocused();
  await expect(composer).toHaveValue('What happened at line 12004?');
  expect(await page.evaluate(() => window.__covenFixture.calls)).not.toContain(
    'coven_runtime_send',
  );
  await composer.press('Enter');
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page
    .getByRole('list', { name: 'Message attachments' })
    .getByRole('button', { name: 'Preview trace.txt' })
    .click();
  await field.fill('8777');
  await dialog.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(line).toBeFocused();
  await expect(line).toHaveAccessibleDescription('Line 8777 of 12008');
  await expect(line).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.__covenFixture.calls)).toContain(
    'coven_runtime_read_attachment',
  );
  if (browserName === 'chromium') {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await dialog.getByRole('button', { name: 'Copy trace.txt' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(source);
  }
});
