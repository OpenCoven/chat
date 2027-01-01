import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('a stale window can change text size without replacing saved run settings', async ({
  page,
  context,
}) => {
  const reader = await context.newPage();
  await reader.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(reader);
  await reader.goto('/');
  const open = reader.getByRole('button', { name: 'Open settings', exact: true });
  await open.click();
  const larger = reader.getByRole('radio', { name: 'Larger', exact: true });
  await expect(larger).not.toBeChecked();

  await installRuntimeFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  await page.getByRole('button', { name: 'Model', exact: true }).click();
  const rounds = page.getByRole('textbox', { name: 'Model rounds' });
  await rounds.fill('37');
  await page.getByRole('checkbox', { name: 'Think longer' }).check();
  await rounds.fill('0');
  await expect(rounds).toHaveAttribute('aria-invalid', 'true');

  await larger.check();
  const model = reader.getByRole('button', { name: 'Model', exact: true });
  await model.click();
  const savedRounds = reader.getByRole('textbox', { name: 'Model rounds' });
  await expect(savedRounds).toHaveValue('50');
  await reader.reload();
  await open.click();
  await expect(larger).toBeChecked();
  await model.click();
  await expect(savedRounds).toHaveValue('37');
  await expect(reader.getByRole('checkbox', { name: 'Think longer' })).toBeChecked();
  await expect(rounds).toHaveValue('0');

  await rounds.fill('38');
  await reader.reload();
  await open.click();
  await expect(larger).toBeChecked();
  await model.click();
  await expect(savedRounds).toHaveValue('38');
});
