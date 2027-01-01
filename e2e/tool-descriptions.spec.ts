import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('distinguishes repeated tool buttons without expanding their inputs', async ({ page }) => {
  await installRuntimeFixture(page, true, 'unused', 1, [
    { type: 'tool_start', tool_name: 'Read', tool_id: 'first', input: { path: 'a.md' } },
    { type: 'tool_end', tool_id: 'first', result: 'missing', is_error: true },
    { type: 'tool_start', tool_name: 'Read', tool_id: 'second', input: { path: 'b.md' } },
  ]);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('Inspect');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.locator('.coven-tool-group-disclosure > button').click();
  const calls = page.getByRole('button', { name: 'Read tool arguments: Read', expanded: false });
  await expect(calls).toHaveCount(2);
  await expect(calls.first()).toHaveAccessibleDescription(/a\.md failed\s*1 line/);
  await expect(calls.last()).toHaveAccessibleDescription('b.md running');
  await page.evaluate(() => window.__covenFixture.finish?.());
});
