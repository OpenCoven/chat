import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('retry sends the restored message after another familiar’s draft changes', async ({
  page,
}) => {
  await installRuntimeFixture(page, true, undefined, 2);
  await page.goto('/');
  const first = page.getByRole('textbox', { name: 'Message Local familiar' });
  await first.fill('Review the first draft');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const stop = page.getByRole('button', { name: 'Stop run', exact: true });
  await stop.click();
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  await expect(retry).toBeEnabled();
  await page
    .getByRole('button', { name: 'Familiar 1', exact: true })
    .locator('.coven-agent-face')
    .click();
  const second = page.getByRole('textbox', { name: 'Message Familiar 1' });
  await second.fill('Different work');
  await expect(retry).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Local familiar (unsent draft)' })
    .locator('.coven-agent-face')
    .click();
  await expect(first).toHaveValue('Review the first draft');
  await retry.click();
  await expect(stop).toBeVisible();
  const inputs = await page.evaluate(() => window.__covenFixture.inputs);
  expect(inputs).toHaveLength(2);
  expect(inputs?.[1]).toMatchObject({
    familiarId: (inputs?.[0] as { familiarId: string }).familiarId,
    prompt: 'Review the first draft',
  });
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(stop).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Familiar 1 (unsent draft)' })
    .locator('.coven-agent-face')
    .click();
  await expect(second).toHaveValue('Different work');
});
