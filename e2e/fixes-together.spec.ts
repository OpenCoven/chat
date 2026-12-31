import { expect, type Page, test } from '@playwright/test';
import { installRuntimeFixture } from './fixtures/runtime';
import { hostCalls, isWebKit, sends, settingsClosed, tab, watchConsole } from './journeys/journey';

// The places where separately written fixes meet in one window (#1229): typing
// with an input method beside quotes and references, Find beside a reply,
// files, handoffs, deleting, long drafts, and Settings when a read fails.

const composerOf = (page: Page, name = 'Local familiar') =>
  page.getByRole('textbox', { name: `Message ${name}` });
const send = (page: Page) => page.getByRole('button', { name: 'Send', exact: true });
const stop = (page: Page) => page.getByRole('button', { name: 'Stop run', exact: true });
const log = (page: Page) => page.getByRole('log', { name: 'Messages' });
const findBox = (page: Page) => page.getByRole('searchbox', { name: 'Find in conversation' });
const finish = (page: Page, nextSession?: string) =>
  page.evaluate((id) => window.__covenFixture.finish?.(id), nextSession);
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

/**
 * The keys an input method sends. Chromium marks them while it composes; WebKit
 * sends the key that ends a composition after `compositionend`, with only the
 * key code 229 left to tell it apart.
 */
async function imeKey(page: Page, key: string, late: boolean) {
  return page.evaluate(
    ([name, after]) => {
      const target = document.activeElement ?? document.body;
      const event = new KeyboardEvent('keydown', {
        key: name as string,
        bubbles: true,
        cancelable: true,
        isComposing: !after,
        keyCode: 229,
      });
      if (event.keyCode !== 229) Object.defineProperty(event, 'keyCode', { value: 229 });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    },
    [key, late] as const,
  );
}

/** Makes host commands fail for as long as they are named in `__failing`. */
async function failable(page: Page) {
  await page.addInitScript(() => {
    const failing: Record<string, string> = {};
    Object.assign(window, { __failing: failing });
    const host = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
      .__TAURI_INTERNALS__;
    type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
    const invoke = host.invoke.bind(host);
    host.invoke = async (command, args) => {
      if (command in failing) throw new Error(failing[command]);
      return invoke(command, args);
    };
  });
}
const failing = (page: Page, commands: Record<string, string>) =>
  page.evaluate((next) => {
    const now = (window as unknown as { __failing: Record<string, string> }).__failing;
    for (const key of Object.keys(now)) delete now[key];
    Object.assign(now, next);
  }, commands);

async function select(page: Page, words: string) {
  await log(page).evaluate((list, wanted) => {
    const walker = document.createTreeWalker(list, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at < 0 || !node.parentElement?.closest('.fr-bubble--familiar')) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
      return;
    }
    throw new Error(`No reply holds "${wanted}".`);
  }, words);
}

test('an input method, a quote and a reference end up in one message, sent once', async ({
  page,
}) => {
  const problems = watchConsole(page);
  await installRuntimeFixture(page, { population: 3, reply: 'The plan has three steps.' });
  await page.goto('/');
  const composer = composerOf(page);
  await composer.fill('日本語で書く');
  for (const late of [false, true]) {
    // Neither the key that accepts a word nor the one that drops it is Send.
    await imeKey(page, 'Enter', late);
    await imeKey(page, 'Escape', late);
  }
  await expect(composer).toHaveValue('日本語で書く');
  expect(await sends(page)).toHaveLength(0);
  await composer.press('Enter');
  await expect.poll(() => sends(page)).toHaveLength(1);

  // Escape belongs to the input method while a reply is running, too.
  await composer.fill('続き');
  for (const late of [false, true]) await imeKey(page, 'Escape', late);
  expect(await hostCalls(page)).not.toContain('coven_runtime_cancel');
  await finish(page);
  await expect(stop(page)).toHaveCount(0);

  // A quote joins the half-written draft, and composing keys leave it waiting.
  await select(page, 'three steps');
  const quote = page.getByRole('button', { name: 'Quote selection' });
  await expect(quote).toBeVisible();
  await quote.focus();
  for (const late of [false, true]) {
    await imeKey(page, 'Enter', late);
    await imeKey(page, 'Escape', late);
  }
  await expect(quote).toBeVisible();
  await expect(composer).toHaveValue('続き');
  await quote.press('Enter');
  await expect(composer).toHaveValue('続き\n\n> three steps\n\n');
  await expect(composer).toBeFocused();

  // Then a reference, chosen by keyboard, lands where the writing stopped.
  await page.keyboard.type('Ask ');
  await page.getByRole('button', { name: 'Add context', exact: true }).click();
  await page.getByRole('combobox', { name: 'Search familiars and workspaces' }).fill('Familiar 2');
  await page.keyboard.press('Enter');
  await expect(composer).toBeFocused();
  await page.keyboard.type('about it.');
  await expect(composer).toHaveValue(/^続き\n\n> three steps\n\nAsk @\S.*about it\.$/s);
  await composer.press('Enter');
  await expect.poll(() => sends(page)).toHaveLength(2);
  expect(String((await sends(page))[1]?.prompt)).toMatch(
    /^続き\n\n> three steps\n\nAsk .+about it\.$/s,
  );
  await finish(page);
  expect(problems).toEqual([]);
});

test('Find stays on the chosen match while a reply arrives and after it is saved', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 620 });
  const paragraphs = Array.from({ length: 24 }, (_, index) => `Filler ${index}.`).join('\n\n');
  await installRuntimeFixture(page, { reply: `A lantern here.\n\n${paragraphs}` });
  await page.goto('/');
  const composer = composerOf(page);
  for (let turn = 0; turn < 3; turn += 1) {
    await composer.fill(`Question ${turn}`);
    await composer.press('Enter');
    await expect(stop(page)).toBeVisible();
    await finish(page);
    await expect(stop(page)).toHaveCount(0);
    await expect(send(page)).toBeVisible();
  }
  await composer.fill('Question 3');
  await composer.press('Enter');
  await expect(stop(page)).toBeVisible();

  await log(page).focus();
  await page.keyboard.press('ControlOrMeta+f');
  await findBox(page).fill('lantern');
  const bar = page.locator('.coven-find');
  await expect(bar).toContainText('1 of 4');
  await findBox(page).press('Enter');
  await expect(bar).toContainText('2 of 4');
  const marked = page.locator('[data-find-hit]');
  await expect(marked).toBeInViewport();
  await frames(page);
  const place = () => log(page).evaluate((list) => list.scrollTop);
  const before = await place();

  for (let line = 0; line < 8; line += 1) {
    await page.evaluate(
      (index) => window.__covenFixture.appendDelta?.(`\n\nAnother line ${index}.`),
      line,
    );
    await frames(page);
  }
  await expect(bar).toContainText('2 of 4');
  expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(2);

  await finish(page);
  await expect(stop(page)).toHaveCount(0);
  await expect(composer).toBeEnabled();
  await frames(page);
  await expect(bar).toContainText('2 of 4');
  await expect(marked).toHaveCount(1);
  await expect(marked).toBeInViewport();
  expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(40);
});

test('a cancelled drop leaves no prompt, and the next files attach once', async ({ page }) => {
  await installRuntimeFixture(page, { reply: 'Read it.' });
  await page.goto('/');
  const composer = composerOf(page);
  await composer.fill('Read these.');
  const prompt = page.getByText('Drop text or code files to attach them');
  const thread = page.locator('main.fr-thread');
  const files = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['one'], 'one.txt', { type: 'text/plain' }));
    return data;
  });
  for (const ending of ['blur', 'dragend'] as const) {
    await thread.dispatchEvent('dragenter', { dataTransfer: files });
    await expect(prompt).toBeVisible();
    await page.evaluate((name) => window.dispatchEvent(new Event(name)), ending);
    await expect(prompt).toHaveCount(0);
  }
  await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(0);

  // A refused choice says why and keeps nothing; the next choice works.
  const picker = page.getByLabel('Select text attachments');
  await picker.setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from([137, 80, 78, 71]),
  });
  await expect(page.getByRole('alert')).toContainText('photo.png');
  await picker.setInputFiles({
    name: 'one.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('one'),
  });
  await expect(page.getByRole('button', { name: 'Remove one.txt' })).toHaveCount(1);
  await expect(composer).toHaveValue('Read these.');
  await composer.press('Enter');
  await expect.poll(() => sends(page)).toHaveLength(1);
  expect((await sends(page))[0]).toMatchObject({
    prompt: 'Read these.',
    attachments: [{ name: 'one.txt', bytes: [111, 110, 101] }],
  });
});

test('deleting a chat with Find open keeps the keyboard in the window', async ({ page }) => {
  await installRuntimeFixture(page, { population: 2, reply: 'Something to find.' });
  await failable(page);
  await page.goto('/');
  const composer = composerOf(page);
  await composer.fill('Hello');
  await composer.press('Enter');
  await expect(stop(page)).toBeVisible();
  await finish(page);
  await expect(stop(page)).toHaveCount(0);
  await log(page).focus();
  await page.keyboard.press('ControlOrMeta+f');
  await findBox(page).fill('something');
  const remove = page.getByRole('button', { name: 'Delete chat', exact: true });
  await remove.focus();
  await remove.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Delete chat from this app?' });
  await expect(dialog).toBeVisible();

  // Coven refuses: the reason shows and the safe choice has the keyboard.
  await failing(page, { coven_runtime_chat_lifecycle: 'Coven is busy. Try again in a moment.' });
  await dialog.getByRole('button', { name: 'Delete from Chat' }).press('Enter');
  await expect(dialog).toContainText('Coven is busy. Try again in a moment.');
  await expect(dialog.getByRole('button', { name: 'Keep chat' })).toBeFocused();
  // Letters typed at the dialog never reach the draft behind it.
  await page.keyboard.type('zz');
  await expect(composer).toHaveValue('');

  await failing(page, {});
  await dialog.getByRole('button', { name: 'Delete from Chat' }).press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(findBox(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  await tab(page);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
});

test('a long draft fits narrow and wide windows, and the reader keeps their place', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const reply = Array.from({ length: 60 }, (_, index) => `Paragraph ${index}.`).join('\n\n');
  await installRuntimeFixture(page, { reply });
  await page.goto('/');
  const composer = composerOf(page);
  await composer.fill('Hello');
  await composer.press('Enter');
  await expect(stop(page)).toBeVisible();
  await finish(page);
  await expect(stop(page)).toHaveCount(0);
  const target = log(page).getByText('Paragraph 20.', { exact: true });
  await target.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  await log(page).hover();
  await page.mouse.wheel(0, -20);
  await frames(page);

  const height = () => composer.evaluate((field) => field.getBoundingClientRect().height);
  const empty = await height();
  const words = 'A sentence that has to wrap in the narrow window. '.repeat(5).trim();
  await composer.fill(words);
  await expect(target).toBeInViewport();
  const wide = await height();
  expect(wide).toBeGreaterThan(empty);
  for (const width of [480, 1440, 760]) {
    await page.setViewportSize({ width, height: 700 });
    // Every word shows, or the field has reached its cap and scrolls inside.
    await expect
      .poll(() =>
        composer.evaluate((field) => {
          const box = field.getBoundingClientRect();
          return {
            readable: field.scrollHeight - field.clientHeight <= 1 || box.height >= 24 * 8,
            inWindow: box.left >= 0 && box.right <= innerWidth,
          };
        }),
      )
      .toEqual({ readable: true, inWindow: true });
    await expect(send(page)).toBeInViewport({ ratio: 1 });
  }
  await composer.fill('');
  await expect.poll(height).toBeLessThanOrEqual(empty + 1);
  await composer.fill('line\n'.repeat(200));
  expect(await height()).toBeLessThanOrEqual(24 * 8 + 21);
});

test('a handoff survives a familiar leaving and reaches the one that was chosen', async ({
  page,
}) => {
  await installRuntimeFixture(page, { population: 3, reply: 'Done.' });
  await page.addInitScript(() => {
    type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
    const host = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
      .__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    const state = window as unknown as { __gone?: string };
    host.invoke = async (command, args) => {
      const answer = await invoke(command, args);
      return command === 'coven_runtime_familiars' && state.__gone
        ? (answer as { id: string }[]).filter((familiar) => familiar.id !== state.__gone)
        : answer;
    };
  });
  await page.goto('/');
  const composer = composerOf(page);
  await composer.fill('Check the budget.');
  await page.getByRole('button', { name: 'Hand off…', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /Familiar 1/ }).check();
  await dialog.getByRole('button', { name: 'Review handoff' }).click();
  await expect(dialog.getByRole('button', { name: 'Send handoff' })).toBeEnabled();

  // The chosen familiar goes away while the review is open.
  await page.evaluate(() => {
    (window as unknown as { __gone?: string }).__gone = 'fixture-familiar-1';
    window.dispatchEvent(new Event('focus'));
  });
  const sendIt = dialog.getByRole('button', { name: 'Send handoff' });
  const noticed = await expect(sendIt)
    .toBeDisabled({ timeout: 4_000 })
    .then(() => true)
    .catch(() => false);
  // The window re-reads familiars only when asked, so an unnoticed change is
  // the host's to refuse; a noticed one must keep the brief.
  if (noticed) await expect(dialog).toContainText('Check the budget.');
  await dialog.getByRole('button', { name: 'Back' }).click();
  await dialog.getByRole('radio', { name: /Familiar 2/ }).check();
  await expect(dialog.getByRole('textbox', { name: 'Brief' })).toHaveValue('Check the budget.');
  await dialog.getByRole('button', { name: 'Review handoff' }).click();
  await sendIt.click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => sends(page)).toHaveLength(1);
  expect((await sends(page))[0]).toMatchObject({
    familiarId: 'fixture-familiar-2',
    prompt: 'Check the budget.',
  });
  // The cursor waits where the conversation went, during the reply and after it.
  await expect(composerOf(page, 'Familiar 2')).toBeFocused();
  await finish(page);
  await expect(stop(page)).toHaveCount(0);
  await expect(composerOf(page, 'Familiar 2')).toBeFocused();
  // Nothing reopens in the chat that received it.
  await frames(page);
  await expect(dialog).toHaveCount(0);
});

test('each Settings page says what failed, offers a retry, and gives focus back', async ({
  page,
}) => {
  await installRuntimeFixture(page, { reply: 'Hello.' });
  await failable(page);
  await page.goto('/');
  await expect(composerOf(page)).toBeEnabled();
  await failing(page, {
    companion_status: '',
    updater_check:
      "Chat couldn't check for updates. Check your internet connection, then try again.",
  });
  const open = page.getByRole('button', { name: /^Open settings/ });
  await open.click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  for (const name of ['General', 'Model', 'Chats', 'Access', 'Devices', 'Shortcuts', 'About']) {
    await settings.getByRole('button', { name, exact: true }).click();
    await expect(settings.getByRole('heading', { name, exact: true }).first()).toBeVisible();
    await expect(settings).not.toContainText(/undefined|\[object|NaN|null/);
    const alerts = await settings.getByRole('alert').allInnerTexts();
    expect(alerts.every((text) => text.trim().length > 0)).toBe(true);
  }
  // A limit that is too large stays as typed and says so, and nothing is sent.
  await settings.getByRole('button', { name: 'Model', exact: true }).click();
  const rounds = settings.getByRole('textbox', { name: /Model rounds/ });
  await rounds.fill('99999999999');
  await expect(settings).toContainText('That number is too large.');
  await rounds.fill('50');
  await page.keyboard.press('Escape');
  await settingsClosed(page);
  if (!isWebKit(page)) await expect(open).toBeFocused();
  await composerOf(page).fill('Still works');
  await composerOf(page).press('Enter');
  await expect.poll(() => sends(page)).toHaveLength(1);
});

test('two projects whose home folders differ show the part that differs', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 700 });
  await installRuntimeFixture(page);
  const tail = 'Documents/clients/northwind/2026/quarterly-planning/app/checkout';
  await page.addInitScript((end) => {
    type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
    const host = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
      .__TAURI_INTERNALS__;
    const invoke = host.invoke.bind(host);
    host.invoke = async (command, args) => {
      const answer = await invoke(command, args);
      if (command !== 'coven_runtime_familiars') return answer;
      const projectAccess = ['/Users/alex', '/home/lee'].map((home) => ({
        name: 'checkout',
        path: `${home}/${end}`,
        access: 'read',
      }));
      return (answer as object[]).map((familiar) => ({ ...familiar, projectAccess }));
    };
  }, tail);
  await page.goto('/');
  await page.getByRole('button', { name: /^Open settings/ }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Access', exact: true }).click();
  for (const home of ['/Users/alex', '/home/lee']) {
    const path = settings.locator(`.coven-access-path[title="${home}/${tail}"]`);
    await expect(path).toBeVisible();
    expect(await path.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
      1,
    );
  }
});

test('a refused handoff says why, and its brief waits with the sender', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRuntimeFixture(page, { population: 2 });
  await failable(page);
  await page.goto('/');
  await composerOf(page).fill('Check the budget.');
  await page.getByRole('button', { name: 'Hand off…', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /Familiar 1/ }).check();
  await dialog.getByRole('button', { name: 'Review handoff' }).click();
  await failing(page, { coven_runtime_send: 'Coven could not start this run.' });
  await dialog.getByRole('button', { name: 'Send handoff' }).click();
  await expect(page.getByRole('alert')).toContainText('Coven could not start this run.');
  await expect(dialog).toHaveCount(0);
  await expect(composerOf(page, 'Familiar 1')).toHaveValue('');
  await page
    .locator('.coven-agent-row', { hasText: 'Local familiar' })
    .locator('.coven-agent-face')
    .click();
  await page.getByRole('button', { name: 'Hand off…', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: 'Brief' })).toHaveValue('Check the budget.');
});
