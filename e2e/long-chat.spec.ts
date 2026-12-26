import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

// A chat long enough that drawing less of it would be tempting. Whatever is
// drawn, all of it can be found, quoted, returned to and read in order.

const ROWS = 400;
/** Every seventh message is several lines tall, so no row's height can be guessed. */
const lines = (row: number) => (row % 7 === 0 ? 9 : 1);
const text = (row: number) =>
  [
    `Message number ${row}.`,
    ...Array.from({ length: lines(row) - 1 }, (_, line) => `Detail ${row}-${line}.`),
  ].join('\n\n');

const log = (page: Page) => page.getByRole('log', { name: 'Messages' });
const message = (page: Page, row: number) =>
  log(page).getByText(`Message number ${row}.`, { exact: true });
const settle = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
/**
 * How far the list has scrolled and where the message is, read at one instant.
 * WebKit on Linux is still scrolling when `settle` returns, so two reads would
 * see the wheel move the list between them. `top` is NaN when it isn't drawn.
 */
const placeOf = (page: Page, row: number) =>
  log(page).evaluate((list, wanted) => {
    const node = Array.from(list.querySelectorAll('[data-block-id] p')).find(
      (item) => item.textContent === wanted,
    );
    return { scrolled: list.scrollTop, top: node?.getBoundingClientRect().top ?? Number.NaN };
  }, `Message number ${row}.`);
/** Where the message is once the list has stopped scrolling: three frames without a move. */
async function restingPlace(page: Page, row: number) {
  await log(page).evaluate(async (list) => {
    for (let still = 0, last = list.scrollTop; still < 3; last = list.scrollTop) {
      await new Promise((done) => requestAnimationFrame(done));
      still = list.scrollTop === last ? still + 1 : 0;
    }
  });
  return (await placeOf(page, row)).top;
}

/** The message is on screen, straight after the one before it and straight before the next. */
async function expectInPlace(page: Page, row: number) {
  await expect(message(page, row)).toBeInViewport();
  const neighbours = await log(page).evaluate((list) =>
    Array.from(list.querySelectorAll<HTMLElement>('[data-block-id]'), (block) =>
      Number(/Message number (\d+)\./.exec(block.textContent ?? '')?.[1]),
    ),
  );
  const at = neighbours.indexOf(row);
  expect(neighbours.slice(at - 1, at + 2)).toEqual([row - 1, row, row + 1]);
}

/** Scrolls the way a wheel does, a step at a time, until the message is on screen. */
async function wheelTo(page: Page, row: number) {
  await log(page).hover();
  for (let turn = 0; turn < 400; turn += 1) {
    if ((await restingPlace(page, row)) > 200) break;
    await page.mouse.wheel(0, -350);
  }
  await expect(message(page, row)).toBeInViewport();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.addInitScript(
    (texts) => {
      const id = 'head-fixture-familiar';
      const session = {
        id,
        familiarId: 'fixture-familiar',
        title: 'Example',
        harness: 'coven-code',
        status: 'completed',
        updatedAt: '2026-09-20T00:00:00.000Z',
        projectRoot: '/fixture/workspace',
      };
      const events = texts.map((text, row) => ({
        type: row % 2 ? 'assistant' : 'user',
        source: row % 2 ? 'engine' : 'chat-input',
        session_id: id,
        message: { role: row % 2 ? 'assistant' : 'user', content: [{ type: 'text', text }] },
      }));
      localStorage.setItem(
        'coven-browser-fixture',
        JSON.stringify({
          heads: { 'fixture-familiar': { session, events } },
          calls: [],
          inputs: [],
        }),
      );
    },
    Array.from({ length: ROWS }, (_, row) => text(row)),
  );
  await installRuntimeFixture(page, { reply: 'Here is what I found.' });
  await page.goto('/');
  await expect(message(page, ROWS - 1)).toBeInViewport();
});

test('Find brings an old message on screen, in its place', async ({ page }) => {
  await page.keyboard.press('ControlOrMeta+f');
  const find = page.getByLabel('Find in conversation').locator('input');
  for (const row of [23, 211]) {
    await find.fill(`Message number ${row}.`);
    await settle(page);
    await expectInPlace(page, row);
  }
  // Closing Find leaves the reader there.
  await page.keyboard.press('Escape');
  await settle(page);
  await expectInPlace(page, 211);
});

test('a passage far up the chat can be quoted', async ({ page }) => {
  await wheelTo(page, 301);
  const box = await message(page, 301).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const { left, right, top, height } = range.getBoundingClientRect();
    return { left, right, y: top + height / 2 };
  });
  await page.mouse.move(box.left + 1, box.y);
  await page.mouse.down();
  await page.mouse.move(box.right - 1, box.y, { steps: 5 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Quote selection' }).click();
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toHaveValue(
    /Message number 301/,
  );
});

test('a selection survives scrolling away from where it began', async ({ page }) => {
  await message(page, ROWS - 1).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  });
  await wheelTo(page, 301);
  expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe(
    `Message number ${ROWS - 1}.`,
  );
});

test('a Recall result opens at the old message, in its place', async ({ page }) => {
  await page.evaluate(
    ({ texts, first }) => {
      type Host = { invoke(command: string, args?: unknown): Promise<unknown> };
      const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
      const invoke = host.invoke.bind(host);
      host.invoke = async (command, args) => {
        if (command !== 'coven_runtime_recall') return invoke(command, args);
        const { action } = (args as { request: { action: string } }).request;
        if (action === 'step') return { more: false, partial: false };
        if (action === 'groups') return { topics: [], projects: [] };
        if (action === 'search')
          return {
            hits: [
              {
                session: 'old',
                hash: 'abc',
                first,
                last: first,
                role: 'assistant',
                excerpt: texts[first],
                day: '2026-01-01',
              },
            ],
            more: false,
            stale: false,
            workspace: '/fixture',
          };
        return {
          first: 0,
          events: texts.map((text, row) => ({
            type: row % 2 ? 'assistant' : 'user',
            source: row % 2 ? 'engine' : 'chat-input',
            session_id: 'old',
            message: { role: row % 2 ? 'assistant' : 'user', content: [{ type: 'text', text }] },
          })),
        };
      };
    },
    { texts: Array.from({ length: 300 }, (_, row) => text(row)), first: 151 },
  );
  const inspector = page.getByRole('button', { name: 'Show inspector' });
  if (await inspector.isVisible()) await inspector.click();
  await page.getByRole('button', { name: 'Recall', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search this familiar’s history' }).fill('number');
  await page.getByRole('button', { name: /Message number 151\./ }).click();
  await expect(message(page, 151)).toBeInViewport();
  await expectInPlace(page, 151);
});

test('scrolling back and a finished reply never move what is being read', async ({ page }) => {
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('One more question');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(log(page).getByText('Here is what I found.', { exact: true })).toBeVisible();
  await wheelTo(page, 301);
  // Nothing under the reader shifts between one wheel step and the next.
  for (let step = 0; step < 12; step += 1) {
    const before = await placeOf(page, 301);
    await page.mouse.wheel(0, step % 2 ? 90 : -90);
    await settle(page);
    const after = await placeOf(page, 301);
    const moved = before.scrolled - after.scrolled;
    expect(Math.abs(after.top - before.top - moved)).toBeLessThanOrEqual(1);
  }
  const reading = await restingPlace(page, 301);
  await page.evaluate(() => window.__covenFixture.appendDelta?.('\n\nAnd more.\n\nAnd more.'));
  await settle(page);
  expect(Math.abs((await restingPlace(page, 301)) - reading)).toBeLessThanOrEqual(1);
  await page.evaluate(() => window.__covenFixture.finish?.('head-saved'));
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
  await expect(page.getByText('Checking…')).toHaveCount(0);
  await settle(page);
  expect(Math.abs((await restingPlace(page, 301)) - reading)).toBeLessThanOrEqual(1);
});

test('a screen reader meets every message once, in order', async ({ page }) => {
  const heard = async () =>
    Array.from((await log(page).ariaSnapshot()).matchAll(/Message number (\d+)\./g), (match) =>
      Number(match[1]),
    );
  const all = Array.from({ length: ROWS }, (_, row) => row);
  expect(await heard()).toEqual(all);
  await wheelTo(page, 301);
  expect(await heard()).toEqual(all);
});
