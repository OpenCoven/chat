import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('offers a quote for table cells but never for the notice above them', async ({ page }) => {
  await installRuntimeFixture(page, true, '> | Name |\n> | --- |\n> | Cedar |');
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Show the table');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const cell = page.getByRole('cell', { name: 'Cedar' });
  await expect(cell).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(page.getByRole('button', { name: 'Stop run' })).toHaveCount(0);
  const action = page.getByRole('button', { name: 'Quote selection' });
  const select = (node: Element) => window.getSelection()?.selectAllChildren(node);
  await cell.evaluate(select);
  await expect(action).toBeVisible();
  await page.locator('.coven-table-note').evaluate(select);
  await expect(action).toHaveCount(0);
  await cell.evaluate(select);
  await action.click();
  await expect(composer).toHaveValue('> Cedar\n\n');
});
