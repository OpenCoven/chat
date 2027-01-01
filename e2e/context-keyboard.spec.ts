import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';
import { tab } from './journeys/journey';

test('Tab leaves a long context list without focusing a different choice or inserting it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page, { population: 18 });
  await page.goto('/');
  const draft = page.getByRole('textbox', { name: 'Message Local familiar' });
  await draft.fill('Keep this draft');
  await page.getByRole('button', { name: 'Add context', exact: true }).click();
  const search = page.getByRole('combobox', { name: 'Search familiars and workspaces' });
  await search.press('ArrowDown');
  await expect(page.getByRole('option', { selected: true })).toHaveAccessibleName(
    'Familiar 1 fixture-familiar-1',
  );
  await expect(search).toBeFocused();
  await tab(page);
  await expect(page.getByRole('button', { name: /Hand off/ })).toBeFocused();
  await expect(search).toBeHidden();
  const trigger = page.getByRole('button', { name: 'Add context', exact: true });
  await trigger.click();
  await expect(search).toBeFocused();
  await tab(page, true);
  await expect(page.getByRole('button', { name: 'Close context picker' })).toBeFocused();
  await tab(page, true);
  await expect(trigger).toBeFocused();
  await expect(search).toBeHidden();
  await expect(draft).toHaveValue('Keep this draft');
});
