import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('oversized model rounds cannot turn into a smaller accepted limit', async ({ page }) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'Model', exact: true }).click();
  const field = dialog.getByRole('textbox', { name: 'Model rounds' });
  await field.fill('');
  await field.pressSequentially('10000000000');
  await expect(field).toHaveValue('10000000000');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription(/too large/);
  await field.fill('4294967295');
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');
  await dialog.getByRole('button', { name: 'Access', exact: true }).click();
  await dialog.getByRole('button', { name: 'Model', exact: true }).click();
  await expect(field).toHaveValue('4294967295');
});
