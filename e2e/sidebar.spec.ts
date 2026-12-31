import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

/**
 * The familiar sidebar (#1238), where only a real engine can answer: what the
 * folded column shows of a long list, and which side everything is on when the
 * window reads right to left. The folding itself is in layered-rail.spec.ts.
 */

async function open(page: Page, { width = 1440, height = 900, familiars = 5 } = {}) {
  await page.setViewportSize({ width, height });
  await installRuntimeFixture(page, { population: familiars });
  await page.goto('/');
  await expect(page.locator('button.coven-agent-row')).toHaveCount(familiars);
  await page.evaluate(() => document.fonts.ready);
}

const scroller = (page: Page) => page.locator('.fr-conv-scroll');

test.describe('a list longer than the window', () => {
  test('fades at each end that has more to scroll to, folded or not', async ({ page }) => {
    await open(page, { familiars: 40 });
    const list = scroller(page);
    await expect(list).toHaveAttribute('data-more', 'below');
    await expect(list).not.toHaveCSS('mask-image', 'none');
    await list.evaluate((node) => node.scrollTo(0, 300));
    await expect(list).toHaveAttribute('data-more', 'both');
    await list.evaluate((node) => node.scrollTo(0, node.scrollHeight));
    await expect(list).toHaveAttribute('data-more', 'above');
    // A window tall enough for everyone has nothing to hint at.
    await page.setViewportSize({ width: 1440, height: 2600 });
    await expect(list).not.toHaveAttribute('data-more');
    await expect(list).toHaveCSS('mask-image', 'none');
  });

  test('says nothing when everyone fits, and keeps up with a search', async ({ page }) => {
    await open(page, { familiars: 40 });
    const list = scroller(page);
    await page.getByRole('searchbox').fill('Familiar 12');
    await expect(page.locator('button.coven-agent-row')).toHaveCount(1);
    await expect(list).not.toHaveAttribute('data-more');
    await page.getByRole('searchbox').fill('');
    await expect(list).toHaveAttribute('data-more', 'below');
  });
});
