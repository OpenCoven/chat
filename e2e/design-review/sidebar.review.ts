// Rendered pass over the familiar sidebar (#1238): every way it can sit, at
// three window sizes, in both colour schemes, for rosters from none to forty
// and for every state a row can be in. Not part of the e2e suite.
//
//   OUT_DIR=.artifacts/1238/before corepack pnpm exec playwright test \
//     --config e2e/design-review/playwright.config.ts sidebar.review.ts
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import {
  installRuntimeFixture,
  type RuntimeFixtureOptions,
  restPointerClear,
} from '../fixtures/runtime';

const OUT = process.env.OUT_DIR ?? resolve('.artifacts/sidebar-review');
mkdirSync(OUT, { recursive: true });

const SIZES = [
  { name: '1680x1000', width: 1680, height: 1000 },
  { name: '960x700', width: 960, height: 700 },
  { name: '480x520', width: 480, height: 520 },
] as const;

const LONG = [
  'Archivist of the Long Winter and Keeper of Unsent Letters',
  'Donaudampfschifffahrtsgesellschaftskapitän',
  'أمينة المكتبة الكبرى',
  '夜のあいだに手紙を整理する司書',
  'Bo',
];

const ROSTERS: Record<string, RuntimeFixtureOptions> = {
  none: { population: 0 },
  one: { population: 1 },
  five: { population: 5 },
  forty: { population: 40 },
  long: { population: LONG.length, names: LONG },
  states: {
    population: 6,
    names: ['Asks', 'Failed', 'Replied', 'Drafting', 'Responding', 'Chosen'],
    approvals: [
      {
        id: 'approval-1',
        familiarId: 'fixture-familiar',
        summary: 'Run the test suite',
        requestedAt: Date.now(),
        expiresAt: Date.now() + 3_600_000,
      },
    ],
  },
};

const row = (page: Page, name: string) =>
  page.locator('button.coven-agent-row', { hasText: new RegExp(`^.?${name}`) });

/** Brings the drawer out in a compact window; elsewhere the list is in view. */
async function reach(page: Page) {
  const tab = page.getByRole('button', { name: /^Show familiars/ });
  if (await tab.isVisible()) await tab.click();
}

async function choose(page: Page, name: string) {
  await reach(page);
  await row(page, name).locator('.coven-agent-face').click();
  await expect(page.getByRole('textbox', { name: `Message ${name}` })).toBeVisible();
  await restPointerClear(page);
}

async function send(page: Page, name: string) {
  await choose(page, name);
  const field = page.getByRole('textbox', { name: `Message ${name}` });
  await field.fill('Look into this, please.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
}

const idle = (page: Page) =>
  expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);

/** One familiar in each state, reached the way a reader would reach it. */
async function everyState(page: Page) {
  await send(page, 'Failed');
  await choose(page, 'Chosen');
  await page.evaluate(() => window.__covenFixture.fail?.('The harness exited with code 1.'));
  await idle(page);
  await send(page, 'Replied');
  await choose(page, 'Chosen');
  await page.evaluate(() => window.__covenFixture.finish?.());
  await idle(page);
  await choose(page, 'Drafting');
  await page.getByRole('textbox', { name: 'Message Drafting' }).fill('Ask about the budget');
  await send(page, 'Responding');
  await choose(page, 'Chosen');
}

const settle = (page: Page) =>
  page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== 'running' ||
          animation.effect?.getTiming().iterations === Number.POSITIVE_INFINITY,
      ),
  );

for (const scheme of ['dark', 'light'] as const) {
  for (const size of SIZES) {
    for (const [roster, options] of Object.entries(ROSTERS)) {
      test(`${roster} ${scheme} ${size.name}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize(size);
        await installRuntimeFixture(page, options);
        await page.goto('/');
        const shell = page.locator('.coven-chat');
        await expect(shell).toBeVisible();
        await expect(page.locator('button.coven-agent-row')).toHaveCount(options.population ?? 1);
        await page.evaluate(() => document.fonts.ready);
        if (roster === 'states') await everyState(page);
        const shot = async (mode: string) => {
          await settle(page);
          await page.screenshot({
            path: join(OUT, `${roster}-${mode}-${size.name}-${scheme}.png`),
          });
        };
        await restPointerClear(page);
        if ((await shell.getAttribute('data-tier')) === 'compact') {
          await shot('compact-closed');
          await reach(page);
          await page.mouse.move(size.width - 6, size.height - 6);
          return shot('compact-open');
        }
        await shot('folded');
        await page.mouse.move(30, size.height - 30);
        await expect(page.locator('.fr-sidebar')).toHaveAttribute('data-peek', 'true');
        await shot('hover');
        await page.getByRole('button', { name: /^Pin familiars/ }).click();
        await restPointerClear(page);
        await shot('pinned');
      });
    }
  }
}
