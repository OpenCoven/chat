import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture, restPointerClear } from './fixtures/runtime';

// Where the v0.1.17 fixes meet in one window (#1376): a stopped reply, its
// retry and a phone refresh; a refused archive, the familiar list and restore;
// a Recall save beside searches and Settings; and focus through nested dialogs.

const row = (page: Page, name: string) =>
  page.locator(`button.coven-agent-row[aria-label^="${name}"]`);
const composer = (page: Page, name: string) =>
  page.getByRole('textbox', { name: `Message ${name}` });
const stop = (page: Page) => page.getByRole('button', { name: 'Stop run', exact: true });

/** Chooses a familiar with the keyboard, which works however the list is folded. */
async function choose(page: Page, name: string) {
  await row(page, name).focus();
  await page.keyboard.press('Enter');
  await expect(composer(page, name)).toBeVisible();
  await restPointerClear(page);
}

async function say(page: Page, name: string, text: string) {
  await expect(composer(page, name)).toBeEnabled();
  await composer(page, name).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(stop(page)).toBeVisible();
}

async function finish(page: Page) {
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(stop(page)).toHaveCount(0);
}

test('a stopped reply shows once through a phone refresh, and its retry stays with its familiar', async ({
  page,
}) => {
  await installRuntimeFixture(page, { population: 2, reply: 'Partial background answer' });
  await page.goto('/');
  await choose(page, 'Familiar 1');
  await say(page, 'Familiar 1', 'Do the thing');
  await choose(page, 'Local familiar');
  await stop(page).click();
  await expect(stop(page)).toHaveCount(0);

  // The phone finishes elsewhere while this chat is still being read.
  await page.evaluate(() => {
    window.__fixtureReadDelayMs = 400;
    window.__covenFixture.pushPhone?.({
      familiarId: 'fixture-familiar',
      runId: 'phone',
      status: 'running',
    });
  });
  await choose(page, 'Familiar 1');
  await page.evaluate(() =>
    window.__covenFixture.pushPhone?.({
      familiarId: 'fixture-familiar',
      runId: 'phone',
      status: 'completed',
    }),
  );
  await expect(composer(page, 'Familiar 1')).toBeEnabled();
  const answer = page.getByText('Partial background answer', { exact: true });
  await expect(answer).toHaveCount(1);

  await choose(page, 'Local familiar');
  await expect(composer(page, 'Local familiar')).toBeEnabled();
  await expect(answer).toHaveCount(0);
  await expect(composer(page, 'Local familiar')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.__covenFixture.inputs?.length)).toBe(1);
});

for (const size of [
  { width: 1280, height: 820 },
  { width: 480, height: 520 },
]) {
  test(`a refused archive keeps its familiar, then archive and restore work, at ${size.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await installRuntimeFixture(page, { population: 3 });
    await page.goto('/');
    await say(page, 'Local familiar', 'Something worth keeping');
    await finish(page);
    await page.evaluate(() => {
      type Host = { invoke(command: string, args?: unknown): Promise<unknown> };
      const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
      const invoke = host.invoke.bind(host);
      let refusals = 1;
      host.invoke = async (command, args) => {
        if (command === 'coven_runtime_chat_lifecycle' && refusals-- > 0)
          throw new Error('Library busy');
        return invoke(command, args);
      };
    });
    const archive = page.getByRole('button', { name: 'Archive chat', exact: true });
    if (!(await archive.isVisible()))
      await page.getByRole('button', { name: 'Show inspector', exact: true }).first().click();
    await archive.focus();
    await page.keyboard.press('Enter');
    // The chat says so too, but a drawer covers it in a small window.
    await expect(page.locator('.coven-archive-failure')).toHaveText('Library busy');
    await expect(archive).toBeFocused();
    await expect(row(page, 'Local familiar')).toHaveCount(1);

    await page.keyboard.press('Enter');
    await expect(row(page, 'Local familiar')).toHaveCount(0);
    await expect(page.getByText('Library busy')).toHaveCount(0);

    await page.keyboard.press('ControlOrMeta+,');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Chats', exact: true }).click();
    await settings.getByRole('checkbox', { name: 'Show archived chats' }).setChecked(true);
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await choose(page, 'Local familiar');
    // Restore is in the chat's header, which a drawer covers in a small window.
    const chat = page.locator('main.fr-thread');
    if (await chat.evaluate((node: HTMLElement) => node.inert)) await page.keyboard.press('Escape');
    await expect(chat).not.toHaveAttribute('inert');
    const restore = page.getByRole('button', { name: 'Restore chat', exact: true });
    await restore.focus();
    await page.keyboard.press('Enter');
    await expect(composer(page, 'Local familiar')).toBeEnabled();
    await expect(
      page.getByRole('log', { name: 'Messages' }).getByText('Something worth keeping'),
    ).toBeVisible();
  });
}

test('a Recall note still being saved survives a search and Settings, and a refusal stays on its result', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await installRuntimeFixture(page);
  await page.goto('/');
  await say(page, 'Local familiar', 'Unrelated');
  await finish(page);
  await page.evaluate(() => {
    type Host = { invoke(command: string, args?: unknown): Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    host.invoke = async (command, args) => {
      if (command !== 'coven_runtime_recall') return invoke(command, args);
      const request = (args as { request: { action: string; query?: string } }).request;
      switch (request.action) {
        case 'step':
          return { more: false, partial: false };
        case 'groups':
          return { topics: [], projects: [] };
        case 'remember':
          await new Promise((done) => window.addEventListener('refuse-save', done, { once: true }));
          throw new Error('Library busy');
        case 'search':
          return {
            hits: (request.query === 'harbour' ? ['harbour'] : ['archive', 'harbour']).map(
              (session) => ({
                session,
                hash: 'abc',
                first: 1,
                last: 1,
                role: 'user',
                excerpt: `About the ${session}.`,
                day: '2026-01-15T12:30:00.000Z',
              }),
            ),
            more: false,
            stale: false,
            workspace: '/fixture',
          };
        default:
          throw new Error(request.action);
      }
    };
  });
  await page.getByRole('button', { name: 'Recall', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Search this familiar’s history' });
  const result = (session: string) => page.locator(`article:has([data-result^="${session}/"])`);
  const first = result('archive');
  await first.getByRole('button', { name: 'Memory and context' }).click();
  await first.getByLabel('Note for this familiar').fill('My careful note');
  await first.getByRole('button', { name: 'Pin memory' }).click();

  await search.fill('harbour');
  await expect(first).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+,');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
  await expect(search).toBeFocused();
  await page.evaluate(() => window.dispatchEvent(new Event('refuse-save')));
  await expect(result('harbour')).toBeVisible();
  await expect(result('harbour').getByText('Library busy')).toHaveCount(0);

  await search.fill('');
  await expect(first).toBeVisible();
  const note = first.getByLabel('Note for this familiar');
  if (!(await note.isVisible()))
    await first.getByRole('button', { name: 'Memory and context' }).click();
  await expect(note).toHaveValue('My careful note');
  await expect(first.getByRole('alert')).toContainText('Library busy');
  await expect(first.getByRole('button', { name: 'Pin memory' })).toBeEnabled();
});

test('closing nested dialogs hands the keyboard back one step at a time in a small window', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page, { population: 3 });
  await page.goto('/');
  await composer(page, 'Local familiar').fill('Keep this draft');
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Devices', exact: true }).click();
  const companion = settings.getByRole('button', { name: 'iPhone companion' });
  await companion.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: 'iPhone companion' });
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(settings).toBeVisible();
  await expect(companion).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await expect(composer(page, 'Local familiar')).toBeFocused();
  await expect(composer(page, 'Local familiar')).toHaveValue('Keep this draft');
});
