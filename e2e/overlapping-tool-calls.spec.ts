import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('a later result does not retire an earlier pending tool', async ({ page }) => {
  await installRuntimeFixture(page, {
    stream: [
      { type: 'tool_start', tool: 'Read', tool_id: 'a', input: { file_path: 'first.txt' } },
      { type: 'tool_start', tool: 'Bash', tool_id: 'b', input: { command: 'pwd' } },
      { type: 'tool_end', tool_id: 'b', result: 'first\rsecond\r' },
    ],
  });
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('Check both');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Running Read…', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Reading 1 file; ran 1 command/ }).click();
  const pending = page.locator('li.coven-tool[data-running=true]');
  await expect(pending).toHaveCount(1);
  await expect(pending).toContainText('Read');
  await expect(page.getByText('2 lines', { exact: true })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(pending).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop run' })).toHaveCount(0);
});
