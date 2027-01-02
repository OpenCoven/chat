import { expect, type Page, type Route, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';
import { endJourney, sends, tab, watchConsole } from './journeys/journey';

// Recall, Missions and Handoffs load a second after the chat. A stylesheet that
// arrives then makes the browser drop a focus change made at that moment, so a
// key pressed about a second after launch did nothing.
test('panels that load after the chat bring no stylesheet with them', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname));
  const html = await (await page.request.get('/')).text();
  await installRuntimeFixture(page);
  await page.goto('/');
  const atStart = requested.filter((path) => path.endsWith('.css'));
  expect(atStart.length).toBeGreaterThan(0);
  const panels = ['recall', 'mission-panel', 'handoff-panel'];
  const deferred = () => requested.filter((path) => path.endsWith('.js') && !html.includes(path));
  for (const panel of panels)
    await expect
      .poll(() => deferred().some((path) => new RegExp(`/${panel}-[^/]*\\.js$`).test(path)))
      .toBe(true);
  // A retry gives the entry a fresh URL. A failed dependency outside
  // startup would still poison that entry on its next attempt.
  // Join the observed imports so all three dependency graphs have settled.
  await page.evaluate(async (paths) => {
    await Promise.all(paths.map((path) => import(path)));
  }, deferred());
  expect(deferred()).toHaveLength(panels.length);
  expect(requested.filter((path) => path.endsWith('.css'))).toEqual(atStart);
});

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const draft = (page: Page) => page.getByRole('textbox', { name: 'Message Local familiar' });
const search = (page: Page) =>
  page.getByRole('searchbox', { name: 'Search this familiar’s history' });

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

// Shared startup modules carry the same prefix. Intercept only the deferred code.
async function intercept(
  page: Page,
  panel: string,
  deliver: (route: Route, attempt: number) => Promise<void>,
) {
  const html = await (await page.request.get('/')).text();
  const requests: string[] = [];
  await page.route(new RegExp(`/${panel}-[^/]+\\.js(?:\\?.*)?$`), (route) => {
    const url = route.request().url();
    if (html.includes(new URL(url).pathname)) return route.continue();
    return deliver(route, requests.push(url));
  });
  return requests;
}

async function start(page: Page, width = 1400) {
  await page.setViewportSize({ width, height: 820 });
  await installRuntimeFixture(page, {
    population: 2,
    missions: { prepare: [{ status: 'unavailable', reason: 'update-coven', detail: '' }] },
  });
  await page.goto('/');
  await draft(page).fill('Start this chat');
  await button(page, 'Send').click();
  await expect(button(page, 'Stop run')).toBeVisible();
}

async function finish(page: Page) {
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(button(page, 'Stop run')).toHaveCount(0);
}

for (const width of [1400, 480]) {
  test(`keyboard retry restores Recall without replacing the draft or file at ${width}`, async ({
    page,
  }) => {
    const errors = watchConsole(page);
    const diagnostics: string[] = [];
    page.on('console', (message) => diagnostics.push(message.text()));
    const first = gate();
    const requests = await intercept(page, 'recall', async (route, attempt) => {
      if (attempt !== 1) return route.continue();
      await first.wait;
      await route.abort();
    });
    await start(page, width);
    await finish(page);
    const composer = draft(page);
    await composer.fill('Still composing');
    const original = await composer.elementHandle();
    await page.getByLabel('Select text attachments').setInputFiles({
      name: 'survivor.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('private-fixture-text'),
    });
    await expect(button(page, 'Remove survivor.txt')).toBeVisible();
    const show = button(page, 'Show inspector');
    if (await show.isVisible()) await show.press('Enter');
    const recall = button(page, 'Recall');
    await recall.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'Loading panel…' })).toBeVisible();
    first.release();
    await expect(page.getByRole('alert')).toContainText('This panel couldn’t load');
    const retry = button(page, 'Try again');
    await expect(retry).toBeVisible();
    const edited = width === 480 ? 'Still composing' : 'Draft after failure\n\nSecond paragraph';
    if (width !== 480) {
      await expect(composer).toHaveValue('Still composing');
      await composer.fill(edited);
      await recall.focus();
    }
    for (
      let i = 0;
      i < 12 && !(await retry.evaluate((node) => node === document.activeElement));
      i++
    )
      await tab(page);
    await expect(retry).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(search(page)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Recall' })).toBeFocused();
    expect(new Set(requests).size).toBe(2);
    await button(page, 'Handoffs').click();
    await expect(page.getByText('No handoffs yet')).toBeVisible();
    await recall.click();
    await expect(search(page)).toBeVisible();
    expect(requests).toHaveLength(2);
    if (width === 480) await page.keyboard.press('Escape');
    expect(await original?.evaluate((node) => node.isConnected)).toBe(true);
    await expect(composer).toHaveValue(edited);
    await expect(button(page, 'Remove survivor.txt')).toBeVisible();
    expect(await sends(page)).toHaveLength(1);
    const content = [
      'Start this chat',
      'Still composing',
      'Draft after failure',
      'Second paragraph',
      'survivor.txt',
      'private-fixture-text',
    ];
    for (const text of content) expect(diagnostics.join(' ')).not.toContain(text);
    // endJourney examines Web Storage and IndexedDB, excluding only the
    // runtime fixture's own coven-browser-fixture host stand-in.
    await endJourney(
      page,
      errors.filter((e) => !e.startsWith('console: Failed to load resource:')),
      content,
    );
  });
}

// A failed preload should be silent. A visible open makes a new request,
// after which the panel's own unavailable state still has its own retry.
test('Missions recovers from silent preload failure, then retries its data independently', async ({
  page,
}) => {
  const requests = await intercept(page, 'mission-panel', (route, attempt) =>
    attempt === 1 ? route.fulfill({ status: 404 }) : route.continue(),
  );
  await installRuntimeFixture(page, {
    missions: {
      prepare: [
        { status: 'unavailable', reason: 'update-coven', detail: '' },
        { status: 'unavailable', reason: 'missing-key', detail: '' },
      ],
    },
  });
  await page.goto('/');
  await expect.poll(() => requests.length).toBe(1);
  // Observe the background import's rejection in this same document, before
  // clicking. Seeing its network request alone does not mean it has settled.
  expect(
    await page.evaluate(
      async (url) =>
        import(url).then(
          () => false,
          () => true,
        ),
      requests[0] ?? '',
    ),
  ).toBe(true);
  expect(requests).toHaveLength(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await button(page, 'Missions').click();
  await expect(page.getByText('Update Coven to use Missions')).toBeVisible();
  await button(page, 'Try again').click();
  await expect(page.getByText('Save an Anthropic API key to use Missions')).toBeVisible();
  expect(new Set(requests).size).toBe(2);
  expect(await sends(page)).toHaveLength(0);
});

test('a streaming reply outlives a failed evaluation, an interrupted retry and a closed inspector', async ({
  page,
}) => {
  const first = gate();
  const last = gate();
  const requests = await intercept(page, 'handoff-panel', async (route, attempt) => {
    if (attempt === 1) {
      await first.wait;
      return route.fulfill({
        contentType: 'text/javascript',
        body: 'throw new Error("private-evaluation-error")',
      });
    }
    if (attempt === 2) return route.abort();
    // Truncation can leave valid JavaScript with no panel export.
    if (attempt === 3) return route.fulfill({ contentType: 'text/javascript', body: 'export {}' });
    await last.wait;
    return route.continue();
  });
  await start(page);
  const messages = page.getByRole('log', { name: 'Messages' });
  const original = await messages.elementHandle();
  await button(page, 'Handoffs').click();
  await expect(page.getByText('Loading panel…')).toBeVisible();
  first.release();
  const retry = button(page, 'Try again');
  await expect(retry).toBeVisible();
  await expect(page.getByRole('alert')).not.toContainText('private-evaluation-error');
  for (const attempt of [2, 3]) {
    await retry.press('Enter');
    await expect.poll(() => requests.length).toBe(attempt);
    await expect(retry).toBeFocused();
  }
  await page.keyboard.press('Enter');
  await expect(page.getByText('Loading panel…')).toBeVisible();
  await page.evaluate(() => window.__covenFixture.appendDelta?.('During recovery.'));
  await expect(messages).toContainText('During recovery.');
  await button(page, 'Close inspector').press('Enter');
  await expect(button(page, 'Show inspector')).toBeFocused();
  last.release();
  await page.evaluate(() => window.__covenFixture.appendDelta?.('After recovery.'));
  await expect(messages).toContainText('After recovery.');
  await button(page, 'Show inspector').press('Enter');
  await expect(page.getByText('No handoffs yet')).toBeVisible();
  expect(await original?.evaluate((node) => node.isConnected)).toBe(true);
  await expect(button(page, 'Stop run')).toBeVisible();
  await finish(page);
  await expect(messages).toContainText('After recovery.');
  expect(await sends(page)).toHaveLength(1);
  expect(new Set(requests).size).toBe(4);
  expect(requests).toHaveLength(4);
});

test('permanently stale assets exhaust only their own bounded retries', async ({ page }) => {
  const first = gate();
  const requests = await intercept(page, 'handoff-panel', async (route) => {
    await first.wait;
    await route.fulfill({ status: 404 });
  });
  await start(page);
  await finish(page);
  await button(page, 'Handoffs').click();
  await expect(page.getByText('Loading panel…')).toBeVisible();
  first.release();
  const retry = button(page, 'Try again');
  for (let attempt = 2; attempt <= 4; attempt++) {
    await retry.press('Enter');
    await expect.poll(() => requests.length).toBe(attempt);
  }
  await expect(page.getByRole('alert')).toContainText('Copy unsent drafts');
  await expect(retry).toHaveCount(0);
  await draft(page).fill('Keep writing');
  await button(page, 'Recall').click();
  await expect(search(page)).toBeVisible();
  await button(page, 'Handoffs').click();
  await expect(page.getByRole('alert')).toContainText('Copy unsent drafts');
  await expect(retry).toHaveCount(0);
  expect(requests).toHaveLength(4);
  expect(new Set(requests).size).toBe(4);
  expect(new Set(requests.map((url) => new URL(url).pathname)).size).toBe(1);
  await expect(draft(page)).toHaveValue('Keep writing');
});

test('a pending retry follows the current familiar across panels, search and return to chat', async ({
  page,
}) => {
  const first = gate();
  const recover = gate();
  const requests = await intercept(page, 'recall', async (route, attempt) => {
    if (attempt === 1) {
      await first.wait;
      return route.abort();
    }
    await recover.wait;
    return route.continue();
  });
  await start(page);
  await finish(page);
  await draft(page).fill('First private draft');
  await button(page, 'Recall').click();
  await expect(page.getByText('Loading panel…')).toBeVisible();
  first.release();
  await button(page, 'Try again').press('Enter');
  await expect.poll(() => requests.length).toBe(2);
  await button(page, 'Missions').click();
  await expect(page.getByText('Update Coven to use Missions')).toBeVisible();
  await button(page, 'Handoffs').click();
  await expect(page.getByText('No handoffs yet')).toBeVisible();
  await button(page, 'Recall').click();
  await expect(page.getByText('Loading panel…')).toBeVisible();
  await button(page, 'Familiar 1').press('Enter');
  const second = page.getByRole('textbox', { name: 'Message Familiar 1' });
  await expect(second).toHaveValue('');
  await second.fill('Second chat');
  await button(page, 'Send').click();
  await expect(button(page, 'Stop run')).toBeVisible();
  await finish(page);
  await second.fill('Second draft');
  await page.evaluate(() => {
    type Host = { invoke(command: string, args?: unknown): Promise<unknown> };
    const host = (window as unknown as { __TAURI_INTERNALS__: Host }).__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    host.invoke = async (command, args) => {
      if (command !== 'coven_runtime_recall') return invoke(command, args);
      const request = (args as { request: Record<string, string> }).request;
      window.__covenFixture.requests?.push({ command, args: request });
      if (request.action === 'step') return { more: false, partial: false };
      if (request.action === 'groups') return { topics: [], projects: [] };
      if (request.action === 'window')
        return {
          first: 1,
          events: [
            { type: 'system', subtype: 'init', session_id: 'old' },
            {
              type: 'user',
              message: { content: [{ type: 'text', text: 'Previous conversation' }] },
            },
          ],
        };
      return {
        hits:
          request.query === 'archive'
            ? [
                {
                  session: 'old',
                  hash: 'abc',
                  first: 1,
                  last: 1,
                  role: 'user',
                  excerpt: 'Earlier archive',
                  day: '2026-01-01',
                },
              ]
            : [],
        more: false,
        stale: false,
        workspace: '/fixture',
      };
    };
  });
  recover.release();
  await search(page).fill('archive');
  const result = page.getByRole('button', { name: /Earlier archive/ });
  await expect(result).toBeVisible();
  await search(page).press('Enter');
  await expect(result).toBeFocused();
  await page.keyboard.press('Enter');
  const messages = page.getByRole('log', { name: 'Messages' });
  await expect(messages).toContainText('Previous conversation');
  await button(page, 'Latest').click();
  await expect(messages).toContainText('Second chat');
  await expect(messages).not.toContainText('Start this chat');
  await expect(second).toHaveValue('Second draft');
  const calls = await page.evaluate(
    () => window.__covenFixture.requests?.filter((r) => r.command === 'coven_runtime_recall') ?? [],
  );
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls)
    expect(call.args).toMatchObject({
      familiar: 'fixture-familiar-1',
      head: 'head-fixture-familiar-1',
    });
  expect(requests).toHaveLength(2);
  expect(await sends(page)).toHaveLength(2);
});
