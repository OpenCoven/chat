import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('keeps keyboard focus on the inspected tool when a reply groups and folds calls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 520, height: 720 });
  await installRuntimeFixture(page, true, 'unused', 1, [
    { type: 'text_delta', text: '⚒ Read(first.txt)' },
  ]);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('Inspect');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const first = page.getByRole('button', { name: 'Read tool arguments: Read' }).first();
  await first.press('Enter');
  await page.evaluate(() => window.__covenFixture.appendDelta?.('⚒ Read(second.txt)'));
  await expect(page.locator('.coven-tool-group')).toBeVisible();
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  const copy = page.getByRole('button', { name: 'Copy Read input' });
  await copy.focus();
  await page.evaluate(() => window.__covenFixture.appendDelta?.('⚒ Read(next.txt)'.repeat(9)));
  await expect(page.getByRole('button', { name: 'Show 5 earlier tool calls' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(copy).toBeFocused();
  await page.evaluate(() => window.__covenFixture.finish?.());
});

test('keeps a focused closed call folded and moves focus to the new summary', async ({ page }) => {
  await installRuntimeFixture(page, true, 'unused', 1, [
    { type: 'text_delta', text: '⚒ Read(first.txt)' },
  ]);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('Inspect');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Read tool arguments: Read' }).focus();
  await page.evaluate(() => window.__covenFixture.appendDelta?.('⚒ Read(second.txt)'));
  const summary = page.getByRole('button', { name: /Read 2 files/i });
  await expect(summary).toBeFocused();
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await page.evaluate(() => window.__covenFixture.finish?.());
});
