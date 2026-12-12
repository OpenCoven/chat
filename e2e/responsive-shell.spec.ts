import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

async function shellMetrics(page: Page) {
  return page.evaluate(() => {
    const shell = document.querySelector('.coven-chat');
    const sidebar = document.querySelector('.fr-sidebar');
    const inspector = document.querySelector('.fr-inspector');
    const composer = document.querySelector('.fr-composer-wrap');
    const thread = document.querySelector('.fr-thread');
    const rect = (node: Element | null) => node?.getBoundingClientRect() ?? null;
    return {
      viewport: window.innerWidth,
      pageWidth: document.documentElement.scrollWidth,
      tier: shell?.getAttribute('data-tier') ?? null,
      shell: rect(shell),
      sidebar: rect(sidebar),
      inspector: rect(inspector),
      composer: rect(composer),
      thread: rect(thread),
    };
  });
}

test.describe('responsive shell', () => {
  for (const [width, tier] of [
    [390, 'compact'],
    [600, 'compact'],
    [820, 'medium'],
    [1024, 'medium'],
    [1440, 'wide'],
  ] as const) {
    test(`fits a ${width}px viewport as the ${tier} tier without horizontal overflow`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 780 });
      await page.goto('/');
      await expect(page.locator('.coven-chat')).toBeVisible();
      const metrics = await shellMetrics(page);
      expect(metrics.tier).toBe(tier);
      expect(metrics.pageWidth).toBeLessThanOrEqual(metrics.viewport);
      expect(metrics.shell?.width).toBe(width);
      // The thread owns most of the viewport whether or not rails are overlaid.
      expect(metrics.thread?.width ?? 0).toBeGreaterThanOrEqual(Math.min(width, 640) * 0.6);
      // The composer is always reachable inside the viewport.
      expect(metrics.composer).not.toBeNull();
      expect((metrics.composer?.bottom ?? Number.NaN) <= 780).toBe(true);
    });
  }

  test('compact drawers open one at a time and dismiss from the scrim', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.goto('/');
    const shell = page.locator('.coven-chat');
    await expect(shell).toHaveAttribute('data-tier', 'compact');
    const sidebar = page.locator('.fr-sidebar');
    const inspector = page.locator('.fr-inspector');
    await expect(sidebar).toBeHidden();
    await expect(inspector).toBeHidden();

    await page.getByRole('button', { name: 'Show familiars', exact: true }).click();
    await expect(sidebar).toBeVisible();
    // Wait for the slide-in to settle before measuring.
    await expect.poll(async () => (await shellMetrics(page)).sidebar?.left).toBe(0);
    expect(((await shellMetrics(page)).sidebar?.width ?? 0) < 390).toBe(true);

    // Tap the exposed strip of scrim beside the drawer, as a thumb would.
    await page
      .getByRole('button', { name: 'Close panels' })
      .click({ position: { x: 380, y: 400 } });
    await expect(sidebar).toBeHidden();

    await page.getByRole('button', { name: 'Show inspector', exact: true }).click();
    await expect(inspector).toBeVisible();
    await expect(sidebar).toBeHidden();
    await expect.poll(async () => (await shellMetrics(page)).inspector?.right).toBe(390);

    await page.keyboard.press('Escape');
    await expect(inspector).toBeHidden();
    await expect(page.getByRole('button', { name: 'Close panels' })).toHaveCount(0);
  });

  /** Tabs through every stop until focus comes back round, and names any inside the chat. */
  async function stopsInsideChat(page: Page) {
    const inside: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press('Tab');
      const stop = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        if (!active || active === document.body) return null;
        const all = [...document.querySelectorAll('*')];
        return {
          key: String(all.indexOf(active)),
          name: active.getAttribute('aria-label') ?? active.textContent ?? '',
          inChat: Boolean(active.closest('main.fr-thread')),
        };
      });
      if (!stop) continue;
      if (seen.has(stop.key)) break;
      seen.add(stop.key);
      if (stop.inChat) inside.push(stop.name);
    }
    expect(seen.size).toBeGreaterThan(0);
    return inside;
  }

  for (const [tier, size] of [
    ['compact', { width: 480, height: 520 }],
    ['medium', { width: 900, height: 700 }],
  ] as const) {
    test(`a ${tier} drawer keeps the chat behind it out of the Tab order`, async ({ page }) => {
      await page.setViewportSize(size);
      await installRuntimeFixture(page, { population: 2 });
      await page.goto('/');
      const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
      await expect(composer).toBeEnabled();
      const inspector = page.locator('.fr-inspector');
      const sidebar = page.locator('.fr-sidebar');

      const details = page.getByRole('button', { name: 'Show inspector', exact: true }).first();
      await details.focus();
      await page.keyboard.press('Enter');
      await expect(inspector).toBeVisible();
      // Focus goes with the drawer instead of staying on the covered opener.
      await expect(inspector.locator(':focus')).toHaveCount(1);
      expect(await stopsInsideChat(page)).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(inspector).toBeHidden();
      await expect(
        page.getByRole('button', { name: 'Show inspector', exact: true }).first(),
      ).toBeFocused();

      if (tier === 'compact') {
        await page.getByRole('button', { name: 'Show familiars', exact: true }).click();
        await expect(sidebar).toBeVisible();
        expect(await stopsInsideChat(page)).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(sidebar).toBeHidden();
      }

      // Find and typing to the familiar both close the drawer that covers them.
      await details.click();
      await expect(inspector).toBeVisible();
      await page.keyboard.press('ControlOrMeta+f');
      await expect(inspector).toBeHidden();
      await expect(page.getByRole('searchbox', { name: /find/i })).toBeFocused();
      await page.keyboard.press('Escape');
      await details.click();
      await expect(inspector).toBeVisible();
      await page.keyboard.type('hi there');
      await expect(inspector).toBeHidden();
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue('hi there');
    });
  }

  test('medium screens keep the avatar column in the grid and open the inspector beside it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 780 });
    await page.goto('/');
    await expect(page.locator('.coven-chat')).toHaveAttribute('data-tier', 'medium');
    await expect(page.locator('.fr-sidebar')).toBeVisible();
    await expect(page.locator('.fr-inspector')).toBeHidden();
    await page.getByRole('button', { name: 'Show inspector', exact: true }).first().click();
    await expect(page.locator('.fr-inspector')).toBeVisible();
    // The drawer opens beside the 60px avatar column, inside the frame's 8px inset.
    await expect.poll(async () => (await shellMetrics(page)).inspector?.left).toBe(68);
    const metrics = await shellMetrics(page);
    // The column stays in place beside the drawer rather than being pushed.
    expect(metrics.sidebar?.left).toBe(0);
    expect(metrics.inspector?.right ?? 0).toBeLessThanOrEqual(900 - 8);
    expect(metrics.pageWidth).toBeLessThanOrEqual(900);
  });
});
