import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from '../fixtures/runtime';
import { endJourney, sends, watchConsole } from './journey';

async function fitsWidth(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'the page scrolls sideways',
  ).toBe(true);
}

// Journey 10: the several-familiars and steering journeys again, in a small
// window, where rails become drawers. README: "The window" (480×520 minimum;
// at 760px or less both rails are drawers that open one at a time; below
// 1100px the inspector is a drawer), "Drafts", "While a run is going".
for (const { tier, width, height } of [
  { tier: 'compact', width: 480, height: 520 },
  { tier: 'medium', width: 900, height: 700 },
] as const) {
  test(`small window (${tier}, ${width}×${height}): switch familiars, keep drafts, stop a run`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const problems = watchConsole(page);
    await installRuntimeFixture(page, { population: 2 });
    const shell = page.locator('.coven-chat');
    const local = page.locator('.coven-agent-row', { hasText: 'Local familiar' });
    const other = page.locator('.coven-agent-row', { hasText: 'Familiar 1' });
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    const otherComposer = page.getByRole('textbox', { name: 'Message Familiar 1' });
    const send = page.getByRole('button', { name: 'Send', exact: true });
    const stop = page.getByRole('button', { name: 'Stop run', exact: true });

    /** Opens the familiar list if it's a closed drawer, then picks a familiar. */
    async function choose(row: typeof local) {
      if (tier === 'compact') {
        await page.getByRole('button', { name: 'Show familiars', exact: true }).click();
        await expect(page.locator('.fr-sidebar')).toBeVisible();
      }
      await row.locator('.coven-agent-face').click();
      if (tier === 'compact') await expect(page.locator('.fr-sidebar')).toBeHidden();
    }

    await test.step('The window opens at this tier with the composer in view', async () => {
      await page.goto('/');
      await expect(shell).toHaveAttribute('data-tier', tier);
      await expect(composer).toBeEnabled();
      await expect(composer).toBeInViewport({ ratio: 1 });
      await expect(send).toBeInViewport({ ratio: 1 });
      await fitsWidth(page);
    });

    await test.step('Drawers open one at a time', async () => {
      if (tier === 'compact') {
        await page.getByRole('button', { name: 'Show familiars', exact: true }).click();
        await expect(page.locator('.fr-sidebar')).toBeVisible();
        await page.keyboard.press('ControlOrMeta+Shift+Backslash');
        await expect(page.locator('.fr-inspector')).toBeVisible();
        await expect(page.locator('.fr-sidebar')).toBeHidden();
      } else {
        // Medium keeps the familiar list in the grid; only the inspector overlays.
        await expect(page.locator('.fr-sidebar')).toBeVisible();
        await page.getByRole('button', { name: 'Show inspector', exact: true }).first().click();
        await expect(page.locator('.fr-inspector')).toBeVisible();
        await expect(page.locator('.fr-sidebar')).toBeVisible();
      }
      await page.keyboard.press('Escape');
      await expect(page.locator('.fr-inspector')).toBeHidden();
      await fitsWidth(page);
    });

    await test.step('A draft for one familiar, a run for the other', async () => {
      await composer.fill('Draft for the first familiar');
      await choose(other);
      await expect(otherComposer).toHaveValue('');
      await otherComposer.fill('Run for the second familiar');
      await send.click();
      await expect(stop).toBeInViewport({ ratio: 1 });
      await fitsWidth(page);
    });

    await test.step('Away and back mid-run, the draft waits and Stop still works', async () => {
      await choose(local);
      await expect(composer).toHaveValue('Draft for the first familiar');
      if (tier === 'compact') {
        await page.getByRole('button', { name: 'Show familiars', exact: true }).click();
      }
      await expect(other).toContainText('Responding…');
      await other.locator('.coven-agent-face').click();
      await expect(stop).toBeInViewport({ ratio: 1 });
      await stop.click();
      await expect(stop).toHaveCount(0);
      await expect(otherComposer).toHaveValue('Run for the second familiar');
      await expect(page.getByRole('alert')).toContainText('You stopped this run.');
      await fitsWidth(page);
    });

    await test.step('The stopped message sends again and finishes', async () => {
      await send.click();
      await page.evaluate(() => window.__covenFixture.finish?.());
      await expect(stop).toHaveCount(0);
      await expect(otherComposer).toHaveValue('');
      await expect(otherComposer).toBeInViewport({ ratio: 1 });
      await choose(local);
      await expect(composer).toHaveValue('Draft for the first familiar');
      const inputs = await sends(page);
      expect(inputs.map((input) => input.familiarId)).toEqual([
        'fixture-familiar-1',
        'fixture-familiar-1',
      ]);
      await fitsWidth(page);
      expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
    });

    await endJourney(page, problems, [
      'Draft for the first familiar',
      'Run for the second familiar',
    ]);
  });
}
