import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';

// Unit tests set scrollTop by hand on a page with no layout. These measure where
// a passage really sits on screen before and after Chat saves a reply.

const passage = (turn: number, line: number) => `Turn ${turn} passage ${line}.`;

async function send(page: Page, turn: number) {
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill(`Question ${turn}`);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeEnabled();
  // Chat learns of a scroll from its event, a few milliseconds late. Let the first
  // part of the reply land, so a test's instant scroll can't fall in that gap.
  await expect(page.getByText('Here is what I found.', { exact: true })).toHaveCount(turn);
  await settle(page);
}

async function stream(page: Page, turn: number) {
  const text = Array.from({ length: 30 }, (_, line) => passage(turn, line)).join('\n\n');
  await page.evaluate((delta) => window.__covenFixture.appendDelta?.(`\n\n${delta}`), text);
  await expect(page.getByText(passage(turn, 29), { exact: true })).toBeAttached();
}

/** Ends the run; the saved chat gets a new session id, as Coven gives it. */
async function save(page: Page, turn: number) {
  const reads = () =>
    page.evaluate(
      () => window.__covenFixture.calls.filter((call) => call === 'coven_runtime_read').length,
    );
  const before = await reads();
  await page.evaluate((id) => window.__covenFixture.finish?.(id), `head-saved-${turn}`);
  await expect.poll(reads).toBeGreaterThan(before);
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
  await expect(page.getByText('Checking…')).toHaveCount(0);
  await settle(page);
}

const settle = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

const log = (page: Page) => page.getByRole('log', { name: 'Messages' });

/** Distance from the top of the message list to the top of a passage. */
async function offset(page: Page, text: string) {
  const [row, list] = await Promise.all([
    page.getByText(text, { exact: true }).boundingBox(),
    log(page).boundingBox(),
  ]);
  if (!row || !list) throw new Error(`"${text}" is not laid out.`);
  return row.y - list.y;
}

/** Scrolls until a passage sits a little way down the message list. */
async function readAt(page: Page, text: string) {
  await log(page).evaluate((list, target) => {
    const row = Array.from(list.querySelectorAll('p')).find((p) => p.textContent === target);
    if (!row) throw new Error(`"${target}" is missing.`);
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 60;
  }, text);
  await expect(page.getByRole('button', { name: /^Jump to latest/ })).toBeVisible();
  await settle(page);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await installRuntimeFixture(page, { reply: 'Here is what I found.', population: 2 });
  await page.goto('/');
});

test('keeps a scrolled-up reader in place while a reply streams and is saved', async ({ page }) => {
  await send(page, 1);
  await stream(page, 1);
  await save(page, 1);

  await send(page, 2);
  const reading = passage(1, 12);
  await readAt(page, reading);
  const before = await offset(page, reading);

  await stream(page, 2);
  expect(Math.abs((await offset(page, reading)) - before)).toBeLessThanOrEqual(1);
  await save(page, 2);
  expect(Math.abs((await offset(page, reading)) - before)).toBeLessThanOrEqual(1);

  // Jump to latest reaches the end, takes the keyboard there, and stays there.
  await page.getByRole('button', { name: /^Jump to latest/ }).click();
  await expect(page.getByRole('button', { name: /^Jump to latest/ })).toHaveCount(0);
  await expect(log(page)).toBeFocused();
  await expect(page.getByText(passage(2, 29), { exact: true })).toBeInViewport();
  await send(page, 3);
  await stream(page, 3);
  await save(page, 3);
  await expect(page.getByText(passage(3, 29), { exact: true })).toBeInViewport();
  await expect(page.getByRole('button', { name: /^Jump to latest/ })).toHaveCount(0);
});

test('keeps the passage in place when the saved chat drops its oldest turn', async ({ page }) => {
  for (const turn of [1, 2]) {
    await send(page, turn);
    await stream(page, turn);
    await save(page, turn);
  }
  await send(page, 3);
  await stream(page, 3);
  const reading = passage(2, 12);
  await readAt(page, reading);
  const before = await offset(page, reading);
  const scrolled = await log(page).evaluate((list) => list.scrollTop);

  // After a reply Chat asks for the new turn alone. When the host answers with the
  // whole history instead, it is bounded, so a long chat loses its first rows.
  await page.evaluate(() => {
    type Host = { invoke(command: string, args?: unknown): Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    host.invoke = async (command, args) => {
      if (command !== 'coven_runtime_read') return invoke(command, args);
      const answer = await invoke(command, { ...(args as object), tailOnly: false });
      const read = answer as { events: Record<string, unknown>[] };
      const second = read.events.findIndex((event) =>
        JSON.stringify(event).includes('"text":"Question 2"'),
      );
      return { ...read, events: read.events.slice(second) };
    };
  });
  await save(page, 3);

  await expect(page.getByText(passage(1, 0), { exact: true })).toHaveCount(0);
  expect(Math.abs((await offset(page, reading)) - before)).toBeLessThanOrEqual(1);
  expect(await log(page).evaluate((list) => list.scrollTop)).toBeLessThan(scrolled);
});

test('opens another familiar at its latest message, not at the old position', async ({ page }) => {
  await send(page, 1);
  await stream(page, 1);
  await save(page, 1);
  await readAt(page, passage(1, 5));

  // The list is folded at this width; the keyboard reaches it without the pointer.
  await page.getByRole('button', { name: 'Familiar 1', exact: true }).press('Enter');
  await expect(page.getByRole('textbox', { name: 'Message Familiar 1' })).toBeEnabled();
  await expect(page.getByText(passage(1, 5), { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Local familiar', exact: true }).press('Enter');
  await expect(page.getByText(passage(1, 29), { exact: true })).toBeInViewport();
  await expect(page.getByRole('button', { name: /^Jump to latest/ })).toHaveCount(0);
});

test('keeps a reader in place when scrolling up in the same turn a reply streams without waiting for onScroll', async ({
  page,
}) => {
  await send(page, 1);
  await stream(page, 1);
  await save(page, 1);

  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('Question 2');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeEnabled();
  await expect(page.getByText('Here is what I found.', { exact: true })).toHaveCount(2);

  const reading = passage(1, 12);
  const delta = Array.from({ length: 30 }, (_, line) => passage(2, line)).join('\n\n');
  // Scroll up and append streamed text in one synchronous turn before onScroll fires.
  const before = await log(page).evaluate(
    (list, { target, text }) => {
      const row = Array.from(list.querySelectorAll('p')).find((p) => p.textContent === target);
      if (!row) throw new Error(`"${target}" is missing.`);
      list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 60;
      const anchorOffset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      window.__covenFixture.appendDelta?.(`\n\n${text}`);
      return anchorOffset;
    },
    { target: reading, text: delta },
  );

  await expect(page.getByText(passage(2, 29), { exact: true })).toBeAttached();
  await settle(page);
  expect(Math.abs((await offset(page, reading)) - before)).toBeLessThanOrEqual(1);
  await expect(page.getByRole('button', { name: /^Jump to latest/ })).toBeVisible();

  await save(page, 2);
  expect(Math.abs((await offset(page, reading)) - before)).toBeLessThanOrEqual(1);

  await page.getByRole('button', { name: /^Jump to latest/ }).click();
  await expect(page.getByRole('button', { name: /^Jump to latest/ })).toHaveCount(0);
  await expect(log(page)).toBeFocused();
  await expect(page.getByText(passage(2, 29), { exact: true })).toBeInViewport();
});

test('anchors the passage when scrolling up in the same turn a bounded save evicts the oldest turn', async ({
  page,
}) => {
  for (const turn of [1, 2]) {
    await send(page, turn);
    await stream(page, turn);
    await save(page, turn);
  }
  await send(page, 3);
  await stream(page, 3);
  await settle(page);

  await page.evaluate(() => {
    type Host = { invoke(command: string, args?: unknown): Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    host.invoke = async (command, args) => {
      if (command !== 'coven_runtime_read') return invoke(command, args);
      const answer = await invoke(command, { ...(args as object), tailOnly: false });
      const read = answer as { events: Record<string, unknown>[] };
      const second = read.events.findIndex((event) =>
        JSON.stringify(event).includes('"text":"Question 2"'),
      );
      return { ...read, events: read.events.slice(second) };
    };
  });

  const reading = passage(2, 12);
  // Scroll up from the bottom and finish the run in one synchronous turn before onScroll fires.
  const before = await log(page).evaluate((list, target) => {
    const row = Array.from(list.querySelectorAll('p')).find((p) => p.textContent === target);
    if (!row) throw new Error(`"${target}" is missing.`);
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 60;
    const anchorOffset = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    window.__covenFixture.finish?.('head-saved-3');
    return anchorOffset;
  }, reading);

  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
  await expect(page.getByText('Checking…')).toHaveCount(0);
  await expect(page.getByText(passage(1, 0), { exact: true })).toHaveCount(0);
  await settle(page);
  expect(Math.abs((await offset(page, reading)) - before)).toBeLessThanOrEqual(1);
  await expect(page.getByRole('button', { name: /^Jump to latest/ })).toBeVisible();
});
