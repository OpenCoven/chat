import { expect, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

test('unknown dates sort last and stay absent from the thread header', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.addInitScript(() => {
    const heads = Object.fromEntries(
      ['2026-04-31T12:15:00Z', '2026-04-30T12:15:00Z'].map((updatedAt, index) => {
        const familiarId = index ? 'fixture-familiar-1' : 'fixture-familiar';
        const session = {
          id: `head-${familiarId}`,
          familiarId,
          title: 'Example',
          harness: 'coven-code',
          status: 'completed',
          updatedAt,
          projectRoot: '/fixture/workspace',
        };
        return [familiarId, { session, events: [] }];
      }),
    );
    localStorage.setItem('coven-browser-fixture', JSON.stringify({ heads, calls: [], inputs: [] }));
  });
  await installRuntimeFixture(page, { population: 2 });
  await page.goto('/');
  const rows = page.locator('.coven-agent-row');
  await expect(rows).toHaveCount(2);
  await page
    .getByRole('button', { name: 'Pin familiars', exact: true })
    .locator('.coven-rail-pin-icon')
    .click();
  await expect(rows.first()).toContainText('Familiar 1');
  await expect(rows.last().locator('time')).toHaveCount(0);
  const updated = page.locator('.coven-thread-updated');
  await rows.first().click();
  await expect(updated).toHaveAttribute('datetime', '2026-04-30T12:15:00Z');
  await rows.last().click();
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeVisible();
  await expect(updated).toHaveCount(0);
});
