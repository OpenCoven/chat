import { expect, type Locator, type Page, test } from '@playwright/test';
import { contrastFailures } from './contrast';
import { installRuntimeFixture } from './fixtures/runtime';

/**
 * Rests the pointer where it hovers nothing: the frame's top-right corner. The
 * top-left corner is the familiar avatars, which reveal the list for a mouse.
 */
async function parkPointer(page: Page) {
  const width = page.viewportSize()?.width ?? 1280;
  await page.mouse.move(width - 2, 2);
}

// Safari's default Tab model skips buttons; Option+Tab reaches all controls.
async function tabThroughControls(page: Page) {
  const webkit = page.context().browser()?.browserType().name() === 'webkit';
  await page.keyboard.press(webkit ? 'Alt+Tab' : 'Tab');
}

/** The details panel's Screen tab, with the panel shown first if it is folded away. */
async function openScreenTab(page: Page) {
  const show = page.getByRole('button', { name: 'Show inspector', exact: true });
  if (await show.isVisible()) await show.click();
  const tab = page
    .getByRole('complementary', { name: 'Familiar inspector' })
    .getByRole('button', { name: 'Screen', exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#coven-screen-viewer')).toBeVisible();
}

const observationCommands = [
  'plugin:window|set_title',
  'plugin:event|listen',
  'plugin:event|unlisten',
  'companion_active_run',
];

test('folds a long mission error into one card that wraps inside the panel and keeps focus on retry', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 820 });
  await installRuntimeFixture(page);
  // The first check and list fail with a long, spaceless, multi-line error;
  // the retry succeeds.
  await page.addInitScript(() => {
    const internals = (window as unknown as { __TAURI_INTERNALS__: Record<string, unknown> })
      .__TAURI_INTERNALS__;
    const invoke = internals.invoke as (command: string, args?: unknown) => Promise<unknown>;
    const failed = new Set<string>();
    internals.invoke = async (command: string, args?: Record<string, unknown>) => {
      if (command === 'mission_prepare' || command === 'mission_list') {
        if (!failed.has(command)) {
          failed.add(command);
          throw new Error(
            [
              `${command}:/Users/fixture/${'nested-folder/'.repeat(30)}coven.sock`,
              `    at ${'Frame.'.repeat(60)}call (/fixture/${'x'.repeat(200)}.js:1:1)`,
              `    at ${'Other.'.repeat(60)}call (/fixture/${'y'.repeat(200)}.js:2:2)`,
            ].join('\n'),
          );
        }
        if (command === 'mission_list') return [];
        return {
          status: 'ready',
          familiarId: String(args?.familiarId ?? ''),
          rootId: `familiar:${'a'.repeat(32)}`,
          revisionId: `familiar-revision:${'a'.repeat(32)}:1`,
          envelopeId: 'r0-read.2',
          envelopeDigest: 'b'.repeat(64),
          claudeNeeded: '2.1.305',
          claudeFound: '2.1.305',
          claudeInstall: 'claude install 2.1.305',
        };
      }
      return invoke(command, args);
    };
  });
  await page.goto('/');
  const show = page.getByRole('button', { name: 'Show inspector', exact: true });
  if (await show.isVisible()) await show.click();
  const inspector = page.getByRole('complementary', { name: 'Familiar inspector' });
  await inspector.getByRole('button', { name: 'Missions', exact: true }).click();

  // One card, named by its heading; only the heading and body are the alert.
  const alert = inspector.getByRole('alert');
  await expect(alert).toHaveCount(1);
  // The two paragraphs and nothing else: no controls, no raw text.
  await expect(alert).toHaveText(
    'Missions aren’t available right nowCheck that Coven is running, then choose Try again.',
  );
  const card = inspector.getByRole('group', { name: 'Missions aren’t available right now' });
  await expect(card).toHaveCount(1);
  await expect(alert.getByRole('button')).toHaveCount(0);
  await expect(card.locator('pre').first()).toBeHidden();
  await card.getByRole('button', { name: 'Technical details' }).click();
  await expect(card.locator('pre')).toHaveCount(2);
  await expect(alert.locator('pre')).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Copy technical details' })).toBeVisible();

  // Every raw line wraps inside its box, and nothing reaches past the panel's
  // visible width. (WebKit counts a scrolling panel's padding in scrollWidth,
  // so the edges are compared instead.)
  const fit = await page.evaluate(() => {
    const panel = document.querySelector('.fr-inspector-panel') as HTMLElement;
    const alert = panel.querySelector('.coven-missions-error') as HTMLElement;
    const inner = panel.getBoundingClientRect().left + panel.clientLeft + panel.clientWidth;
    return {
      cardPastPanel: alert.getBoundingClientRect().right - inner,
      pres: [...alert.querySelectorAll('pre')].map((pre) => {
        const box = pre.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(pre);
        const lines = [...text.getClientRects()].map((line) => line.right);
        const contentRight =
          box.left +
          pre.clientLeft +
          pre.clientWidth -
          Number.parseFloat(getComputedStyle(pre).paddingRight);
        return {
          lines: lines.length,
          sideways: pre.scrollWidth - pre.clientWidth,
          textPastBox: Math.max(...lines) - contentRight,
          pastPanel: box.right - inner,
        };
      }),
      page: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  expect(fit.cardPastPanel).toBeLessThanOrEqual(0);
  for (const pre of fit.pres) {
    expect(pre.lines).toBeGreaterThan(3);
    expect(pre.sideways).toBeLessThanOrEqual(0);
    expect(pre.textPastBox).toBeLessThanOrEqual(0.5);
    expect(pre.pastPanel).toBeLessThanOrEqual(0);
  }
  expect(fit.page).toBeLessThanOrEqual(0);

  // A retry that succeeds takes the card away and leaves focus in the panel.
  const retry = card.getByRole('button', { name: 'Try again' });
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(inspector.getByLabel('Title')).toBeVisible();
  await expect(inspector.getByRole('alert')).toHaveCount(0);
  await expect(card).toHaveCount(0);
  await expect(inspector.locator('.coven-missions-intro')).toBeFocused();
});

test('keeps the familiar list and inspector scrollable inside a short window', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 390 });
  await installRuntimeFixture(page, true, undefined, 40);
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  expect(
    await page.locator('.fr-conv-scroll').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.clientHeight > 0 && element.scrollTop > 0;
    }),
  ).toBe(true);
  const lastFamiliar = page.getByRole('button', { name: 'Familiar 39', exact: true });
  await expect(lastFamiliar).toBeInViewport();
  await lastFamiliar.locator('.coven-agent-face').click();
  await page.getByRole('button', { name: "Open Familiar 39's familiar card" }).click();
  expect(
    await page.locator('.fr-inspector-panel').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.clientHeight > 0 && element.scrollTop > 0;
    }),
  ).toBe(true);
  const inspector = await page.locator('.fr-inspector').boundingBox();
  if (!inspector) throw new Error('The familiar inspector is missing.');
  expect(inspector.y + inspector.height).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Close inspector' }).click();
  await page.getByRole('searchbox', { name: 'Search familiars' }).fill('Familiar 39');
  await expect(page.locator('.coven-agent-row')).toHaveCount(1);
  await expect(lastFamiliar).toBeVisible();
  expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
});

test('keeps the end of a long workspace path visible in the inspector', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit',
    'WebKit Range geometry ignores RTL overflow offsets; the Chromium measurement remains enforced.',
  );
  await page.setViewportSize({ width: 1200, height: 800 });
  await installRuntimeFixture(page);
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  await page.getByRole('button', { name: "Open Local familiar's familiar card" }).click();
  const value = page.locator('.fr-inspector').getByTitle('/fixture/familiars/0/workspace').first();
  await expect(value).toBeVisible();
  const ends = await value.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text: Text | undefined;
    while (walker.nextNode()) text = walker.currentNode as Text;
    if (!text) throw new Error('The path row has no text.');
    const box = element.getBoundingClientRect();
    const range = document.createRange();
    range.setStart(text, text.length - 1);
    range.setEnd(text, text.length);
    const last = range.getBoundingClientRect();
    return {
      truncated: element.scrollWidth > element.clientWidth,
      endVisible: last.left >= box.left - 0.5 && last.right <= box.right + 0.5,
    };
  });
  // The folder name at the end is what tells paths apart; the start gives way.
  // Measured in Chromium, the suite's engine: WebKit's range geometry ignores
  // the right-to-left overflow shift, so a WebKit run of this check misreads.
  expect(ends).toEqual({ truncated: true, endVisible: true });
});

test('names the native window after the familiar being shown', async ({ page }) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  await expect(page).toHaveTitle('Local familiar — Coven Chat');
  await expect(page.locator('html')).toHaveAttribute(
    'data-native-title',
    'Local familiar — Coven Chat',
  );
});

test('attaches a text file dropped onto the conversation', async ({ page }) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toBeEnabled();
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['dropped notes'], 'dropped.md', { type: 'text/markdown' }));
    return data;
  });
  const thread = page.locator('main.fr-thread');
  await thread.dispatchEvent('dragenter', { dataTransfer: transfer });
  await expect(page.getByText('Drop text or code files to attach them')).toBeVisible();
  await thread.dispatchEvent('drop', { dataTransfer: transfer });
  await expect(page.getByText('dropped.md')).toBeVisible();
  await expect(page.getByText('Drop text or code files to attach them')).toHaveCount(0);
  expect(page.url()).not.toContain('dropped.md');
});

test('keeps the transcript and composer in their tracks with the screen and find panels open', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 640 });
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  // At this width the details panel is a drawer: open the Screen tab, then
  // put the drawer away. The viewer stays mounted with its connection.
  await openScreenTab(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-inspector', 'closed');
  await expect(page.locator('#coven-screen-viewer')).toBeAttached();
  await page.getByRole('log', { name: 'Messages' }).focus();
  await page.keyboard.press('Control+f');
  await expect(page.getByRole('searchbox', { name: 'Find in conversation' })).toBeVisible();
  await expect(composer).toBeInViewport();
  const transcript = await page.getByRole('log', { name: 'Messages' }).boundingBox();
  const input = await composer.boundingBox();
  expect(transcript?.height ?? 0).toBeGreaterThan(40);
  // The composer sits below the transcript, inside the window.
  expect((input?.y ?? 0) + (input?.height ?? 0)).toBeLessThanOrEqual(640);
  expect(input?.y ?? 0).toBeGreaterThan((transcript?.y ?? 0) + (transcript?.height ?? 0) - 1);
});

for (const colorScheme of ['dark', 'light'] as const) {
  test(`keeps every visible text at WCAG AA contrast (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await installRuntimeFixture(page);
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await expect(composer).toBeEnabled();
    // A real exchange, so the message and reply controls are on the page.
    await composer.fill('hello');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Copy message' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy reply' })).toBeVisible();
    await parkPointer(page);
    expect(await contrastFailures(page)).toEqual([]);
    await page.locator('.familiar-portrait--overview').hover();
    await expect(page.locator('.familiar-portrait--overview .familiar-portrait-panel')).toHaveCSS(
      'opacity',
      '1',
    );
    expect(await contrastFailures(page)).toEqual([]);
  });
}

for (const colorScheme of ['dark', 'light'] as const) {
  test(`keeps overlays and hover states at WCAG AA contrast (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await installRuntimeFixture(page);
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await expect(composer).toBeEnabled();
    await composer.fill('hello');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Copy reply' })).toBeVisible();
    await expect(composer).toBeEnabled();
    const found: string[] = [];
    const measure = async (state: string) => {
      for (const failure of await contrastFailures(page)) found.push(`${state}: ${failure}`);
    };

    // The row's name carries its state, such as "(responding)" while the run settles (#808).
    await page
      .getByRole('button', { name: /^Local familiar( \(|$)/ })
      .locator('.coven-agent-face')
      .hover();
    await measure('hovered sidebar row');
    await parkPointer(page);

    await page.getByRole('log', { name: 'Messages' }).focus();
    await page.keyboard.press('Control+f');
    const find = page.getByRole('searchbox', { name: 'Find in conversation' });
    await find.fill('hello');
    await expect(find).toBeVisible();
    await measure('find bar');
    await page.keyboard.press('Escape');

    await openScreenTab(page);
    await measure('screen viewer');
    await page
      .getByRole('complementary', { name: 'Familiar inspector' })
      .getByRole('button', { name: 'Overview', exact: true })
      .click();

    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['x'], 'a.md', { type: 'text/markdown' }));
      return data;
    });
    await page.locator('main.fr-thread').dispatchEvent('dragenter', { dataTransfer: transfer });
    await expect(page.locator('.coven-drop-zone')).toBeVisible();
    await measure('drop overlay');

    expect(found).toEqual([]);
  });
}

test('puts a permission request first in a narrow window, and typing finds the field', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page, true, undefined, 1, undefined, false, true, [
    {
      id: 'request-narrow',
      familiarId: 'fixture-familiar',
      summary: 'Create notes.md in the project folder and add the agenda from this chat.',
      reason: 'The read-only turn could not write the file, and the agenda needs saving now.',
      requestedAt: Date.now(),
      expiresAt: Date.now() + 3_600_000,
    },
  ]);
  await page.goto('/');
  // The card and the composer don't both fit here, so the answer comes first.
  for (const name of ['Allow once', 'Decline']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await page.keyboard.type('x');
  await expect(composer).toHaveValue('x');
  await expect(composer).toBeFocused();
  await expect(composer).toBeInViewport({ ratio: 1 });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await send.scrollIntoViewIfNeeded();
  await expect(send).toBeInViewport({ ratio: 1 });
});

test('keeps the access word whole beside a long familiar name in a narrow window', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 520 });
  const name = 'Astra the Remarkably Long Named Familiar of the Northern Reach';
  await page.addInitScript((familiar) => {
    window.__fixtureFamiliarName = familiar;
  }, name);
  await installRuntimeFixture(page);
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: `Message ${name}` })).toBeEnabled();
  const access = page.locator('[data-access="full"]');
  await expect(access).toContainText('Full access');
  const fit = await access.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const row = element.parentElement?.getBoundingClientRect();
    return {
      clipped: element.scrollWidth > element.clientWidth + 1,
      insideRow: Boolean(row && box.left >= row.left - 1 && box.right <= row.right + 1),
    };
  });
  expect(fit).toEqual({ clipped: false, insideRow: true });
});

test('keeps a long composer placeholder on one line in a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 520 });
  const name = 'Astra the Remarkably Long Named Familiar of the Northern Reach';
  await page.addInitScript((familiar) => {
    window.__fixtureFamiliarName = familiar;
  }, name);
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: `Message ${name}` });
  await expect(composer).toBeEnabled();
  const field = await composer.evaluate((element) => {
    const textarea = element as HTMLTextAreaElement;
    const placeholder = getComputedStyle(textarea, '::placeholder');
    const probe = document.createElement('span');
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${getComputedStyle(textarea).font}`;
    probe.textContent = textarea.placeholder;
    document.body.append(probe);
    const textWidth = probe.getBoundingClientRect().width;
    probe.remove();
    return {
      placeholder: textarea.placeholder,
      textWidth,
      fieldWidth: textarea.clientWidth,
      height: textarea.clientHeight,
      lineHeight: Number.parseFloat(getComputedStyle(textarea).lineHeight),
      whiteSpace: placeholder.whiteSpace,
      overflow: placeholder.overflow,
    };
  });
  // The case this guards: a placeholder wider than the one-line field.
  expect(field.placeholder).toContain(name);
  expect(field.textWidth).toBeGreaterThan(field.fieldWidth);
  // The field stays one line tall, and the placeholder does not wrap into it.
  expect(field.height).toBeLessThan(field.lineHeight * 2);
  // No wrap and no spill. Chromium ignores text-overflow on textarea
  // placeholders and cuts at the edge; WebKit, the macOS webview, adds an
  // ellipsis. Both keep it to one line.
  expect(field).toMatchObject({ whiteSpace: 'nowrap', overflow: 'hidden' });
});

test('typing anywhere starts a message with that very letter', async ({ page }) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await page.getByRole('log', { name: 'Messages' }).focus();
  await page.keyboard.type('hey');
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue('hey');
  // A modifier chord and a field that already has focus are left alone.
  await page.getByRole('searchbox').focus();
  await page.keyboard.type('x');
  await expect(page.getByRole('searchbox')).toHaveValue('x');
  await expect(composer).toHaveValue('hey');
});

test('quotes a selected passage into the draft from the pointer or the keyboard, never sending it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 720 });
  await installRuntimeFixture(page, true, 'The plan has three steps.\n\nFirst, read the source.');
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('What is the plan?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('First, read the source.')).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await expect(composer).toHaveValue('');
  const sends = () =>
    page.evaluate(
      () => window.__covenFixture.calls.filter((call) => call === 'coven_runtime_send').length,
    );
  expect(await sends()).toBe(1);

  // Drag across "three steps" in the reply, as a reader would.
  const words = await page.evaluate(() => {
    const walker = document.createTreeWalker(
      document.querySelector('.fr-bubble--familiar') ?? document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf('three steps') ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 'three steps'.length);
      const box = range.getBoundingClientRect();
      return { left: box.left, right: box.right, y: box.top + box.height / 2 };
    }
    throw new Error('The reply text is missing.');
  });
  await page.mouse.move(words.left + 1, words.y);
  await page.mouse.down();
  await page.mouse.move(words.right - 1, words.y, { steps: 5 });
  await page.mouse.up();
  const quote = page.getByRole('button', { name: 'Quote selection' });
  await expect(quote).toBeVisible();
  await expect(page.getByText("from Local familiar's reply")).toBeVisible();
  for (const control of [quote, page.getByRole('button', { name: 'Dismiss quote' })]) {
    const box = await control.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(24);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(24);
  }
  // At this width the inspector folds away, so fewer texts are on screen to measure.
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await contrastFailures(page, { minimum: 10 })).toEqual([]);
  }
  await quote.click();
  await expect(composer).toHaveValue('> three steps\n\n');
  await expect(composer).toBeFocused();
  expect(await composer.evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(
    '> three steps\n\n'.length,
  );
  await expect(quote).toHaveCount(0);

  // The reader adds a word, then quotes both paragraphs from the keyboard.
  await page.keyboard.type('Why?');
  await page.evaluate(() => {
    const paragraphs = document.querySelectorAll('.fr-bubble--familiar p');
    const range = document.createRange();
    range.setStart(paragraphs[0] as Node, 0);
    range.setEnd(paragraphs[1] as Node, 1);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  });
  await expect(quote).toBeVisible();
  // The action follows the conversation in the tab order.
  await page.getByRole('button', { name: 'Copy reply' }).focus();
  await tabThroughControls(page);
  await expect(quote).toBeFocused();
  // Enter quotes; holding it repeats into the composer, which must not send.
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(
    '> three steps\n\nWhy?\n\n> The plan has three steps.\n>\n> First, read the source.\n\n',
  );
  expect(await sends()).toBe(1);

  // Escape dismisses the action and hands the keyboard back to the conversation.
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('.fr-bubble--user') as Node);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  });
  await expect(page.getByText('from your message')).toBeVisible();
  await page.getByRole('button', { name: 'Copy reply' }).focus();
  await tabThroughControls(page);
  await page.keyboard.press('Escape');
  await expect(quote).toHaveCount(0);
  await expect(page.getByRole('log', { name: 'Messages' })).toBeFocused();
  // Cmd/Ctrl+F still opens find.
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.getByRole('searchbox', { name: 'Find in conversation' })).toBeFocused();

  // Nothing the reader selected or quoted reaches browser storage; the fixture's
  // own record of the fake runtime is not the app's.
  const stored = await page.evaluate(() =>
    JSON.stringify(
      [localStorage, sessionStorage].flatMap((storage) =>
        Object.keys(storage)
          .filter((key) => key !== 'coven-browser-fixture')
          .map((key) => storage.getItem(key)),
      ),
    ),
  );
  expect(stored).not.toContain('three steps');
  expect(stored).not.toContain('Why?');
  expect(await sends()).toBe(1);
});

test('sends actual attachment bytes and retains them after cancellation', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 600 });
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach file', exact: true }).click();
  await (await chooser).setFiles({
    name: 'context.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('Actual context bytes.'),
  });
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  expect(await page.evaluate(() => window.__covenFixture.inputs?.[0])).toMatchObject({
    prompt: '',
    attachments: [{ name: 'context.md', bytes: Array.from(Buffer.from('Actual context bytes.')) }],
  });
  await page.getByRole('button', { name: 'Stop run', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('You stopped this run.');
  await expect(page.getByRole('region', { name: 'Message composer' })).toContainText('context.md');
  await expect(page.getByRole('region', { name: 'Message composer' })).toContainText('21 bytes');
  await page.getByRole('button', { name: 'Remove context.md' }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(600);
});

test('streams and reloads CLI chat without any Cave or pairing invocation', async ({ page }) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('A bounded chat request');
  await page.getByLabel('Select text attachments').setInputFiles({
    name: 'retained.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('Durable attachment bytes.'),
  });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(composer).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Remove retained.md' })).toHaveCount(0);
  expect(await page.evaluate(() => window.__covenFixture.inputs?.[0])).toMatchObject({
    attachments: [
      {
        name: 'retained.md',
        bytes: Array.from(Buffer.from('Durable attachment bytes.')),
      },
    ],
  });
  await expect(
    page.getByText('Streamed through the Coven boundary.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(page.getByRole('button', { name: 'Local familiar', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(composer).toHaveValue('');
  await page.reload();
  await expect(composer).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Local familiar', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(page.getByText('A bounded chat request', { exact: true })).toBeVisible();
  const files = page.getByRole('list', { name: 'Message attachments' });
  await expect(files).toContainText('retained.md');
  await expect(files).toContainText('25 bytes');
  await expect(page.getByText('Streamed through the Coven boundary.', { exact: true })).toHaveCount(
    1,
  );
  const commands = await page.evaluate(() => window.__covenFixture.calls);
  expect(commands).toContain('coven_runtime_read');
  expect(
    commands.every(
      (command) =>
        command.startsWith('coven_runtime_') ||
        command === 'setup_check' ||
        observationCommands.includes(command),
    ),
  ).toBe(true);
  expect(commands.some((command) => /cave|import|pair/.test(command))).toBe(false);
});

test('resumes one durable head per familiar and isolates drafts when switching', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRuntimeFixture(page, true, undefined, 2);
  await page.goto('/');
  const first = page.getByRole('textbox', { name: 'Message Local familiar' });
  const second = page.getByRole('textbox', { name: 'Message Familiar 1' });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  for (const prompt of ['First request', 'Second request']) {
    await first.fill(prompt);
    await send.click();
    await expect(page.getByRole('button', { name: 'Stop run' })).toBeVisible();
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(first).toHaveValue('');
  }
  await first.fill('Unsent first familiar draft');
  await page
    .getByRole('button', { name: 'Familiar 1', exact: true })
    .locator('.coven-agent-face')
    .click();
  await expect(second).toHaveValue('');
  await expect(page.getByText('First request', { exact: true })).toHaveCount(0);
  await second.fill('Other familiar request');
  await send.click();
  await expect(page.getByRole('button', { name: 'Stop run' })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(second).toHaveValue('');
  await second.fill('Unsent second familiar draft');
  await page
    .getByRole('button', { name: 'Local familiar (unsent draft)', exact: true })
    .locator('.coven-agent-face')
    .click();
  await expect(first).toHaveValue('Unsent first familiar draft');
  await expect(page.getByText('First request', { exact: true })).toBeVisible();
  await expect(page.getByText('Second request', { exact: true })).toBeVisible();
  await expect(page.getByText('Other familiar request', { exact: true })).toHaveCount(0);
  await first.fill('Third request on original head');
  await send.click();
  await expect(page.getByRole('button', { name: 'Stop run' })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(first).toHaveValue('');
  // The row says it holds an unsent draft before it is opened (#808).
  await page
    .getByRole('button', { name: 'Familiar 1 (unsent draft)', exact: true })
    .locator('.coven-agent-face')
    .click();
  await expect(second).toHaveValue('Unsent second familiar draft');
  await page.reload();
  await expect(second).toBeEnabled();
  // Drafts are conversation content: they live in memory only and never reach
  // browser storage, so a reload keeps the selected familiar but not the text.
  await expect(second).toHaveValue('');
  const stored = await page.evaluate(
    () => localStorage.getItem('opencoven.chat.navigation.v1') ?? '',
  );
  expect(stored).not.toContain('Unsent');
  await expect(page.getByText('Other familiar request', { exact: true })).toBeVisible();
  await page
    .getByRole('button', { name: 'Local familiar', exact: true })
    .locator('.coven-agent-face')
    .click();
  await expect(page.getByText('Third request on original head', { exact: true })).toBeVisible();
  const inputs = await page.evaluate(() => window.__covenFixture.inputs);
  expect(inputs).toHaveLength(4);
  expect(inputs?.[0]).toMatchObject({ familiarId: 'fixture-familiar', prompt: 'First request' });
  expect(inputs?.[0]).not.toHaveProperty('sessionId');
  expect(inputs?.[1]).toMatchObject({
    familiarId: 'fixture-familiar',
    sessionId: 'head-fixture-familiar',
  });
  expect(inputs?.[2]).toMatchObject({
    familiarId: 'fixture-familiar-1',
    prompt: 'Other familiar request',
  });
  expect(inputs?.[2]).not.toHaveProperty('sessionId');
  expect(inputs?.[3]).toMatchObject({
    familiarId: 'fixture-familiar',
    sessionId: 'head-fixture-familiar',
  });
  expect(
    await page.evaluate(() =>
      Object.keys(JSON.parse(localStorage.getItem('coven-browser-fixture') ?? '{}').heads),
    ),
  ).toHaveLength(2);
  await expect(page.locator('.coven-agent-row')).toHaveCount(2);
  await expect(
    page.getByRole('button', { name: /import.*cave|switch familiar|new chat/i }),
  ).toHaveCount(0);
  await expect(page.getByRole('combobox')).toHaveCount(0);
  expect(
    (await page.evaluate(() => window.__covenFixture.calls)).some((command) =>
      /cave|import|pair/.test(command),
    ),
  ).toBe(false);
  await page.getByLabel('Select text attachments').setInputFiles({
    name: 'project-context.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('Project context for the next familiar message.'),
  });
  await expect(page.getByRole('button', { name: 'Remove project-context.md' })).toBeVisible();
  await expect(send).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('canonical-familiar-ui.png') });
});

test('cancellation retains the submitted draft instead of pretending success', async ({ page }) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('Keep this draft after cancellation');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Stop run', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('You stopped this run.');
  await expect(composer).toHaveValue('Keep this draft after cancellation');
  expect(await page.evaluate(() => window.__covenFixture.calls)).toContain('coven_runtime_cancel');
});

test('resumes only the saved researcher with the selected model-round limit and preserves the draft', async ({
  page,
}) => {
  const recoveryId = 'a'.repeat(64);
  await installRuntimeFixture(page, true, undefined, 1, [
    {
      type: 'system',
      source: 'chat-recovery',
      subtype: 'progress',
      interruptionKind: 'research',
      recoverableTasks: [{ id: recoveryId, name: 'Reading order' }],
    },
  ]);
  await page.addInitScript(() => {
    localStorage.setItem('opencoven.chat.preferences.v1', JSON.stringify({ maxTurns: 1 }));
  });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Original research');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  const resume = page.getByRole('button', { name: 'Resume Reading order', exact: true });
  await expect(resume).toBeEnabled();
  await composer.fill('Unsent follow-up');
  await resume.click();
  await expect
    .poll(() => page.evaluate(() => window.__covenFixture.inputs))
    .toMatchObject([
      { maxTurns: 1 },
      {
        recoveryId,
        sessionId: 'head-fixture-familiar',
        familiarId: 'fixture-familiar',
        prompt: 'Resume unfinished research: Reading order',
        maxTurns: 1,
      },
    ]);
  await expect(composer).toHaveValue('Unsent follow-up');
});

test('keeps focus in the composer through the read that follows a run', async ({ page }) => {
  await page.addInitScript(() => {
    window.__fixtureReadDelayMs = 700;
  });
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  const stop = page.getByRole('button', { name: 'Stop run', exact: true });

  // Stopped with Escape from the field, in a chat with no reply yet.
  await composer.fill('Stop me');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(stop).toBeVisible();
  await composer.focus();
  await page.keyboard.press('Escape');
  await expect(stop).toHaveCount(0);
  await expect(composer).toBeEnabled();
  await expect(composer).toBeFocused();

  // A run that ends by itself, with someone typing in the field as it does.
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(stop).toBeVisible();
  await composer.focus();
  await page.keyboard.type('next');
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(stop).toHaveCount(0);
  await expect(composer).toBeEnabled();
  await expect(composer).toBeFocused();
  await page.keyboard.type(' question');
  await expect(composer).toHaveValue(/next question$/);
});

test('Escape stops a run from the page and the composer, but not from a dialog', async ({
  page,
}) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  const stop = page.getByRole('button', { name: 'Stop run', exact: true });
  const cancels = async () =>
    (await page.evaluate(() => window.__covenFixture.calls)).filter(
      (call) => call === 'coven_runtime_cancel',
    ).length;
  await expect(composer).toBeEnabled();
  await composer.fill('Stop me from the page');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(stop).toHaveText('esc · stop');
  await expect(stop).toHaveAttribute('aria-keyshortcuts', 'Escape');
  await expect(composer).toHaveAttribute('placeholder', /send when the reply ends · esc to stop/);

  // A dialog takes Escape for itself; the run goes on.
  await page.getByRole('button', { name: 'Open settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
  await expect(stop).toBeVisible();
  expect(await cancels()).toBe(0);

  // Nothing editable has focus: Escape stops the run.
  await page.getByRole('log', { name: 'Messages' }).focus();
  await page.keyboard.press('Escape');
  await expect(stop).toHaveCount(0);
  expect(await cancels()).toBe(1);
  await expect(composer).toHaveValue('Stop me from the page');

  // In the composer, Escape stops the run too.
  await composer.fill('Stop me from the composer');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(stop).toBeVisible();
  await composer.focus();
  await page.keyboard.press('Escape');
  await expect(stop).toHaveCount(0);
  expect(await cancels()).toBe(2);
  await expect(composer).toHaveValue('Stop me from the composer');
  // The field was turned off while the run stopped; focus comes back to it.
  await expect(composer).toBeFocused();

  // The same goes for the Stop control itself, reached from the keyboard.
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(stop).toBeVisible();
  await stop.focus();
  await page.keyboard.press('Enter');
  await expect(stop).toHaveCount(0);
  expect(await cancels()).toBe(3);
  await expect(composer).toBeFocused();
});

for (const colorScheme of ['dark', 'light'] as const) {
  test(`says Full access during a run and between runs (${colorScheme})`, async ({ page }) => {
    // Chats run with full access (#576). The turn stays open on its thinking dots, which
    // would never let the contrast read settle, so motion is off.
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1600, height: 900 });
    await installRuntimeFixture(page);
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    const details = page
      .getByRole('region', { name: 'Message composer' })
      .getByRole('group', { name: 'Chat details' });
    await expect(composer).toBeEnabled();
    await expect(details).toContainText('Local familiar · Full access');
    await composer.fill('Keep this turn open');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const stop = page.getByRole('button', { name: 'Stop run', exact: true });
    await expect(stop).toBeVisible();
    await expect(details).toContainText('Local familiar · Full access');
    await parkPointer(page);
    // Retried: with motion off nothing tells the helper the first paint has settled, and a
    // backdrop caught mid-repaint reads every text at about 1:1. A real failure still fails.
    await expect.poll(() => contrastFailures(page), { timeout: 15_000 }).toEqual([]);
    await page.getByRole('log', { name: 'Messages' }).focus();
    await page.keyboard.press('Escape');
    await expect(stop).toHaveCount(0);
    await expect(details).toContainText('Local familiar · Full access');
    await expect(details).not.toContainText(/Read only|Full permission/);
  });

  test(`lays the composer out as field, toolbar and details (${colorScheme})`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 1600, height: 900 });
    await installRuntimeFixture(page);
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await expect(composer).toBeEnabled();
    const frame = page.getByRole('region', { name: 'Message composer' });
    const details = frame.getByRole('group', { name: 'Chat details' });
    await expect(details).toContainText('Local familiar · Full access');
    await expect(details).toContainText('Coven Code');
    await expect(details).toContainText('Engine default');
    await expect(details).toContainText('Familiar workspace: /fixture/familiars/0/workspace');
    const field = await composer.boundingBox();
    const send = await page.getByRole('button', { name: 'Send', exact: true }).boundingBox();
    const context = await page
      .getByRole('button', { name: 'Add context', exact: true })
      .boundingBox();
    const row = await details.boundingBox();
    // The field first, the toolbar under it, then the details row.
    expect((send?.y ?? 0) + 1).toBeGreaterThan((field?.y ?? 0) + (field?.height ?? 0));
    expect(
      Math.abs(
        (send?.y ?? 0) + (send?.height ?? 0) / 2 - ((context?.y ?? 0) + (context?.height ?? 0) / 2),
      ),
    ).toBeLessThan(2);
    expect((row?.y ?? 0) + 1).toBeGreaterThan((send?.y ?? 0) + (send?.height ?? 0));
    await parkPointer(page);
    await page.locator('.fr-composer-inner').screenshot({
      path: testInfo.outputPath(`composer-idle-${colorScheme}.png`),
      animations: 'disabled',
    });

    await composer.fill('Show me the running composer');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
    await parkPointer(page);
    expect(await contrastFailures(page)).toEqual([]);
    await page.locator('.fr-composer-inner').screenshot({
      path: testInfo.outputPath(`composer-running-${colorScheme}.png`),
      animations: 'disabled',
    });

    // At the narrowest window the row wraps or cuts; the page never scrolls sideways.
    await page.setViewportSize({ width: 480, height: 520 });
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(await frame.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.locator('.fr-composer-inner').screenshot({
      path: testInfo.outputPath(`composer-running-narrow-${colorScheme}.png`),
      animations: 'disabled',
    });
    await page.evaluate(() => window.__covenFixture.finish?.());
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);

    // A file card and the byte-limit warning fit the narrow box too.
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['notes'], 'notes.md', { type: 'text/markdown' }));
      return data;
    });
    await page.locator('main.fr-thread').dispatchEvent('drop', { dataTransfer: transfer });
    await expect(frame.getByText('notes.md')).toBeVisible();
    await composer.fill('x'.repeat(32_769));
    await expect(frame.getByText(/Message is 32,769 bytes/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(await frame.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.locator('.fr-composer-inner').screenshot({
      path: testInfo.outputPath(`composer-draft-narrow-${colorScheme}.png`),
      animations: 'disabled',
    });
  });
}

test('names each familiar row by what it shows: responding, an unsent draft, or both (#808)', async ({
  page,
}) => {
  await installRuntimeFixture(page, true, undefined, 3);
  await page.goto('/');
  const local = page.getByRole('textbox', { name: 'Message Local familiar' });
  await local.fill('Look at the failing build');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Local familiar (responding)', exact: true }),
  ).toBeVisible();
  await local.fill('and the docs');
  await page
    .getByRole('button', { name: 'Familiar 1', exact: true })
    .locator('.coven-agent-face')
    .click();
  await page.getByRole('textbox', { name: 'Message Familiar 1' }).fill('ask about the release');
  await page
    .getByRole('button', { name: 'Familiar 2', exact: true })
    .locator('.coven-agent-face')
    .click();

  const both = page.getByRole('button', {
    name: 'Local familiar (responding, unsent draft)',
    exact: true,
  });
  await expect(both).toBeVisible();
  await expect(both).toHaveAccessibleDescription('and the docs');
  const draft = page.getByRole('button', { name: 'Familiar 1 (unsent draft)', exact: true });
  await expect(draft).toHaveAccessibleDescription('ask about the release');
  await expect(
    page.getByRole('button', { name: 'Familiar 2', exact: true }),
  ).toHaveAccessibleDescription('Start a conversation');

  // Once the run ends elsewhere, the marker replaces "responding" and the draft stays.
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(
    page.getByRole('button', { name: 'Local familiar (new reply, unsent draft)', exact: true }),
  ).toBeVisible();
});

test('keeps cancellation available after switching to another familiar', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 390 });
  await installRuntimeFixture(page, true, undefined, 2);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Keep the running familiar draft');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
  await page
    .getByRole('button', { name: 'Familiar 1', exact: true })
    .locator('.coven-agent-face')
    .click();
  await expect(page.getByRole('textbox', { name: 'Message Familiar 1' })).toHaveValue('');
  await page.getByRole('button', { name: 'Stop run', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Local familiar (unsent draft)', exact: true })
    .locator('.coven-agent-face')
    .click();
  await expect(composer).toHaveValue('Keep the running familiar draft');
  await expect(page.getByRole('alert')).toContainText('You stopped this run.');
  expect(await page.evaluate(() => window.__covenFixture.calls)).toContain('coven_runtime_cancel');
  expect(
    await page.evaluate(() => ({
      height: document.documentElement.scrollHeight,
      x: window.scrollX,
      y: window.scrollY,
    })),
  ).toEqual({ height: 390, x: 0, y: 0 });
});

// The empty transcript is the surface that told a reader to "select a familiar"
// under a "Chat with Astra" heading, on top of a live run. Each state below is
// reached through the real app: driving ChatLayout with synthetic props once
// "verified" a combination (`ready` without a selection) that cannot occur.
test.describe('empty transcript states', () => {
  test('names the missing runtime rather than a familiar choice', async ({ page }) => {
    await installRuntimeFixture(page, false, undefined, 1, undefined, false, true);
    await page.goto('/');
    await expect(
      page.getByText('Connect to your local Coven CLI to see real conversations here.'),
    ).toBeVisible();
    // Top bar, transcript and inspector must agree. Each of these used to read
    // "Coven" -- a portrait and a name for a familiar that does not exist.
    await expect(page.locator('.fr-thread-empty-title')).toHaveText('Coven isn’t connected');
    await expect(page.getByRole('button', { name: 'No familiar selected' })).toBeDisabled();
    await expect(page.locator('.fr-inspector-kind')).toHaveText('No familiar selected');
    await expect(page.locator('.fr-inspector-name')).toHaveText('Coven CLI');
    await expect(page.locator('.fr-thread-empty img')).toHaveCount(0);
    // Transcript and composer must blame the same obstacle.
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveAttribute(
      'placeholder',
      'Connect to your local Coven CLI to send a message.',
    );
  });

  test('keeps Check again whole above the composer in the smallest window', async ({ page }) => {
    await page.setViewportSize({ width: 480, height: 520 });
    await installRuntimeFixture(page, false, undefined, 1, undefined, false, true);
    await page.goto('/');
    const again = page.getByRole('main').getByRole('button', { name: 'Check again' });
    await expect(again).toBeVisible();
    const button = await again.boundingBox();
    const composer = await page.locator('.fr-composer-wrap').boundingBox();
    expect(button && composer && button.y + button.height <= composer.y).toBe(true);
  });

  test('asks for a selection when the runtime is healthy and nothing is chosen', async ({
    page,
  }) => {
    await installRuntimeFixture(page, true, 'unused', 0);
    await page.goto('/');
    // With no familiars at all there is nothing to select, so the copy says
    // to configure one rather than pointing at an empty list.
    await expect(
      page.getByText(
        'No familiars are configured in Coven yet. Reopen Chat to create one in setup, or create one in Coven and choose Check for familiars.',
      ),
    ).toBeVisible();
    await expect(page.getByText(/Select a familiar from the sidebar/)).toHaveCount(0);
    // The regression this guards: `ready` is false here because nothing is
    // selected, so keying the copy on it claimed a healthy CLI was unreachable.
    await expect(page.getByText(/Connect to your local Coven CLI/)).toHaveCount(0);
  });

  test('keeps the inspector header on one line with no familiar to portray', async ({ page }) => {
    await installRuntimeFixture(page, true, 'unused', 0);
    await page.goto('/');
    const name = page.locator('.fr-inspector-name');
    await expect(name).toBeVisible();
    // .fr-inspector-head is a 22px/1fr/auto grid. Dropping the avatar without
    // keeping its slot pushed this text into 22px, wrapping it over the close
    // icon -- a break every unit test passed straight through.
    const box = await name.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.height).toBeLessThan(24);
  });

  test('greets a selected familiar without contradicting its own heading', async ({ page }) => {
    await installRuntimeFixture(page);
    await page.goto('/');
    await expect(page.getByText('Chat with Local familiar')).toBeVisible();
    await expect(page.getByText(/start of your conversation with Local familiar/)).toBeVisible();
    await expect(page.getByText(/Select a familiar/)).toHaveCount(0);
  });

  test('never shows the empty state beside a running indicator', async ({ page }) => {
    await installRuntimeFixture(page);
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await expect(composer).toBeEnabled();
    await composer.fill('Start a run');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
    await expect(page.locator('.fr-thread-empty')).toHaveCount(0);
    await page.evaluate(() => window.__covenFixture.finish?.());
  });
});

test('a new install opens on first-run setup, which names each missing step', async ({ page }) => {
  await installRuntimeFixture(page, false);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Set up Coven Chat' })).toBeVisible();
  const coven = page.getByRole('region', { name: 'Coven' });
  await expect(coven.getByRole('button', { name: 'Install Coven' })).toBeEnabled();
  // The terminal route stays one click away for people who prefer it.
  const terminal = coven.getByRole('button', { name: 'Install it in a terminal instead' });
  await expect(terminal).toHaveAttribute('type', 'button');
  await expect(terminal).toHaveAttribute('aria-expanded', 'false');
  // Real keyboard activation: Enter opens it, Space closes it.
  await terminal.focus();
  await page.keyboard.press('Enter');
  await expect(terminal).toHaveAttribute('aria-expanded', 'true');
  await expect(coven.getByText('npm install -g @opencoven/cli')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(terminal).toHaveAttribute('aria-expanded', 'false');
  await expect(coven.getByText('npm install -g @opencoven/cli')).toBeHidden();
  await terminal.click();
  await expect(coven.getByText('npm install -g @opencoven/cli')).toBeVisible();
  await expect(coven.getByRole('button', { name: 'Copy command' })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Coven engine' }).getByText('Install Coven first.'),
  ).toBeVisible();
  // Not its turn yet. Claude Code's installer waits, since ChatGPT may need no terminal.
  const signIn = page.getByRole('region', { name: 'Model sign-in' });
  await expect(
    signIn.getByText('Sign in with Claude or ChatGPT once the engine is ready.'),
  ).toBeVisible();
  await expect(signIn.getByText(/install\.sh/)).toHaveCount(0);
  // Without Coven there is nothing to continue to, and the chat is not mounted.
  await expect(page.getByRole('button', { name: 'Continue to Chat' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0);
  expect(
    (await page.evaluate(() => window.__covenFixture.calls)).filter(
      (command) => !observationCommands.includes(command),
    ),
  ).toEqual(['setup_check']);
});

test('Install Coven installs Coven and then its engine from the setup screen', async ({ page }) => {
  await installRuntimeFixture(page, false);
  await page.goto('/');
  await page.getByRole('button', { name: 'Install Coven' }).click();
  const coven = page.getByRole('region', { name: 'Coven' });
  const engine = page.getByRole('region', { name: 'Coven engine' });
  await expect(coven.getByText('Installed: fixture.')).toBeVisible();
  await expect(engine.getByText('Installed.')).toBeVisible();
  // Both required steps are done, so the chat is one click away.
  await expect(page.getByRole('button', { name: 'Continue to Chat' })).toBeVisible();
  const calls = (await page.evaluate(() => window.__covenFixture.calls)).filter(
    (command) => !observationCommands.includes(command),
  );
  expect(calls.filter((command) => command === 'setup_run')).toHaveLength(2);
  expect(calls).not.toContain('coven_runtime_send');
});

test('first-run setup scrolls when it is taller than the window, and is centred when it is not (#826)', async ({
  page,
}) => {
  await installRuntimeFixture(page, false);
  // The app's minimum window. The window itself never scrolls, so setup must.
  await page.setViewportSize({ width: 480, height: 520 });
  await page.goto('/');
  const heading = page.getByRole('heading', { name: 'Set up Coven Chat' });
  const check = page.getByRole('button', { name: 'Check again' });
  // A card taller than the window starts at its top, not above it.
  await expect(heading).toBeInViewport();
  await expect(check).not.toBeInViewport();
  await page.mouse.move(240, 260);
  await page.mouse.wheel(0, 3000);
  await expect(check).toBeInViewport();
  const checks = async () =>
    (await page.evaluate(() => window.__covenFixture.calls)).filter(
      (call) => call === 'setup_check',
    ).length;
  const before = await checks();
  await check.click();
  await expect.poll(checks).toBeGreaterThan(before);

  // With room to spare, the card sits in the middle.
  await page.setViewportSize({ width: 1280, height: 1400 });
  const card = await page.locator('.coven-onboarding-card').boundingBox();
  if (!card) throw new Error('no card');
  expect(card.y).toBeGreaterThan(32);
  expect(Math.abs(card.y - (1400 - card.y - card.height))).toBeLessThanOrEqual(1);
});

test('setup disclosures line their text up with the label, and the setup copy button ends the status line', async ({
  page,
}) => {
  const box = async (locator: Locator) => {
    const found = await locator.boundingBox();
    if (!found) throw new Error('no box');
    return found;
  };
  await installRuntimeFixture(page, false, undefined, 1, undefined, false, true);
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Coven setup required' });
  // The setup card below says what to do, so the raw text starts folded (#799).
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click();
  // The chevron turns as it opens; measure it once it is still.
  await trigger.evaluate((node) =>
    Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  );
  const label = await box(trigger.locator('.fr-disclosure-label'));
  const chevron = await box(trigger.locator('.fr-disclosure-chevron'));
  const status = await box(page.locator('.coven-connection output.coven-status'));
  const copy = await box(page.getByRole('button', { name: 'Copy setup details' }));
  // The status text starts where the label does.
  expect(Math.abs(status.x - label.x)).toBeLessThanOrEqual(0.5);
  // The copy button shares the status line and ends where the chevron does.
  expect(copy.y).toBeLessThan(status.y + status.height);
  expect(copy.y + copy.height).toBeGreaterThan(status.y);
  expect(copy.x).toBeGreaterThanOrEqual(status.x + status.width);
  expect(Math.abs(copy.x + copy.width - (chevron.x + chevron.width))).toBeLessThanOrEqual(0.5);

  // First-run setup's terminal routes use the same disclosure and line up the same way.
  const setup = await page.context().newPage();
  await installRuntimeFixture(setup, false);
  await setup.goto('/');
  const coven = setup.getByRole('region', { name: 'Coven' });
  const terminal = coven.getByRole('button', { name: 'Install it in a terminal instead' });
  await terminal.click();
  const body = await box(coven.getByText('This way needs Node.js.'));
  const terminalLabel = await box(terminal.locator('.fr-disclosure-label'));
  expect(Math.abs(body.x - terminalLabel.x)).toBeLessThanOrEqual(0.5);
});

test('the chat still names the missing CLI when Coven goes away after setup', async ({ page }) => {
  await installRuntimeFixture(page, false, undefined, 1, undefined, false, true);
  await page.goto('/');
  await expect(page.locator('.fr-shell')).toBeVisible();
  // Said once, by the card; the raw text is folded above it (#799).
  await expect(page.getByText(/Coven CLI is not installed/)).toBeHidden();
  await expect(page.getByRole('button', { name: 'Check again', exact: true })).toHaveCount(1);
  // The empty transcript names the exact command, with a copy control.
  const step = page.getByRole('region', { name: 'Install the Coven CLI' });
  await expect(step.getByText('npm install -g @opencoven/cli')).toBeVisible();
  await expect(step.getByRole('button', { name: 'Copy command' })).toBeVisible();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(composer).toBeDisabled();
  // The field names the missing runtime, matching the transcript behind it.
  await expect(composer).toHaveAttribute(
    'placeholder',
    'Connect to your local Coven CLI to send a message.',
  );
  expect(
    (await page.evaluate(() => window.__covenFixture.calls)).filter(
      (command) => !observationCommands.includes(command),
    ),
  ).toEqual(['setup_check', 'coven_runtime_status']);
});

test('renders native PNG avatars in the familiar list, conversation, and inspector', async ({
  page,
}) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  for (const selector of [
    '.coven-agent-row img',
    '.fr-thread-empty img',
    '.fr-inspector-head img',
    '.familiar-portrait--overview img',
  ]) {
    const avatar = page.locator(selector);
    await expect(avatar).toBeVisible();
    await expect
      .poll(() =>
        avatar.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0),
      )
      .toBe(true);
  }
});

test('lists familiars as steady rows, and reveals the portrait’s details without moving its name', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRuntimeFixture(page, true, undefined, 2);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await page.getByRole('button', { name: 'Add context', exact: true }).click();
  const search = page.getByRole('combobox', { name: 'Search familiars and workspaces' });
  const first = page.getByRole('option', { name: 'Local familiar fixture-familiar', exact: true });
  await expect(first.locator('img')).toBeVisible();
  await expect(first).toContainText('Design steward');
  await page.screenshot({
    path: testInfo.outputPath('familiar-roster.png'),
    animations: 'disabled',
  });

  await search.press('ArrowDown');
  const second = page.getByRole('option', { name: 'Familiar 1 fixture-familiar-1', exact: true });
  await expect(second).toHaveAttribute('aria-selected', 'true');
  // Rows, one under the other, that never grow or move when chosen.
  const rows = [await first.boundingBox(), await second.boundingBox()];
  expect(rows[1]?.x).toBe(rows[0]?.x);
  expect(rows[1]?.y).toBeGreaterThanOrEqual((rows[0]?.y ?? 0) + (rows[0]?.height ?? 0));
  await second.hover();
  expect([await first.boundingBox(), await second.boundingBox()]).toEqual(rows);
  await search.press('Enter');
  await expect(composer).toHaveValue('@{Familiar 1} (id: "fixture-familiar-1") ');
  await expect(composer).toBeFocused();

  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run' })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await page.getByRole('button', { name: 'Close inspector' }).click();
  await page.getByRole('button', { name: "Show Local familiar's familiar card" }).first().click();
  // On the wide tier the details panel opens under the pointer that opened it.
  await parkPointer(page);
  const overview = page.getByRole('region', { name: 'Overview' });
  const portrait = overview.locator('.familiar-portrait');
  const purpose = overview.getByRole('region', { name: 'Purpose' });
  await expect(portrait.locator('img')).toBeVisible();
  await expect(portrait.locator('.familiar-portrait-name')).toHaveText('Local familiar');
  await expect(purpose).toHaveCSS('opacity', '0');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(purpose).toHaveCSS('transition-property', 'none');
  const before = await portrait.boundingBox();
  await purpose.focus();
  await expect(purpose).toHaveCSS('opacity', '1');
  await expect(purpose).toHaveCSS('transform', 'none');
  await expect(purpose).toContainText('A detailed familiar purpose.');
  expect(await purpose.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
    true,
  );
  expect(await portrait.boundingBox()).toEqual(before);
  await expect(overview.getByRole('button', { name: 'Copy workspace path' })).toBeEnabled();
  await page.screenshot({
    path: testInfo.outputPath('familiar-inspector.png'),
    animations: 'disabled',
  });
});

test.describe('familiar rows on touch', () => {
  test.use({ hasTouch: true, viewport: { width: 420, height: 720 } });

  test('shows details and inserts a reference with one tap', async ({ page }, testInfo) => {
    await installRuntimeFixture(page, true, undefined, 2);
    await page.goto('/');
    await page.getByRole('button', { name: 'Add context', exact: true }).tap();
    const row = page.getByRole('option', { name: 'Familiar 1 fixture-familiar-1', exact: true });
    await expect(row).toContainText('A detailed familiar purpose.');
    await expect(row).toBeInViewport();
    await page.screenshot({
      path: testInfo.outputPath('familiar-roster-touch.png'),
      animations: 'disabled',
    });
    await row.tap();
    await expect(page.getByRole('textbox', { name: 'Message Local familiar' })).toHaveValue(
      '@{Familiar 1} (id: "fixture-familiar-1") ',
    );
  });
});

test('clarifies familiar and project references without changing the recipient', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRuntimeFixture(page, true, undefined, 2);
  await page.goto('/');
  const field = page.getByRole('textbox', { name: 'Message Local familiar' });
  await field.fill('Establish project');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run' })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(field).toHaveValue('');
  await field.fill('Discuss ');
  await page.getByRole('button', { name: 'Add context', exact: true }).click();
  const search = page.getByRole('combobox', { name: 'Search familiars and workspaces' });
  await search.fill('@Familiar 1');
  await search.press('Enter');
  await expect(field).toHaveValue('Discuss @{Familiar 1} (id: "fixture-familiar-1") ');
  await expect(field).toBeFocused();
  await page.getByRole('button', { name: 'Add context', exact: true }).click();
  await search.fill('#workspace');
  await expect(page.getByRole('option')).toHaveCount(3);
  await expect(
    page.getByRole('option', { name: 'workspace /fixture/workspace', exact: true }),
  ).toContainText('Write access');
  await page.screenshot({ path: testInfo.outputPath('context-wide.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 480, height: 600 });
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-tier', 'compact');
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-sidebar', 'closed');
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-inspector', 'closed');
  await expect(search).toBeInViewport();
  await page.screenshot({
    path: testInfo.outputPath('context-compact.png'),
    animations: 'disabled',
  });
  await page.getByRole('option', { name: 'workspace /fixture/workspace', exact: true }).click();
  const expected =
    'Discuss @{Familiar 1} (id: "fixture-familiar-1") #{workspace} (path: "/fixture/workspace") ';
  await expect(field).toHaveValue(expected);
  await field.press('Control+Backslash');
  await page.keyboard.press('Escape');
  await expect(field).toHaveValue(expected);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run' })).toBeVisible();
  expect(await page.evaluate(() => window.__covenFixture.inputs?.at(-1))).toMatchObject({
    familiarId: 'fixture-familiar',
    prompt: expected,
  });
  expect(
    await page.evaluate(() => ({
      width: document.documentElement.scrollWidth <= window.innerWidth,
      height: document.documentElement.scrollHeight <= window.innerHeight,
    })),
  ).toEqual({ width: true, height: true });
  await page.evaluate(() => window.__covenFixture.finish?.());
});

test('prefills only the selected familiar’s configured read and write projects before any chat', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRuntimeFixture(page, true, undefined, 2);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('#');
  await expect(page.getByRole('option')).toHaveCount(3);
  await expect(
    page.getByRole('option', { name: 'workspace /fixture/projects/library/workspace' }),
  ).toContainText('Read-only access');
  await expect(page.getByRole('option', { name: 'workspace /fixture/workspace' })).toContainText(
    'Write access',
  );
  await page
    .getByRole('button', { name: 'Familiar 1', exact: true })
    .locator('.coven-agent-face')
    .click();
  const second = page.getByRole('textbox', { name: 'Message Familiar 1' });
  await second.fill('#');
  await expect(page.getByRole('option')).toHaveCount(1);
  await expect(page.getByRole('option')).toContainText('/fixture/private/1');
  await expect(page.getByRole('option')).toContainText('Read-only access');
  await second.press('Tab');
  await expect(second).toHaveValue('#{private} (path: "/fixture/private/1") ');
  expect(await page.evaluate(() => window.__covenFixture.inputs?.length)).toBe(0);
});

test('autocompletes familiar and project mentions with Tab without sending or switching recipient', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 480, height: 600 });
  await installRuntimeFixture(page, true, undefined, 2);
  await page.goto('/');
  const field = page.getByRole('textbox', { name: 'Message Local familiar' });
  await field.fill('Establish project');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run' })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(field).toHaveValue('');
  await field.fill('Ask @Familiar 1');
  await expect(page.getByRole('option')).toHaveCount(1);
  await field.press('Tab');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Ask @{Familiar 1} (id: "fixture-familiar-1") ');
  await field.pressSequentially('#work');
  await expect(page.getByRole('option')).toHaveCount(3);
  await field.press('ArrowUp');
  await page.screenshot({
    path: testInfo.outputPath('inline-project-completion.png'),
    animations: 'disabled',
  });
  await field.press('Tab');
  const prompt =
    'Ask @{Familiar 1} (id: "fixture-familiar-1") #{workspace} (path: "/fixture/workspace") ';
  await expect(field).toHaveValue(prompt);
  await expect(field).toBeFocused();
  expect(await page.evaluate(() => window.__covenFixture.inputs?.length)).toBe(1);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run' })).toBeVisible();
  expect(await page.evaluate(() => window.__covenFixture.inputs?.at(-1))).toMatchObject({
    familiarId: 'fixture-familiar',
    prompt,
  });
  await page.evaluate(() => window.__covenFixture.finish?.());
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollWidth <= innerWidth,
      document.documentElement.scrollHeight <= innerHeight,
    ]),
  ).toEqual([true, true]);
});

test('dismisses inline mentions and keeps literal hashes and email addresses as text', async ({
  page,
}) => {
  await installRuntimeFixture(page);
  await page.goto('/');
  const field = page.getByRole('textbox', { name: 'Message Local familiar' });
  for (const text of ['mail@example.com', 'https://example.com/#anchor', '# Heading']) {
    await field.fill(text);
    await expect(page.getByRole('listbox')).toHaveCount(0);
  }
  await field.fill('Discuss @{Local');
  await expect(page.getByRole('option')).toHaveCount(1);
  await field.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(field).toHaveValue('Discuss @{Local');
  await field.fill('Ask @Local later');
  for (let index = 0; index < 6; index += 1) await field.press('ArrowLeft');
  expect(await field.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(10);
  await expect(page.getByRole('option')).toHaveCount(1);
  await field.press('Tab');
  await expect(field).toHaveValue('Ask @{Local familiar} (id: "fixture-familiar") later');
  expect(await page.evaluate(() => window.__covenFixture.inputs?.length)).toBe(0);
});

test('keeps every avatar in view, opens details from the header and widens the shared chat column', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await installRuntimeFixture(page);
  await page.goto('/');
  const field = page.getByRole('textbox', { name: 'Message Local familiar' });
  await field.fill('Show the wider chat');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop run' })).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(field).toHaveValue('');
  await field.press('Control+Shift+Backslash');
  const shell = page.locator('.coven-chat');
  await expect(shell).toHaveAttribute('data-sidebar', 'closed');
  await expect(shell).toHaveAttribute('data-inspector', 'closed');
  const left = page.getByRole('button', { name: 'Show familiars', exact: true });
  const right = page.getByRole('button', { name: 'Show inspector', exact: true });
  // Wide: the list folds to its avatars, still the list itself; no edge tabs.
  const row = page.getByRole('button', { name: 'Local familiar', exact: true });
  await expect(row).toHaveAttribute('aria-current', 'true');
  await expect(left).toBeHidden();
  await expect(right).toHaveCount(1);
  await expect(right).toBeVisible();
  await expect.poll(async () => (await page.locator('.fr-thread').boundingBox())?.x).toBe(60);
  const geometry = await page.evaluate(() => {
    const bounds = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`Missing ${selector}`);
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right };
    };
    return {
      face: bounds('.coven-agent-face'),
      details: bounds('.coven-details-toggle'),
      column: bounds('.fr-column'),
      composer: bounds('.fr-composer-inner'),
      thread: bounds('.fr-thread'),
      assistant: bounds('.fr-familiar'),
    };
  });
  expect(geometry.face.x + geometry.face.width / 2).toBe(30);
  expect(geometry.thread.right).toBe(1792);
  expect(geometry.details.x).toBeGreaterThan(geometry.thread.x);
  expect(geometry.composer.width).toBe(1200);
  expect(geometry.column.width).toBe(geometry.composer.width);
  expect(geometry.column.x).toBe(geometry.composer.x);
  expect(geometry.assistant.width).toBe(geometry.composer.width);
  await page.screenshot({
    path: testInfo.outputPath('luxe-tabs-wide.png'),
    animations: 'disabled',
  });
  // An avatar chooses its familiar and leaves the list folded.
  await row.locator('.coven-agent-face').click();
  await expect(shell).toHaveAttribute('data-sidebar', 'closed');
  await expect(field).toBeFocused();
  await right.click();
  await expect(shell).toHaveAttribute('data-inspector', 'open');
  await page.getByRole('button', { name: 'Close inspector', exact: true }).click();
  await expect(shell).toHaveAttribute('data-inspector', 'closed');
  await page.setViewportSize({ width: 360, height: 520 });
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-tier', 'compact');
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-sidebar', 'closed');
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-inspector', 'closed');
  await expect(left).toBeVisible();
  await expect(right).toBeVisible();
  await left.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-sidebar', 'open');
  await page.keyboard.press('Escape');
  await expect(left).toBeFocused();
  await page.screenshot({
    path: testInfo.outputPath('luxe-tabs-compact.png'),
    animations: 'disabled',
  });
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollWidth <= innerWidth,
      document.documentElement.scrollHeight <= innerHeight,
    ]),
  ).toEqual([true, true]);
});

test('discards a pending inspector resize when the handle becomes a drawer', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await installRuntimeFixture(page);
  await page.goto('/');
  const handle = page.getByRole('separator', { name: 'Resize inspector' });
  const shell = page.locator('.coven-chat');
  await expect(handle).toHaveAttribute('aria-valuenow', '360');
  const box = await handle.boundingBox();
  if (!box) throw Error('Missing inspector handle');
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + 300);
  await page.mouse.down();
  try {
    await page.mouse.move(x + 80, box.y + 300);
    await expect(handle).toHaveAttribute('aria-valuenow', '440');
    await page.setViewportSize({ width: 480, height: 700 });
    await expect(handle).toHaveCount(0);
    await expect(shell).not.toHaveAttribute('data-resizing', /./);
  } finally {
    await page.mouse.up();
  }
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.getByRole('button', { name: 'Show inspector', exact: true }).click();
  await expect(handle).toHaveAttribute('aria-valuenow', '360');
});

test('resizes the inspector by pointer and keyboard within the room the window leaves', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  const handle = page.getByRole('separator', { name: 'Resize inspector' });
  const inspector = page.locator('.fr-inspector');
  const width = () => inspector.evaluate((node) => node.getBoundingClientRect().width);
  await expect.poll(width).toBe(360);
  await expect(handle).toHaveAttribute('aria-valuenow', '360');

  // Dragging the edge 100px toward the conversation widens the panel by 100px.
  const box = await handle.boundingBox();
  if (!box) throw new Error('The resize handle has no box.');
  const x = box.x + box.width / 2;
  const y = box.y + 300;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 100, y, { steps: 5 });
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-resizing', 'inspector');
  await page.mouse.up();
  await expect(page.locator('.coven-chat')).not.toHaveAttribute('data-resizing', /./);
  await expect.poll(width).toBe(460);

  await handle.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(width).toBe(444);
  await page.keyboard.press('End');
  await expect.poll(width).toBe(600);
  await expect(handle).toHaveAttribute('aria-valuenow', '600');
  // The composer stays in its column, right of the panel the card tucks over.
  const composerBox = await composer.boundingBox();
  const inspectorBox = await inspector.boundingBox();
  if (!composerBox || !inspectorBox) throw new Error('Composer or inspector has no box.');
  expect(composerBox.x).toBeGreaterThanOrEqual(inspectorBox.x + inspectorBox.width - 12);

  // 1200 wide leaves room beside the folded 60px avatars. Pinned, the list's
  // 272px leaves 480 once the conversation keeps 440, and unpinning gives it back.
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect.poll(width).toBe(600);
  await page
    .getByRole('button', { name: 'Pin familiars', exact: true })
    .locator('.coven-rail-pin-icon')
    .click();
  await expect.poll(width).toBe(480);
  await expect(handle).toHaveAttribute('aria-valuemax', '480');
  // A click without movement must not save the temporarily constrained width.
  await handle.click();
  await page
    .getByRole('button', { name: 'Unpin familiars', exact: true })
    .locator('.coven-rail-pin-icon')
    .click();
  await expect.poll(width).toBe(600);
  await page.setViewportSize({ width: 1400, height: 800 });
  await expect.poll(width).toBe(600);

  await page.reload();
  await expect(composer).toBeEnabled();
  await expect.poll(width).toBe(600);
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('opencoven.chat.preferences.v1') ?? 'null'),
  );
  expect(stored).toEqual({
    textSize: 'default',
    groupTools: true,
    inspectorWidth: 600,
    sidebarPinned: false,
    harness: 'coven-code',
    model: '',
    maxTurns: 50,
    think: false,
    speed: 'default',
  });

  await page.getByRole('button', { name: 'Open settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'General' }).click();
  await expect(settings).toContainText('600px');
  await settings.getByRole('button', { name: 'Reset inspector width' }).click();
  await settings.getByRole('button', { name: 'Close settings' }).click();
  await expect.poll(width).toBe(360);
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollWidth <= innerWidth,
      document.documentElement.scrollHeight <= innerHeight,
    ]),
  ).toEqual([true, true]);
});

test('toggles rails by keyboard while preserving composer focus and text', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRuntimeFixture(page);
  await page.goto('/');
  const field = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(field).toBeEnabled();
  await field.fill('Keep the current context');
  const shell = page.locator('.coven-chat');
  // Off the compact tier the shortcut pins and unpins the folded list.
  await expect(shell).toHaveAttribute('data-sidebar', 'closed');
  await field.press('Control+Backslash');
  await expect(shell).toHaveAttribute('data-sidebar', 'open');
  await expect(page.getByRole('button', { name: 'Unpin familiars', exact: true })).toBeVisible();
  await field.press('Meta+Backslash');
  await expect(shell).toHaveAttribute('data-sidebar', 'closed');
  await field.press('Control+Shift+Backslash');
  await expect(shell).toHaveAttribute('data-inspector', 'closed');
  await expect(
    page.getByRole('button', { name: 'Show inspector', exact: true }).last(),
  ).toHaveAttribute('title', 'Toggle inspector (Cmd/Ctrl+Shift+\\)');
  await field.press('Meta+Shift+Backslash');
  await expect(shell).toHaveAttribute('data-inspector', 'open');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Keep the current context');

  await page.setViewportSize({ width: 480, height: 600 });
  // The list is already folded, so wait for the tier itself: reaching compact
  // closes the drawer, and a shortcut pressed before that would be undone.
  await expect(shell).toHaveAttribute('data-tier', 'compact');
  await expect(shell).toHaveAttribute('data-sidebar', 'closed');
  await field.press('Control+Backslash');
  await expect(shell).toHaveAttribute('data-sidebar', 'open');
  await page.keyboard.press('Control+Shift+Backslash');
  await expect(shell).toHaveAttribute('data-sidebar', 'closed');
  await expect(shell).toHaveAttribute('data-inspector', 'open');
  await page.keyboard.press('Escape');
  await expect(shell).toHaveAttribute('data-inspector', 'closed');
  await expect(field).toHaveValue('Keep the current context');
  expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
});

test('opens the familiar card from a reply with keyboard and pointer controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 600 });
  await installRuntimeFixture(page);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('Show a reply');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: "Open Local familiar's familiar card" }).click();
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await page.getByRole('button', { name: 'Close inspector' }).click();
  const triggers = page.getByRole('button', { name: "Show Local familiar's familiar card" });
  await triggers.first().focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Overview' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Overview' })).toContainText(
    'Native-boundary browser fixture',
  );
  await page.getByRole('button', { name: 'Close inspector' }).click();
  await triggers.last().click();
  await expect(page.getByRole('region', { name: 'Overview' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
  await page.evaluate(() => window.__covenFixture.finish?.());
});

test('keeps reading position, workspace and run controls clear on large and small screens', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await installRuntimeFixture(
    page,
    true,
    'A readable paragraph with useful context.\n\n'.repeat(65),
  );
  await page.goto('/');
  const field = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(page.getByText('Familiar workspace: /fixture/familiars/0/workspace')).toBeVisible();
  await expect(page.locator('.coven-status')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Connection details/ })).toHaveCount(0);
  await field.fill('Explain this project');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Local familiar is responding…')).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Stop run' })).toBeInViewport();
  const transcript = page.locator('.fr-transcript');
  await transcript.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(page.getByRole('button', { name: 'Jump to latest' })).toBeVisible();
  await page.getByRole('button', { name: 'Jump to latest' }).click();
  await expect(page.getByRole('button', { name: 'Jump to latest' })).toHaveCount(0);
  expect(await page.locator('.fr-column').evaluate((el) => el.clientWidth)).toBeLessThanOrEqual(
    1200,
  );
  expect(
    await page.locator('.fr-composer-inner').evaluate((el) => el.clientWidth),
  ).toBeLessThanOrEqual(1200);
  await page.screenshot({
    path: testInfo.outputPath('readability-wide.png'),
    animations: 'disabled',
  });
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(field).toHaveValue('');
  await expect(page.getByText('Chat project: /fixture/workspace')).toBeVisible();
  await page.setViewportSize({ width: 480, height: 520 });
  // WebKit can return from resizing before matchMedia updates the React shell.
  // Wait for the drawers to fold before choosing a pointer target in the composer.
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-tier', 'compact');
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-sidebar', 'closed');
  await expect(page.locator('.coven-chat')).toHaveAttribute('data-inspector', 'closed');
  // Linux WebKit focuses buttons on press; exercise that behavior on macOS too.
  // Focusing must not reflow a stale composer row and move the button before release.
  await page.getByRole('button', { name: 'Add context', exact: true }).evaluate((trigger) => {
    trigger.addEventListener('pointerdown', () => trigger.focus());
  });
  await page.getByRole('button', { name: 'Add context', exact: true }).click();
  await expect(page.getByRole('combobox')).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Close context picker' })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('context-small.png'), animations: 'disabled' });
  await page.getByRole('combobox').press('Escape');
  await expect(field).toBeFocused();
  await page.getByRole('button', { name: 'Add context', exact: true }).click();
  await page.getByRole('button', { name: "Open Local familiar's familiar card" }).click();
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close inspector' }).click();
  await page.getByRole('button', { name: 'Add context', exact: true }).click();
  await expect(page.getByRole('combobox')).toBeFocused();
  await page.getByRole('button', { name: 'Close context picker' }).click();
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollWidth <= innerWidth,
      document.documentElement.scrollHeight <= innerHeight,
    ]),
  ).toEqual([true, true]);
});

test('formats streamed replies and keeps wide code and tables inside the transcript', async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 780 });
  const reply = [
    '## Structured reply',
    '',
    '**Important** and *readable*.',
    '',
    '1. First item',
    '2. Second item',
    '',
    '```ts',
    `const content = "${'long-value-'.repeat(100)}";`,
    '```',
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Content | ${'table-content-'.repeat(80)} |`,
  ].join('\n');
  await installRuntimeFixture(page, true, reply);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('Please format the result.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Structured reply', level: 2 })).toBeVisible();
  await expect(page.locator('.coven-formatted strong')).toHaveText('Important');
  await expect(page.getByRole('columnheader', { name: 'Field' })).toBeVisible();
  const bounds = await page.evaluate(() => {
    const code = document.querySelector('.coven-formatted .coven-code-viewport');
    const source = code?.querySelector('pre');
    const transcript = document.querySelector('.fr-transcript');
    if (!code || !source || !transcript) throw new Error('Formatted transcript is missing.');
    return {
      page: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      sourceWidth: source.scrollWidth,
      codeWidth: code.clientWidth,
      codeScroll: code.scrollWidth,
      codeRight: code.getBoundingClientRect().right,
      transcriptRight: transcript.getBoundingClientRect().right,
    };
  });
  expect(bounds.page).toBeLessThanOrEqual(bounds.viewport);
  expect(bounds.sourceWidth).toBeGreaterThan(bounds.codeWidth);
  expect(bounds.codeScroll).toBeGreaterThanOrEqual(bounds.sourceWidth);
  expect(bounds.codeScroll).toBeGreaterThan(bounds.codeWidth);
  expect(bounds.codeRight).toBeLessThanOrEqual(bounds.transcriptRight);
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(page.getByRole('heading', { name: 'Structured reply' })).toHaveCount(1);
});

// Chromium only: this proves the review flow in a browser, not what a desktop webview does with Open.
test('copies the reviewed address honestly when the async clipboard refuses', async ({
  page,
  browserName,
  context,
}) => {
  test.skip(
    browserName === 'webkit',
    'Playwright WebKit does not expose clipboard-read/write permissions; the real clipboard check runs in Chromium.',
  );
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const address = 'https://docs.example.test/guide?step=2#install';
  await installRuntimeFixture(page, true, `See [the guide](${address}).`);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('Where are the docs?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('link', { name: 'the guide' }).click();
  const review = page.getByRole('dialog', { name: 'Open this link?' });
  await expect(review).toBeVisible();
  const status = review.locator('.coven-link-review-status');
  const copy = review.getByRole('button', { name: 'Copy address' });
  // The webview refuses the async clipboard, so Chat falls back to the copy command,
  // behind a modal that leaves the rest of the page inert.
  const original = await page.evaluate(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: () => Promise.reject(new Error('denied')),
    });
    return Boolean(write);
  });
  expect(original).toBe(true);
  const clipboard = () =>
    page.evaluate(() => Clipboard.prototype.readText.call(navigator.clipboard));
  const reset = () =>
    page.evaluate(() => Clipboard.prototype.writeText.call(navigator.clipboard, 'before'));

  await reset();
  await copy.click();
  await expect(status).toHaveText('Copied the address.');
  expect(await clipboard()).toBe(address);

  // Text the reader selected in the review is not what Copy address copies.
  await reset();
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('.coven-link-review-host') as Node);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  });
  await copy.click();
  await expect(status).toHaveText('Copied the address.');
  expect(await clipboard()).toBe(address);
  await expect(copy).toBeFocused();

  // With no way to copy at all, the review says so and claims nothing.
  await reset();
  await page.evaluate(() => {
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
  });
  await copy.click();
  await expect(status).toHaveText(
    "Couldn't copy the address. Try again, or select it above and copy it.",
  );
  expect(await clipboard()).toBe('before');
});

test('reviews an external link before anything opens, then opens only that address', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 480, height: 640 });
  const address = `https://docs.example.test/guide?step=2&${'q='.padEnd(400, 'x')}#install`;
  const outside: string[] = [];
  context.on('request', (request) => {
    if (/example\.test/.test(request.url())) outside.push(request.url());
  });
  await context.route('https://docs.example.test/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/plain', body: 'fixture page' }),
  );
  await installRuntimeFixture(
    page,
    true,
    `See [the guide](${address}) and ![pixel](https://img.example.test/p.png).`,
  );
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('Where are the docs?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const link = page.getByRole('link', { name: 'the guide' });
  await expect(link).toBeVisible();
  await expect(page.locator('.fr-transcript a[href^="http"]')).toHaveCount(0);

  const review = page.getByRole('dialog', { name: 'Open this link?' });
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(review).toBeVisible();
  await expect(review.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(review.locator('.coven-link-review-host')).toHaveText('docs.example.test');
  await expect(review.locator('.coven-link-review-address')).toHaveText(address);
  // The modal keeps focus: Tab cycles its three controls and never reaches the composer.
  for (const name of ['Copy address', 'Open', 'Cancel']) {
    await tabThroughControls(page);
    await expect(review.getByRole('button', { name })).toBeFocused();
  }
  const fits = await review.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return box.left >= 0 && box.right <= window.innerWidth;
  });
  expect(fits).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(480);
  await page.keyboard.press('Escape');
  await expect(review).toBeHidden();
  await expect(link).toBeFocused();

  await link.click({ modifiers: ['ControlOrMeta'] });
  await expect(review).toBeVisible();
  await review.getByRole('button', { name: 'Cancel' }).click();
  await link.click({ button: 'middle' });
  await expect(review).toBeVisible();
  expect(context.pages()).toHaveLength(1);
  expect(outside).toEqual([]);

  // In the desktop app, Open asks the host to hand the reviewed address to the
  // system; the webview itself opens nothing.
  const open = review.getByRole('button', { name: 'Open' });
  await open.click();
  await expect(review).toContainText('Sent the address to your browser.');
  // A second press, even past the disabled state, hands nothing more on.
  await expect(open).toHaveAttribute('aria-disabled', 'true');
  await open.click({ force: true });
  expect(await page.evaluate(() => window.__openedLinks)).toEqual([address]);
  expect(context.pages()).toHaveLength(1);
  expect(outside).toEqual([]);
});

test('scrolls a wide table across inside its sheet, in a narrow window with larger text', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await page.addInitScript(() => {
    localStorage.setItem('opencoven.chat.preferences.v1', JSON.stringify({ textSize: 'larger' }));
  });
  const table = [
    '| Release lane | Who owns it | Where it stands | What happens next |',
    '| --- | --- | --- | --- |',
    '| Signed updater | Release steward | Waiting on a key | Set the public key |',
  ].join('\n');
  await installRuntimeFixture(page, true, `Here it is.\n\n${table}\n\nDone.`);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('Show me the table.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Expand table' }).click();
  const sheet = page.getByRole('dialog', { name: 'Expanded table' });
  await expect(sheet).toBeVisible();
  // Each column keeps its natural width, so the sheet moves and the page doesn't.
  const across = await sheet.locator('.coven-table-dialog-body').evaluate((node) => ({
    scrolls: node.scrollWidth > node.clientWidth + 1,
    page: document.documentElement.scrollWidth,
  }));
  expect(across).toEqual({ scrolls: true, page: 480 });
});

test('a long cell wraps in the expanded table, so the last column stays in reach', async ({
  page,
}) => {
  const long = 'a sentence that goes on '.repeat(14).trim();
  await installRuntimeFixture(
    page,
    true,
    `Here it is.\n\n| Note | Link |\n| --- | --- |\n| ${long} | [Guide](https://docs.example.test/guide) |`,
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('Show me the table.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Expand table' }).click();
  const sheet = page.getByRole('dialog', { name: 'Expanded table' });
  await expect(sheet.getByRole('link', { name: 'Guide' })).toBeInViewport();
  const body = await sheet.locator('.coven-table-dialog-body').evaluate((node) => ({
    across: node.scrollWidth - node.clientWidth,
  }));
  expect(body.across).toBeLessThanOrEqual(1);
});

// Chromium only: this proves the table controls in a browser, not what a desktop webview does.
test('expands a table into a snapshot sheet and copies its exact source', async ({
  page,
  browserName,
  context,
}) => {
  test.skip(
    browserName === 'webkit',
    'Playwright WebKit does not expose clipboard-read/write permissions; the real clipboard check runs in Chromium.',
  );
  await page.setViewportSize({ width: 480, height: 640 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const table = [
    '| Field | Link |',
    '| :-- | --: |',
    '| a \\| b | [Guide](https://docs.example.test/guide) |',
    `| ${'wide-'.repeat(60)} | \`c|d\` *é* |`,
  ].join('\n');
  await installRuntimeFixture(page, true, `Here it is.\n\n${table}\n\nDone.`);
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await expect(composer).toBeEnabled();
  await composer.fill('Show me the table.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const expand = page.getByRole('button', { name: 'Expand table' });
  await expect(expand).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy table Markdown' })).toBeVisible();
  const transcript = page.locator('.fr-transcript');
  const scrolled = await transcript.evaluate((node) => node.scrollTop);

  await expand.click();
  const sheet = page.getByRole('dialog', { name: 'Expanded table' });
  await expect(sheet).toBeVisible();
  // Tab follows the order they are drawn in: Copy, then Close.
  await expect(sheet.getByRole('button', { name: 'Copy table Markdown' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeFocused();
  await expect(sheet.getByRole('columnheader', { name: 'Field' })).toBeVisible();
  await expect(sheet.getByRole('cell', { name: 'a | b' })).toBeVisible();
  const fits = await sheet.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return box.left >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight;
  });
  expect(fits).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(480);

  const copy = sheet.getByRole('button', { name: 'Copy table Markdown' });
  await copy.click();
  await expect(copy).toHaveText(/Copied/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(table);

  // A link in the sheet reviews above it; Escape closes only the review.
  const link = sheet.getByRole('link', { name: 'Guide' });
  await expect(page.locator('.coven-table-dialog a[href^="http"]')).toHaveCount(0);
  await link.focus();
  await page.keyboard.press('Enter');
  const review = page.getByRole('dialog', { name: 'Open this link?' });
  await expect(review).toBeVisible();
  await expect(review.locator('.coven-link-review-host')).toHaveText('docs.example.test');
  await page.keyboard.press('Escape');
  await expect(review).toBeHidden();
  await expect(sheet).toBeVisible();
  await expect(link).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(expand).toBeFocused();
  expect(await transcript.evaluate((node) => node.scrollTop)).toBe(scrolled);
  expect(context.pages()).toHaveLength(1);
});

test('puts the chevron at the right edge of a tool group and of a tool row', async ({ page }) => {
  const many = Array.from({ length: 12 }, (_, index) => `⚒ Read(src/file-${index}.ts)`).join('');
  await installRuntimeFixture(
    page,
    true,
    `Looking.⚒ Bash(ls -la)⚒\uFE0F Read(src/app.ts)Done.\n\n${many}`,
  );
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('Inspect the project');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const group = page.getByRole('button', { name: /Ran 1 command and read 1 file/ });
  await expect(group).toBeVisible();
  const bigGroup = page.getByRole('button', { name: /12 files/i });
  const chevronGap = async (trigger: typeof group) => {
    const box = await trigger.boundingBox();
    const chevron = await trigger.locator('.fr-disclosure-chevron').boundingBox();
    if (!box || !chevron) throw new Error('trigger or chevron is not laid out');
    return box.x + box.width - (chevron.x + chevron.width);
  };
  expect(await chevronGap(group)).toBeLessThan(12);
  await group.click();
  const row = page.locator('.coven-tool .fr-disclosure-trigger').first();
  await expect(row).toBeVisible();
  expect(await chevronGap(row)).toBeLessThan(12);
  await bigGroup.click();
  const fold = page.getByRole('button', { name: /earlier tool calls/ });
  await expect(fold).toBeVisible();
  expect(await chevronGap(fold)).toBeLessThan(12);
  // The trigger fills its row, so it is not merely as wide as its own content.
  const rowBox = await page.locator('.coven-tools-fold').boundingBox();
  const foldBox = await fold.boundingBox();
  if (!rowBox || !foldBox) throw new Error('fold is not laid out');
  expect(rowBox.x + rowBox.width - (foldBox.x + foldBox.width)).toBeLessThan(2);
});

test('separates CLI tool summaries from prose and reveals their exact arguments', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 480, height: 600 });
  const args = 'echo "README (local)" && ls -la';
  await installRuntimeFixture(
    page,
    true,
    `Let me inspect the project.⚒ Bash(${args})\n\nThen I can explain.\n\nExample: \`⚒ Read(not executed)\`.`,
  );
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('Inspect the project');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Tool activity' })).toBeVisible();
  await expect(page.locator('.coven-formatted p').first()).toHaveText(
    'Let me inspect the project.',
  );
  const toolTrigger = page.locator('.coven-tool .fr-disclosure-trigger');
  await toolTrigger.click();
  await expect(toolTrigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.coven-tool pre')).toContainText(args);
  await expect(page.locator('.coven-tool')).toHaveCount(1);
  await expect(page.locator('.coven-formatted p code')).toHaveText('⚒ Read(not executed)');
  await toolTrigger.focus();
  await page.keyboard.press('Space');
  await expect(toolTrigger).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Enter');
  await expect(toolTrigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: 'Stop run' })).toBeInViewport();
  await page.screenshot({
    path: testInfo.outputPath('tool-details-small.png'),
    animations: 'disabled',
  });
  await page.evaluate(() => window.__covenFixture.finish?.());
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('renders runtime-reported tool calls as rows with input, result and a running status', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  const command = 'ls -la /fixture/workspace';
  await installRuntimeFixture(page, true, 'unused', 1, [
    { type: 'text_delta', text: 'Let me look.' },
    {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'Bash',
            input: { command, description: 'List' },
          },
        ],
      },
    },
    { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'README.md' }] },
    { type: 'text_delta', text: 'Now the file.' },
    { type: 'tool_start', tool: 'Read' },
  ]);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Message Local familiar' }).fill('Inspect the project');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Local familiar is running Read…')).toBeVisible();
  const lists = page.getByRole('list', { name: 'Tool activity' });
  await expect(lists).toHaveCount(2);
  await expect(page.locator('.coven-tool')).toHaveCount(2);
  await expect(page.locator('.coven-formatted p').nth(0)).toHaveText('Let me look.');
  await expect(page.locator('.coven-formatted p').nth(1)).toHaveText('Now the file.');
  const bash = page.locator('.coven-tool').first();
  await expect(bash.locator('.fr-disclosure-summary')).toHaveText(command);
  await bash.locator('.fr-disclosure-trigger').click();
  // Exact labels: each block also carries a "Copy <name> result" control,
  // and the block's own text starts with its caption.
  await expect(bash.getByLabel('Bash raw arguments', { exact: true })).toContainText(
    '"description": "List"',
  );
  await expect(bash.getByLabel('Bash result', { exact: true }).locator('pre')).toHaveText(
    'README.md',
  );
  await expect(
    page.locator('.coven-tool').nth(1).getByLabel('Read result', { exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(page.getByText(/is running Read/)).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Tool activity' })).toHaveCount(2);
  const commands = await page.evaluate(() => window.__covenFixture.calls);
  expect(
    commands.every(
      (invoked) =>
        invoked.startsWith('coven_runtime_') ||
        invoked === 'setup_check' ||
        observationCommands.includes(invoked),
    ),
  ).toBe(true);
});

for (const viewport of [
  { width: 820, height: 780 },
  { width: 360, height: 390 },
  { width: 300, height: 260 },
]) {
  test(`keeps the app frame stationary at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await installRuntimeFixture(
      page,
      true,
      Array.from({ length: 80 }, (_, index) => `Paragraph ${index}: a long conversation.`).join(
        '\n\n',
      ),
    );
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await expect(composer).toBeEnabled();
    await expect
      .poll(() =>
        page.evaluate(() => ({
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
        })),
      )
      .toEqual(viewport);
    await expect(page.locator('.fr-shell')).toHaveAttribute('data-inspector', 'closed');
    if (viewport.width > 760) {
      // The list stays folded to its avatars; pinning it open and closing it moves nothing.
      await page
        .getByRole('button', { name: 'Pin familiars', exact: true })
        .locator('.coven-rail-pin-icon')
        .click();
      await page
        .getByRole('button', { name: 'Unpin familiars', exact: true })
        .locator('.coven-rail-pin-icon')
        .click();
      await expect(page.locator('.fr-shell')).toHaveAttribute('data-sidebar', 'closed');
    } else {
      await expect(page.locator('.fr-shell')).toHaveAttribute('data-sidebar', 'closed');
      await page.getByRole('button', { name: 'Show familiars', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Local familiar', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Hide familiars', exact: true }).click();
    }
    await composer.fill('A long draft line.\n'.repeat(80));
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(
      page.locator('.fr-familiar.coven-message, .fr-familiar .coven-message'),
    ).toContainText('Paragraph 79');

    const transcript = page.getByRole('log', { name: 'Messages' });
    await expect
      .poll(() =>
        transcript.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
          return element.clientHeight > 0 && element.scrollTop > 0;
        }),
      )
      .toBe(true);
    await page.getByRole('button', { name: 'Stop run', exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeInViewport();
    const frame = await page.evaluate(() => {
      window.scrollTo(1000, 1000);
      const shell = document.querySelector('.fr-shell');
      // The chat is a card inset on the frame, so it starts the frame's inset down.
      const inset = shell ? Number.parseFloat(getComputedStyle(shell).paddingTop) : Number.NaN;
      const elements = ['html', 'body', '#root', '.fr-shell', '.fr-thread'].map((selector) => {
        const element = document.querySelector(selector);
        if (!element) throw new Error(`Missing frame: ${selector}`);
        element.scrollTo(1000, 1000);
        const bounds = element.getBoundingClientRect();
        return {
          selector,
          x: element.scrollLeft,
          y: element.scrollTop,
          left: bounds.left,
          top: selector === '.fr-thread' ? bounds.top - inset : bounds.top,
          right: bounds.right,
          bottom: bounds.bottom,
        };
      });
      return {
        elements,
        x: window.scrollX,
        y: window.scrollY,
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
        overscroll: getComputedStyle(document.documentElement).overscrollBehavior,
      };
    });
    expect(frame.width).toBeLessThanOrEqual(viewport.width);
    expect(frame.height).toBeLessThanOrEqual(viewport.height);
    expect(frame.x).toBe(0);
    expect(frame.y).toBe(0);
    for (const element of frame.elements) {
      expect(element, element.selector).toMatchObject({ x: 0, y: 0, top: 0 });
      expect(element.left, element.selector).toBeGreaterThanOrEqual(0);
      expect(element.right, element.selector).toBeLessThanOrEqual(viewport.width);
      expect(element.bottom, element.selector).toBeLessThanOrEqual(viewport.height);
    }
    expect(frame.overscroll).toBe('none');
    await transcript.hover();
    await page.mouse.wheel(0, 10000);
    await expect
      .poll(() => page.evaluate(() => ({ x: window.scrollX, y: window.scrollY })))
      .toEqual({ x: 0, y: 0 });
  });
}

for (const colorScheme of ['dark', 'light'] as const) {
  test(`shows a visible focus indicator on every tab stop (${colorScheme})`, async ({ page }) => {
    // WCAG 2.4.7 asks that keyboard focus be visible. Each tab stop is
    // captured unfocused and focused; the pixels that change must include a
    // ring's worth whose colour moved by at least 3:1 (the 2.4.13 measure).
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await installRuntimeFixture(page);
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await expect(composer).toBeEnabled();
    await composer.fill('hello');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Copy reply' })).toBeVisible();
    await expect(composer).toBeEnabled();
    await composer.fill('');
    // The screen viewer and find bar render only when open; open both so
    // their fields are in the sweep.
    await openScreenTab(page);
    await page.getByText('Add a connection', { exact: true }).click();
    await expect(page.getByLabel('Screen address')).toBeEnabled();
    await page.getByRole('log', { name: 'Messages' }).focus();
    await page.keyboard.press('Control+f');
    const find = page.getByRole('searchbox', { name: 'Find in conversation' });
    await expect(find).toBeVisible();
    // The bar focuses its field on the next animation frame. Blurring before
    // that frame lets the late focus land in the unfocused capture, so the
    // field's ring shows in both pictures and measures as no change.
    await expect(find).toBeFocused();
    await parkPointer(page);
    await page.addStyleTag({ content: '* { caret-color: transparent !important; }' });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    // Blurring starts the same brief transitions the focused captures wait out
    // below. Until they finish, the find bar still wears its ring in this
    // picture, and its focused capture then measures as no change at all.
    await page.waitForFunction(() =>
      document.getAnimations().every((animation) => animation.playState !== 'running'),
    );
    const unfocused = (await page.screenshot()).toString('base64');

    const failures: string[] = [];
    const seen = new Set<string>();
    for (let stop = 0; stop < 80; stop++) {
      await tabThroughControls(page);
      const target = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        if (!element || element === document.body) return null;
        // Fields whose container shows focus (:focus-within) carry no ring of
        // their own; the container is what is measured.
        const shown = (
          element.matches('input, textarea')
            ? (element.closest('[data-slot="composer"], .coven-agent-search, .coven-find') ??
              element)
            : element
        ) as HTMLElement;
        const rect = shown.getBoundingClientRect();
        const label =
          element.getAttribute('aria-label') ||
          (element as HTMLInputElement).labels?.[0]?.textContent?.trim() ||
          element.textContent?.trim().slice(0, 30) ||
          element.tagName.toLowerCase();
        return {
          key: `${label}|${Math.round(rect.left)},${Math.round(rect.top)}`,
          label,
          box: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
          visible: rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight,
        };
      });
      // Tabbing past the last stop leaves the page once before wrapping.
      if (!target) continue;
      if (seen.has(target.key)) break;
      seen.add(target.key);
      if (!target.visible) continue;
      await page.waitForFunction(() =>
        document.getAnimations().every((animation) => animation.playState !== 'running'),
      );
      const focused = (await page.screenshot()).toString('base64');
      const changed = await page.evaluate(
        async ({ before, after, box }) => {
          const read = async (source: string) => {
            const picture = new Image();
            picture.src = `data:image/png;base64,${source}`;
            await picture.decode();
            const canvas = document.createElement('canvas');
            canvas.width = picture.width;
            canvas.height = picture.height;
            const context = canvas.getContext('2d', { willReadFrequently: true });
            if (!context) throw new Error('No 2D context.');
            context.drawImage(picture, 0, 0);
            return context;
          };
          const [a, b] = await Promise.all([read(before), read(after)]);
          const scale = a.canvas.width / innerWidth;
          const pad = 6;
          const x = Math.max(0, Math.floor((box.x - pad) * scale));
          const y = Math.max(0, Math.floor((box.y - pad) * scale));
          const w = Math.min(a.canvas.width - x, Math.ceil((box.width + pad * 2) * scale));
          const h = Math.min(a.canvas.height - y, Math.ceil((box.height + pad * 2) * scale));
          const one = a.getImageData(x, y, w, h).data;
          const two = b.getImageData(x, y, w, h).data;
          const channel = (value: number) => {
            const c = value / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          };
          const luminance = (d: Uint8ClampedArray, i: number) =>
            0.2126 * channel(d[i] ?? 0) +
            0.7152 * channel(d[i + 1] ?? 0) +
            0.0722 * channel(d[i + 2] ?? 0);
          let strong = 0;
          for (let i = 0; i < one.length; i += 4) {
            const l1 = luminance(one, i);
            const l2 = luminance(two, i);
            if ((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05) >= 3) strong++;
          }
          // A 1 CSS px ring around the box, in device pixels.
          const ring = 2 * (box.width + box.height) * scale;
          return { strong, ring: Math.round(ring) };
        },
        { before: unfocused, after: focused, box: target.box },
      );
      if (changed.strong < changed.ring)
        failures.push(`${target.label}: ${changed.strong}/${changed.ring}`);
    }
    expect(seen.size).toBeGreaterThan(8);
    const labels = [...seen].map((key) => key.split('|')[0]);
    expect(labels).toContain('Find in conversation');
    expect(labels).toContain('Screen address');
    expect(failures).toEqual([]);
  });
}

for (const size of [
  { width: 1280, height: 720 },
  { width: 480, height: 520 },
]) {
  test(`keeps every pointer target at least 24px or spaced apart at ${size.width}x${size.height} (WCAG 2.5.8)`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await installRuntimeFixture(page);
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await expect(composer).toBeEnabled();
    await composer.fill('hello');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Copy reply' })).toBeVisible();
    await expect(composer).toBeEnabled();
    const sweep = () =>
      page.evaluate(() => {
        const selector =
          'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="switch"], [tabindex]:not([tabindex="-1"])';
        const targets = [...document.querySelectorAll<HTMLElement>(selector)].filter((element) => {
          if (element.closest('[inert], [aria-hidden="true"], .coven-sr-only')) return false;
          if (element.matches(':disabled, [aria-disabled="true"]')) return false;
          if (element.closest('details:not([open])') && !element.closest('summary')) return false;
          const style = getComputedStyle(element);
          if (style.visibility === 'hidden' || style.pointerEvents === 'none') return false;
          const rect = element.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          // A link in a sentence is exempt (inline).
          if (
            style.display === 'inline' &&
            element.parentElement?.textContent !== element.textContent
          )
            return false;
          // A target inside another target is part of it.
          return !element.parentElement?.closest(selector);
        });
        // A checkbox or radio inside its label is clicked through the label.
        const boxes = targets.map((element) => ({
          element,
          rect: (element.matches('[type="checkbox"], [type="radio"]')
            ? (element.closest('label') ?? element)
            : element
          ).getBoundingClientRect(),
        }));
        const small = (rect: DOMRect) => rect.width < 23.5 || rect.height < 23.5;
        const centre = (rect: DOMRect): [number, number] => [
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        ];
        const circleHitsRect = ([x, y]: [number, number], rect: DOMRect) => {
          const dx = Math.max(rect.left - x, 0, x - rect.right);
          const dy = Math.max(rect.top - y, 0, y - rect.bottom);
          return dx * dx + dy * dy < 12 * 12;
        };
        const found: string[] = [];
        for (const { element, rect } of boxes) {
          if (!small(rect)) continue;
          const c = centre(rect);
          const crowded = boxes.some(({ element: other, rect: box }) => {
            if (other === element) return false;
            if (circleHitsRect(c, box)) return true;
            if (!small(box)) return false;
            const [ox, oy] = centre(box);
            return Math.hypot(c[0] - ox, c[1] - oy) < 24;
          });
          if (crowded) {
            const label =
              element.getAttribute('aria-label') ||
              (element as HTMLInputElement).labels?.[0]?.textContent?.trim() ||
              element.textContent?.trim().slice(0, 30) ||
              element.outerHTML.slice(0, 60);
            found.push(`${label}: ${Math.round(rect.width)}x${Math.round(rect.height)}`);
          }
        }
        return found;
      });
    // The Screen tab first: at 480px the details panel is a drawer whose scrim
    // covers the thread, so it is measured, then put away, before the find bar.
    await openScreenTab(page);
    const failures = await sweep();
    if (await page.locator('.coven-scrim').isVisible()) await page.keyboard.press('Escape');
    await page.getByRole('log', { name: 'Messages' }).focus();
    await page.keyboard.press('Control+f');
    await expect(page.getByRole('searchbox', { name: 'Find in conversation' })).toBeVisible();
    failures.push(...(await sweep()));
    expect([...new Set(failures)]).toEqual([]);
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`keeps companion observer errors readable (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await installRuntimeFixture(page, true, 'Reply', 1, undefined, true);
    await page.goto('/');
    await expect(page.getByRole('alert')).toContainText('Could not observe iPhone activity');
    expect(await contrastFailures(page)).toEqual([]);
  });
}

for (const openedBeforeCompletion of [false, true]) {
  test(`link completion boundary: ${openedBeforeCompletion ? 'observed review is dismissed' : 'located live target is replaced'}`, async ({
    page,
  }) => {
    await installRuntimeFixture(
      page,
      true,
      'See [Completion boundary](https://example.com/handoff-check?x=1).',
    );
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await composer.fill('Show the link.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toBeVisible();
    const link = page.getByRole('link', { name: 'Completion boundary', exact: true });
    const liveTarget = await link.elementHandle();
    expect(liveTarget).not.toBeNull();
    const review = page.getByRole('dialog', { name: 'Open this link?' });
    if (openedBeforeCompletion) {
      await link.click();
      await expect(review).toBeVisible();
      await expect(review.locator('.coven-link-review-address')).toHaveText(
        'https://example.com/handoff-check?x=1',
      );
    }
    await page.evaluate(() => window.__covenFixture.finish?.('completion-new-head'));
    await expect(page.getByRole('button', { name: 'Stop run', exact: true })).toHaveCount(0);
    await expect(composer).toBeEnabled();
    await expect.poll(() => liveTarget?.evaluate((element) => element.isConnected)).toBe(false);
    await expect(review).toHaveCount(0);
    expect(await page.evaluate(() => window.__openedLinks ?? [])).toEqual([]);
    if (openedBeforeCompletion)
      await expect(page.getByRole('log', { name: 'Messages' })).toBeFocused();
    // Reacquire after completion instead of acting on the removed target.
    await link.click();
    await expect(review).toBeVisible();
    await expect(review.locator('.coven-link-review-address')).toHaveText(
      'https://example.com/handoff-check?x=1',
    );
    await page.keyboard.press('Escape');
    await expect(review).toHaveCount(0);
    await expect(link).toBeFocused();
    expect(await page.evaluate(() => window.__openedLinks ?? [])).toEqual([]);
  });
}

for (const width of [900, 480]) {
  test(`narrowing the window to ${width} keeps the writer in their message`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installRuntimeFixture(page);
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await expect(composer).toBeEnabled();
    const toggle = page.getByRole('button', { name: 'Show inspector' });
    if (await toggle.isVisible()) await toggle.click();
    await expect(page.locator('.coven-chat')).toHaveAttribute('data-inspector', 'open');
    await composer.click();
    await page.keyboard.type('Half a');
    await page.setViewportSize({ width, height: 700 });
    await expect(page.locator('.coven-chat')).toHaveAttribute('data-inspector', 'closed');
    await expect(composer).toBeFocused();
    // A space would press whichever button had taken the focus.
    await page.keyboard.type(' thought');
    await expect(composer).toHaveValue('Half a thought');
    await expect(page.locator('.coven-chat')).toHaveAttribute('data-inspector', 'closed');
  });
}

for (const width of [480, 1160]) {
  test(`Stop keeps recovery beside the partial answer at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 480 ? 520 : 760 });
    await installRuntimeFixture(page, {
      stream: [{ type: 'text_delta', text: 'The route crosses a footbridge. '.repeat(120) }],
    });
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await composer.fill('Check the route.');
    await composer.press('Enter');
    await expect(page.getByText(/The route crosses a footbridge/).first()).toBeVisible();
    await composer.fill('Keep this draft.');
    await page.getByRole('button', { name: 'Stop run' }).click();
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('You stopped this run.');
    await expect(alert).toBeInViewport({ ratio: 0.95 });
    await expect(alert.getByRole('button', { name: 'Dismiss error' })).toBeInViewport();
    await expect(composer).toHaveValue('Keep this draft.');
  });
}

test('Stop keeps recovery offscreen until the reader returns to latest', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page, {
    stream: [{ type: 'text_delta', text: 'The alternate route follows the ridge. '.repeat(120) }],
  });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Check the ridge.');
  await composer.press('Enter');
  await expect(page.getByText(/The alternate route follows/).first()).toBeVisible();
  const log = page.getByRole('log', { name: 'Messages' });
  await log.evaluate((node) => node.scrollTo({ top: 100, behavior: 'instant' }));
  const jump = page.getByRole('button', { name: /Jump to latest/ });
  await expect(jump).toBeVisible();
  // A fresh run creates its first canonical ID before Stop. Hold its first
  // read long enough to check the transition from live to saved partial text.
  await page.evaluate(() => {
    window.__fixtureReadDelayMs = 800;
  });
  const passage = page.getByText(/The alternate route follows/).first();
  const top = () => passage.evaluate((node) => node.getBoundingClientRect().top);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations === 1)
        .map((a) => a.finished.catch(() => {})),
    );
  });
  const before = await top();
  await composer.press('Escape');
  // The old chat stays on screen while Chat reads what was saved.
  const checking = page.getByRole('button', { name: 'Send unavailable while checking saved chat' });
  await expect(checking).toBeVisible();
  await expect(passage).toBeVisible();
  await expect(checking).toHaveCount(0);
  await expect(composer).toHaveValue('Check the ridge.');
  await expect.poll(top).toBeCloseTo(before, 0);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('You stopped this run.');
  await expect(composer).toBeFocused();
  await expect(alert).not.toBeInViewport();
  expect(await log.evaluate((node) => node.scrollTop)).toBe(100);
  await jump.click();
  await expect(alert).toBeInViewport({ ratio: 0.95 });
});

test('Stop preserves a resumed reader’s passage through a delayed sibling read', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 520 });
  await installRuntimeFixture(page, {
    stream: [{ type: 'text_delta', text: 'The marked trail passes an old oak. '.repeat(120) }],
  });
  await page.goto('/');
  const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
  await composer.fill('Trace the first section.');
  await composer.press('Enter');
  const paragraphs = page.getByText(/The marked trail passes/);
  await expect(paragraphs.first()).toBeVisible();
  await page.evaluate(() => window.__covenFixture.finish?.());
  await expect(page.getByRole('button', { name: 'Stop run' })).toHaveCount(0);
  await page.evaluate(() => {
    window.__fixtureSiblingId = 'stopped-sibling';
  });
  await composer.fill('Trace the second section.');
  await composer.press('Enter');
  await expect(paragraphs).toHaveCount(2);
  const log = page.getByRole('log', { name: 'Messages' });
  await log.evaluate((node) => node.scrollTo({ top: 160, behavior: 'instant' }));
  const jump = page.getByRole('button', { name: /Jump to latest/ });
  await expect(jump).toBeVisible();
  const top = () => paragraphs.first().evaluate((node) => node.getBoundingClientRect().top);
  const before = await top();
  await page.evaluate(() => {
    window.__fixtureReadDelayMs = 800;
  });
  await composer.press('Escape');
  // The old chat stays on screen while Chat reads what was saved.
  const checking = page.getByRole('button', { name: 'Send unavailable while checking saved chat' });
  await expect(checking).toBeVisible();
  await expect(paragraphs).toHaveCount(2);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
  await expect(checking).toHaveCount(0);
  await expect(jump).toBeVisible();
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
  await expect(composer).toHaveValue('Trace the second section.');
  await expect(composer).toBeFocused();
});

for (const how of ['Escape', 'the Stop button'])
  test(`typing straight after ${how} survives until the saved chat is read`, async ({ page }) => {
    await installRuntimeFixture(page, {
      population: 2,
      stream: [{ type: 'text_delta', text: 'The lower path is dry.' }],
    });
    await page.goto('/');
    const composer = page.getByRole('textbox', { name: 'Message Local familiar' });
    await composer.fill('Check the lower path.');
    await composer.press('Enter');
    await expect(page.getByText('The lower path is dry.')).toBeVisible();
    await page.keyboard.type('Pack');
    await page.evaluate(() => {
      window.__fixtureReadDelayMs = 800;
    });
    if (how === 'Escape') await page.keyboard.press('Escape');
    else await page.getByRole('button', { name: 'Stop run' }).click();
    // No wait here: these keys land while the reply is stopping.
    await page.keyboard.type(' the');
    const checking = page.getByRole('button', {
      name: 'Send unavailable while checking saved chat',
    });
    await expect(checking).toBeVisible();
    await page.keyboard.type(' rope');
    await page.keyboard.press('Enter');
    await expect(checking).toBeVisible();
    await expect(checking).toHaveCount(0);
    await expect(composer).toBeFocused();
    await page.keyboard.type(' too.');
    await expect(composer).toHaveValue('Pack the rope too.');
    expect(await page.evaluate(() => window.__covenFixture.inputs?.length)).toBe(1);
    // The words belong to this familiar only.
    const faces = page.locator('.coven-agent-row .coven-agent-face');
    await faces.nth(1).click();
    await expect(page.getByRole('textbox', { name: 'Message Familiar 1' })).toHaveValue('');
    await faces.nth(0).click();
    await expect(composer).toHaveValue('Pack the rope too.');
  });

test('edits inline mentions without losing punctuation or sending the draft', async ({ page }) => {
  await installRuntimeFixture(page, true, undefined, 2);
  await page.goto('/');
  const field = page.getByRole('textbox', { name: 'Message Local familiar' });
  const suggestions = page.getByRole('listbox', { name: 'Context suggestions' });
  await field.fill('(@Familiar 1)');
  await field.press('ArrowLeft');
  await expect(suggestions).toBeVisible();
  await field.press('Tab');
  await expect(field).toHaveValue('(@{Familiar 1} (id: "fixture-familiar-1"))');
  await field.fill('@Familiar 1');
  await expect(suggestions).toBeVisible();
  await field.press('Shift+ArrowUp');
  await expect(suggestions).toHaveCount(0);
  await field.press('ArrowRight');
  await expect(suggestions).toBeVisible();
  await field.press('Shift+Enter');
  await expect(field).toHaveValue('@Familiar 1\n');
  await expect(suggestions).toHaveCount(0);
  expect(await page.evaluate(() => window.__covenFixture.inputs?.length ?? 0)).toBe(0);
});
