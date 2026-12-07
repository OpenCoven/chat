import { expect, type Page } from '@playwright/test';

/**
 * The checks every journey ends with. Each one is a rule from the README or
 * SECURITY.md that a single-feature test can't see break, because it only
 * shows when several features have run in one window.
 */

/** Words that are precise in the code and README but must never reach the window. */
const JARGON = /\b(canonical|heads?|origins?|tombstones?)\b/i;

/** The host commands of the removed Cave app and import flow. */
const LEGACY_COMMAND = /cave|import|pair/;

/**
 * The fixture's own state key: the test harness's stand-in for the host's
 * storage, which in the desktop app lives outside the webview. It is not the
 * window's storage, so the privacy check leaves it out (see SECURITY.md,
 * "Conversation content never touches browser storage").
 */
const HOST_STAND_IN = 'coven-browser-fixture';

// Safari's default Tab model skips buttons; Option+Tab reaches every control.
export async function tab(page: Page, shift = false) {
  const webkit = page.context().browser()?.browserType().name() === 'webkit';
  const key = `${shift ? 'Shift+' : ''}${webkit ? 'Alt+' : ''}Tab`;
  await page.keyboard.press(key);
}

export function isWebKit(page: Page) {
  return page.context().browser()?.browserType().name() === 'webkit';
}

/** The host commands the window has sent, in order. */
export async function hostCalls(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__covenFixture.calls);
}

/** What the window passed to `coven_runtime_send`, in order. */
export async function sends(page: Page): Promise<Record<string, unknown>[]> {
  return page.evaluate(() => (window.__covenFixture.inputs ?? []) as Record<string, unknown>[]);
}

/**
 * Starts listening for console errors and uncaught exceptions. Call it before
 * the first navigation; `end` asserts on what it heard.
 */
export function watchConsole(page: Page) {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
  return problems;
}

/** Everything a reader can see or hear named: text, labels, titles and placeholders. */
async function readableText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const parts = [document.title, document.body.innerText];
    for (const element of document.querySelectorAll('[aria-label],[title],[placeholder]')) {
      for (const name of ['aria-label', 'title', 'placeholder']) {
        const value = element.getAttribute(name);
        if (value) parts.push(value);
      }
    }
    return parts.join('\n');
  });
}

/** Every value the window keeps in localStorage, sessionStorage and IndexedDB. */
async function browserStorage(page: Page): Promise<string> {
  return page.evaluate(async (hostKey) => {
    const parts: string[] = [];
    for (const store of [localStorage, sessionStorage]) {
      for (let index = 0; index < store.length; index++) {
        const key = store.key(index);
        if (key === null || key === hostKey) continue;
        parts.push(`${key}=${store.getItem(key) ?? ''}`);
      }
    }
    const databases = (await indexedDB.databases?.()) ?? [];
    for (const { name } of databases) {
      if (!name) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const storeName of Array.from(db.objectStoreNames)) {
        const rows = await new Promise<unknown[]>((resolve, reject) => {
          const request = db.transaction(storeName, 'readonly').objectStore(storeName).getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        parts.push(`${name}/${storeName}=${JSON.stringify(rows)}`);
      }
      db.close();
    }
    return parts.join('\n');
  }, HOST_STAND_IN);
}

/**
 * The end-of-journey checks. `conversation` is every piece of text the
 * journey typed, attached or received; none of it may sit in browser storage.
 * `expectedErrors` names console errors the journey itself provokes; each
 * must appear at least once, and any other error fails the journey.
 */
export async function endJourney(
  page: Page,
  problems: string[],
  conversation: string[],
  expectedErrors: RegExp[] = [],
) {
  const stored = await browserStorage(page);
  for (const text of conversation) {
    expect(stored, `"${text}" reached browser storage`).not.toContain(text);
  }
  const calls = await hostCalls(page);
  expect(calls.filter((command) => LEGACY_COMMAND.test(command))).toEqual([]);
  const readable = await readableText(page);
  expect(readable.match(JARGON)?.[0], 'internal jargon reached the window').toBeUndefined();
  for (const expected of expectedErrors) {
    expect(
      problems.some((problem) => expected.test(problem)),
      `expected console error ${expected} never appeared`,
    ).toBe(true);
  }
  expect(
    problems.filter((problem) => !expectedErrors.some((expected) => expected.test(problem))),
  ).toEqual([]);
}

/**
 * Waits until Settings has really closed. `dialog.close()` hides the dialog at
 * once, so a role query finds nothing straight away, but the dialog's `close`
 * event, a task later, is what hands focus back to the control that opened it
 * and removes the dialog. Keys sent before then can land on that control: a
 * space presses it and Settings opens again.
 */
export async function settingsClosed(page: Page) {
  await expect(page.getByRole('dialog', { name: 'Settings', includeHidden: true })).toHaveCount(0);
}
