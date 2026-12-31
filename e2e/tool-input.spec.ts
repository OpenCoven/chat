import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('keeps the same readable tool preview when a live call becomes history', async ({ page }) => {
  const command = '🐈'.repeat(80);
  const input = { command: `\r\n${command}\r\nsecond`, description: '界'.repeat(6000) };
  await installRuntimeFixture(page, true, 'unused', 1, [
    {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'cmd', name: 'Bash', input }] },
    },
    { type: 'tool_result', tool_use_id: 'cmd', content: [{ type: 'text', text: 'done' }] },
  ]);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('Inspect');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  const row = page.locator('.coven-tool');
  const details = row.getByLabel('Bash raw arguments', { exact: true }).locator('code');
  const preview = async () => {
    await expect(row.locator('.fr-disclosure-summary')).toHaveText(command);
    if (!(await details.isVisible())) await row.locator('.fr-disclosure-trigger').click();
    await expect(details).toContainText('input truncated at 16 KiB');
    return details.innerText();
  };
  const live = await preview();
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
  const prefix = live.split('\n… input truncated')[0] ?? '';
  expect(prefix).toContain('second');
  expect(JSON.stringify(input, null, 2).startsWith(prefix)).toBe(true);
  expect(new TextEncoder().encode(prefix).length).toBeLessThanOrEqual(16384);

  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
  expect(await preview()).toBe(live);
});
