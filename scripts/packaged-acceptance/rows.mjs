// The #504 and #515 rows this suite can drive in a packaged build. Each row
// records what it observed. A failed expectation throws, and the row is
// reported as failed with everything observed up to that point.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  ADDRESSES,
  APPROVAL_DONE,
  APPROVAL_NO_NOTE,
  APPROVAL_REFUSED,
  APPROVAL_SUMMARY,
  APPROVAL_UNASKED,
  LOOP_DONE,
  LOOP_NOTHING_SAVED,
  LOOP_SECOND_ROUND,
  loopPrompt,
  TABLE,
  writeProofPrompt,
} from './model-fixture.mjs';
import { readClipboard } from './platform.mjs';
import { freshly, Key, Stop, sleep, until } from './webdriver.mjs';

export class Row {
  constructor(id, title) {
    this.id = id;
    this.title = title;
    this.observations = [];
  }

  note(label, value) {
    this.observations.push({ label, value });
  }

  /** Records the observed value, then fails the row unless it matches. */
  expect(label, actual, expected) {
    const same = JSON.stringify(actual) === JSON.stringify(expected);
    this.observations.push({ label, value: actual, ...(same ? {} : { expected }) });
    if (!same) {
      throw new Error(
        `${label}: observed ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
      );
    }
  }

  check(label, condition, value = condition) {
    this.observations.push({ label, value, ...(condition ? {} : { expected: 'true' }) });
    if (!condition) throw new Error(`${label}: observed ${JSON.stringify(value)}`);
  }
}

const REVIEW = 'Open this link?';

/** Called with a row's id when it fails, before the window is reset. */
let snapshot = async () => undefined;
export function onFailure(take) {
  snapshot = take;
}

export async function composerOf(s, familiar) {
  return s.one('textbox', `Message ${familiar}`, { timeout: 30_000 });
}

/** Empties the draft as a person would. WebDriver's clear() bypasses React's state. */
async function clearComposer(s, composer) {
  await composer.focus();
  await s.press([Key.Control, 'a'], Key.Backspace);
  await until('an empty draft', async () => (await composer.property('value')) === '', 5_000);
}

/**
 * The composer is disabled while the chat (re)loads, and a reload can begin just
 * after a run ends, so wait for both: a ready composer in a loaded chat.
 */
async function composerReady(s, composer) {
  await until('the chat to load and the composer to accept input', async () => {
    const loading = await s.execute(
      "return document.body.innerText.includes('Loading conversation');",
    );
    return !loading && !(await composer.property('disabled'));
  });
}

/**
 * Something that says Chat is still working on this conversation. The composer
 * drops `data-running` when a reply ends, but Chat then checks the saved chat
 * and swaps its messages in, which closes an open link review and replaces every
 * element a step is holding. The status line stays until that is done.
 */
const UNSETTLED = '.coven-run-status, .oc-composer[data-running], .fr-transcript[aria-busy="true"]';

/** Waits for the run, the saved-chat check and any reload after it to finish. */
export async function settled(s, timeout = 60_000) {
  let quiet = 0;
  await until(
    'the reply to finish and its saved chat to load',
    async () => {
      // Two looks in a row, in case a reload starts between the check and the next render.
      quiet = (await s.css(UNSETTLED)).length === 0 ? quiet + 1 : 0;
      return quiet >= 2;
    },
    timeout,
  );
}

/** Waits for the run to finish. It can still end in an error after its last words. */
async function finished(s) {
  await settled(s);
  const errors = await s.css('.coven-error-text');
  if (errors.length) throw new Stop(`The run failed: ${await errors[0].text()}`);
}

/** Sends through the real composer and waits for the reply's marker to render. */
export async function send(s, familiar, text, role, name) {
  const composer = await composerOf(s, familiar);
  await composerReady(s, composer);
  try {
    await composer.click();
    await composer.type(text);
  } catch (error) {
    // A reload that started between the check and the keys disables the
    // composer; nothing was typed, so wait it out and type once more.
    if (!/not interactable|invalid element state/i.test(error.message)) throw error;
    await composerReady(s, composer);
    await clearComposer(s, composer);
    await composer.type(text);
  }
  await (await s.one('button', 'Send')).click();
  // A failed run shows its error; report those words rather than time out.
  await until(
    `the reply's ${role} "${name}"`,
    async () => {
      const errors = await s.css('.coven-error-text');
      if (errors.length) throw new Stop(`The run failed: ${await errors[0].text()}`);
      return (await s.all(role, name)).length > 0;
    },
    120_000,
    250,
  );
  // The reply is on screen; wait for the run to settle so the next send is not a
  // follow-up, and so the next step doesn't act on messages about to be replaced.
  await finished(s);
}

async function reviewParts(s) {
  const review = await s.one('dialog', REVIEW);
  const parts = await review.evaluate(`return {
    host: node.querySelector('.coven-link-review-host')?.textContent ?? null,
    address: node.querySelector('.coven-link-review-address')?.textContent ?? null,
    status: node.querySelector('.coven-link-review-status')?.textContent ?? null,
  };`);
  return { review, ...parts };
}

async function focusedName(s) {
  return s.execute(`const node = document.activeElement;
    return node ? (node.getAttribute('aria-label') || node.textContent || '').replace(/\\s+/g, ' ').trim() : null;`);
}

async function closeReview(s) {
  await s.press(Key.Escape);
  await s.gone('dialog', REVIEW);
}

/** Closes whatever review, sheet or menu a failed step left open. */
async function reset(s) {
  for (let index = 0; index < 3; index += 1) await s.press(Key.Escape).catch(() => undefined);
  // Escape reaches only the focused flow; close whatever is still open by its own control.
  for (let index = 0; index < 3; index += 1) {
    const open = await s.all('dialog').catch(() => []);
    if (!open.length) break;
    const within = open.at(-1);
    const control =
      (await s.all('button', 'Close', { within }).catch(() => []))[0] ??
      (await s.all('button', 'Cancel', { within }).catch(() => []))[0];
    if (!control) break;
    await control.click().catch(() => undefined);
  }
  await s.execute('getSelection()?.removeAllRanges();').catch(() => undefined);
}

/** Runs one row's steps; a failure is recorded on that row and the window is reset. */
async function attempt(s, row, work) {
  try {
    await work();
  } catch (error) {
    row.error = error.message;
    await snapshot(row.id);
    await reset(s);
  }
}

async function copyAddress(s, row, label, expected) {
  const { review } = await reviewParts(s);
  await (await s.one('button', 'Copy address', { within: review })).click();
  await until(
    'the copy status',
    async () => (await reviewParts(s)).status === 'Copied the address.',
  );
  row.expect(`${label}: Copy address status`, (await reviewParts(s)).status, 'Copied the address.');
  row.expect(`${label}: system clipboard after Copy address`, readClipboard(), expected);
}

/** Rows 1, 2 (keyboard part) and 9, and #515's handoff. */
export async function linkRows(s, familiar, opened, requests) {
  const row1 = new Row('504-1', 'Link gestures, copy, review');
  const row2 = new Row('504-2', 'Modality and focus return (keyboard part)');
  const row9 = new Row('504-9', 'IPv6 address');
  const handoff = new Row('515', 'Open hands the exact address to the system browser');
  const results = [row1, row2, row9, handoff];

  try {
    await send(s, familiar, '[[links]] Where are the docs?', 'link', 'Handoff check');
  } catch (error) {
    row1.error = `The reply never rendered: ${error.message}`;
    for (const row of results.slice(1)) row.skipped = true;
    return results;
  }
  const link = () => s.one('link', 'Handoff check');

  await attempt(s, row1, async () => {
    row1.expect(
      'transcript anchors with a live http(s) href',
      (await s.css('.fr-transcript a[href^="http"]')).length,
      0,
    );
    await s.click(await link());
    const parts = await reviewParts(s);
    row1.check('primary click opens the review', Boolean(parts.review));
    row1.expect('review site', parts.host, 'example.com');
    row1.expect('review address', parts.address, ADDRESSES.query);
    await closeReview(s);
    await s.click(await link(), { modifier: Key.Control });
    row1.expect('Ctrl-click opens the review', (await s.all('dialog', REVIEW)).length, 1);
    await (await s.one('button', 'Cancel', { within: (await reviewParts(s)).review })).click();
    await s.gone('dialog', REVIEW);
    await s.click(await link(), { button: 1 });
    row1.expect('middle-click opens the review', (await s.all('dialog', REVIEW)).length, 1);
    await closeReview(s);
    row1.expect('nothing reached the browser from review gestures', opened.received().length, 0);
    await s.click(await link());
    await copyAddress(s, row1, 'query address', ADDRESSES.query);
    await closeReview(s);
  });

  await attempt(s, row2, async () => {
    const anchor = await link();
    await s.click(anchor);
    await reviewParts(s);
    row2.expect('focus when the review opens', await focusedName(s), 'Cancel');
    for (const name of ['Copy address', 'Open', 'Cancel']) {
      await s.press(Key.Tab);
      row2.expect(`Tab moves focus to ${name}`, await focusedName(s), name);
    }
    await closeReview(s);
    row2.expect(
      'Escape closes the review and focus returns to the link',
      await s.isActive(anchor),
      true,
    );

    // A click outside closes the review by design; it must not reach what is behind it.
    await s.click(anchor);
    await reviewParts(s);
    const behind =
      await s.execute(`const composer = document.querySelector('.oc-composer textarea');
      const box = composer.getBoundingClientRect();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      return { hit: composer.contains(document.elementFromPoint(x, y)), x, y, value: composer.value };`);
    row2.expect('the composer behind the review is hit-testable', behind.hit, false);
    const sent = requests();
    await s.actions([
      {
        type: 'pointer',
        id: 'mouse',
        parameters: { pointerType: 'mouse' },
        actions: [
          {
            type: 'pointerMove',
            origin: 'viewport',
            x: Math.round(behind.x),
            y: Math.round(behind.y),
          },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ]);
    await s.release();
    await sleep(500);
    row2.note(
      'review after a click where the composer is',
      (await s.all('dialog', REVIEW)).length ? 'open' : 'closed',
    );
    row2.expect(
      'the composer took focus from that click',
      await s.execute("return Boolean(document.activeElement?.closest('.oc-composer'));"),
      false,
    );
    row2.expect(
      'composer text after that click',
      await s.execute("return document.querySelector('.oc-composer textarea').value;"),
      behind.value,
    );
    row2.expect('model requests after that click', requests(), sent);
    if ((await s.all('dialog', REVIEW)).length === 0) {
      row2.expect(
        'focus returns to the link after the outside click',
        await s.isActive(anchor),
        true,
      );
    } else {
      await closeReview(s);
    }
  });

  await attempt(s, handoff, async () => {
    await s.click(await link());
    await openOnce(s, handoff, opened, ADDRESSES.query);
    await closeReview(s);
    await s.click(await s.one('link', 'Plain address'));
    handoff.expect('review address (plain)', (await reviewParts(s)).address, ADDRESSES.plain);
    await openOnce(s, handoff, opened, ADDRESSES.plain);
    await closeReview(s);
  });

  await attempt(s, row9, async () => {
    await s.click(await s.one('link', 'Loopback six'));
    const parts = await reviewParts(s);
    row9.expect('review site', parts.host, '[::1]:8080');
    row9.expect('review address', parts.address, ADDRESSES.ipv6);
    await copyAddress(s, row9, 'IPv6 address', ADDRESSES.ipv6);
    await openOnce(s, row9, opened, ADDRESSES.ipv6);
    await closeReview(s);
  });
  return results;
}

async function openOnce(s, row, opened, address) {
  const before = opened.received().length;
  const { review } = await reviewParts(s);
  const open = await s.one('button', 'Open', { within: review });
  await open.click();
  try {
    await until('the Open status', async () =>
      ((await review.text()) ?? '').includes('Sent the address to your browser.'),
    );
  } catch {
    row.note('review text after Open', ((await review.text()) ?? '').replace(/\s+/g, ' ').trim());
    row.note('browser launches recorded', opened.received().length - before);
    throw new Error('The review never said "Sent the address to your browser."');
  }
  row.note('Open status', 'Sent the address to your browser.');
  const received = await until(
    'the recorder to receive the address',
    () => {
      const entries = opened.received();
      return entries.length > before ? entries : null;
    },
    20_000,
  );
  row.expect('address the system opener handed to the browser', received[before].address, address);
  row.expect('Open is disabled after one press', await open.attribute('aria-disabled'), 'true');
  await open.click().catch(() => undefined);
  await sleep(3_000);
  row.expect('browser launches after a second press', opened.received().length - before, 1);
}

async function selectText(s, script) {
  return s.execute(`const selection = getSelection(); selection.removeAllRanges();
    const range = document.createRange(); ${script} selection.addRange(range);
    return selection.toString();`);
}

// WebView2 can send fresh Enter presses during the held-key probe. A run
// then reloads the transcript. Select only once the original cell is back.
export async function selectQuoteCell(s) {
  return until(
    'the original table cell after the held-Enter probe',
    () =>
      selectText(
        s,
        `
      if (document.querySelector(${JSON.stringify(UNSETTLED)})) return null;
      const cell = [...document.querySelectorAll('.fr-bubble--familiar td')]
        .find((node) => node.textContent.trim() === 'a | b');
      if (!cell) return null;
      range.selectNodeContents(cell);`,
      ),
    60_000,
  );
}

/** Row 3, the parts a keyboard and a programmatic selection can prove. */
export async function quoteRow(s, familiar, requests) {
  const row = new Row('504-3', 'Quote selection and Enter on the action (keyboard part)');
  try {
    const composer = await composerOf(s, familiar);
    await clearComposer(s, composer);
    const reply = `const bubble = [...document.querySelectorAll('.fr-bubble--familiar')]
        .find((node) => node.textContent.includes('three steps'));`;
    // The resize and Settings can leave this earlier reply above the
    // transcript viewport, even after its link has received focus.
    let previousBounds = null;
    const bounds = await until(
      'both ends of the quote passage to be visible and stable',
      async () => {
        const current = await s.execute(`${reply}
          const first = bubble.querySelector('p');
          const last = bubble.querySelector('li [role="link"]');
          const boxes = [first, last].map(node => node.getBoundingClientRect());
          const visible = [first, last].every((node, i) => {
            const { left, top, width, height } = boxes[i];
            return width > 0 && height > 0 &&
              node.contains(document.elementFromPoint(left + width / 2, top + height / 2));
          });
          if (!visible) {
            bubble.scrollIntoView({ block: 'center', behavior: 'instant' });
            return null;
          }
          return boxes.map(b => Math.round(b.top)).join(':');`);
        const stable = current !== null && current === previousBounds;
        previousBounds = current;
        return stable && current;
      },
      5_000,
    );
    row.note('paragraph and link positions before selection', bounds);
    const passage = `${reply}
      const items = bubble.querySelectorAll('li');
      range.setStart(bubble.querySelector('p'), 0);
      range.setEnd(items[0], items[0].childNodes.length);`;
    // WebKitGTK can select just a newline after the compact table row (#883).
    // Establish the input before judging the action. Only an empty selection
    // gets one more attempt, with the earlier reply brought into view.
    let selected = await selectText(s, passage);
    if (!selected.trim()) {
      row.note('empty first selection before focusing the reply', selected);
      // Scrolling alone can leave the composer focused and the selection
      // empty. Focus the fixture link without activating it, then select
      // between text nodes in its reply instead of block boundaries.
      const link = await s.one('link', 'Handoff check');
      await link.focus();
      row.expect('focus reaches the passage', await s.isActive(link), true);
      selected = await selectText(
        s,
        `const link = document.activeElement;
        const bubble = link.closest('.fr-bubble--familiar');
        const start = bubble.querySelector('p').firstChild;
        const end = link.firstChild;
        range.setStart(start, 0);
        range.setEnd(end, end.length);`,
      );
    }
    row.note('selection across a paragraph break and a list item', selected);
    row.expect(
      'complete quote passage',
      selected.trim().replace(/\s+/g, ' '),
      'The plan has three steps. First, read the source. Handoff check',
    );
    const quote = await s.one('button', 'Quote selection');
    row.check('Quote selection offered', Boolean(quote));
    row.check(
      'the action names whose reply it quotes',
      (await s.all('button', 'Quote selection')).length === 1 &&
        (await s.execute(`return document.body.innerText.includes("from ${familiar}'s reply");`)),
    );
    const sent = requests();
    // The action follows the conversation in the tab order: Tab from whatever precedes it.
    // React may re-render the controls between the lookup and the key press.
    await freshly(async () => {
      // A retry starts over: the attempt before it may have let the passage go.
      if ((await s.all('button', 'Quote selection')).length === 0) await selectText(s, passage);
      const first = await s.one('button', 'Quote selection');
      const previous = await s.execute(
        `const focusable = [...document.querySelectorAll('a[href], button, textarea, input, select, [tabindex]')]
          .filter((node) => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length > 0);
        const index = focusable.indexOf(arguments[0]);
        return index > 0 ? focusable[index - 1] : null;`,
        first,
      );
      row.check('a control precedes the action in the tab order', Boolean(previous));
      row.note(
        'the control before the action',
        await previous.evaluate(
          "return (node.getAttribute('aria-label') || node.textContent || node.tagName).trim().slice(0, 60);",
        ),
      );
      await previous.focus();
      // The control before the action is a link inside the reply. Focusing it can
      // collapse the selection, and WebKitGTK may deliver that selectionchange
      // before or after the Tab below: before, the action rightly lets the passage
      // go (focus is not in it). Select the passage again once focus has settled,
      // so Tab always starts from the link with the passage selected, as it
      // does for a reader who selects and then tabs from there.
      await sleep(250);
      await selectText(s, passage);
      const action = await s.one('button', 'Quote selection');
      row.expect('focus stays on the control before the action', await s.isActive(previous), true);
      await s.press(Key.Tab);
      // Bringing the reply into view scrolls the conversation. WebKitGTK can report
      // that scroll as late as this key press, and "Jump to latest" then joins the tab
      // order between the two. It belongs there, so a reader presses Tab once more.
      const between = await s.execute(
        `const node = document.activeElement;
        return node !== arguments[0] && node?.matches('.coven-jump-latest') ? node.textContent.trim() : null;`,
        action,
      );
      if (between) {
        row.note('a control that joined the tab order before the action', between);
        await s.press(Key.Tab);
      }
      row.expect(
        'Tab reaches the action with the passage still captured',
        await s.isActive(action),
        true,
      );
    });
    // One Enter on the action quotes once, puts the caret in the draft, sends nothing.
    await s.press(Key.Enter);
    await sleep(1_000);
    const value = await composer.property('value');
    row.note('composer after Enter on the action', value);
    row.check(
      'the draft holds one quote of the selection',
      value.startsWith('> ') && value.split('> The plan has three steps.').length === 2,
      value,
    );
    row.check(
      'the quote keeps the line breaks',
      value.includes('>\n> First, read the source.'),
      value,
    );
    row.expect('model requests after Enter on the action (no send)', requests(), sent);
    row.expect('composer focused after quoting', await s.isActive(composer), true);

    // Held Enter: the composer ignores Enter only while it repeats (event.repeat),
    // so this is judged only when the driver marks the later key-downs as repeats.
    await clearComposer(s, composer);
    await selectText(
      s,
      `const bubble = [...document.querySelectorAll('.fr-bubble--familiar')]
        .find((node) => node.textContent.includes('three steps'));
      const items = bubble.querySelectorAll('li');
      range.setStart(bubble.querySelector('p'), 0);
      range.setEnd(items[0], items[0].childNodes.length);`,
    );
    const again = await s.one('button', 'Quote selection');
    await again.focus();
    await s.execute(`window.__enterDowns = [];
      window.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') window.__enterDowns.push(event.repeat);
      }, true);`);
    const before = requests();
    await s.actions([
      {
        type: 'key',
        id: 'keyboard',
        actions: [
          { type: 'keyDown', value: Key.Enter },
          { type: 'pause', duration: 600 },
          { type: 'keyDown', value: Key.Enter },
          { type: 'keyDown', value: Key.Enter },
          { type: 'keyUp', value: Key.Enter },
        ],
      },
    ]);
    await s.release();
    await sleep(1_500);
    const repeats = await s.execute('return window.__enterDowns;');
    row.note('Enter key-downs while held (repeat flag)', repeats);
    if (repeats.length > 1 && repeats.slice(1).every(Boolean)) {
      const held = await composer.property('value');
      row.check(
        'held Enter quotes once',
        held.split('> The plan has three steps.').length === 2,
        held,
      );
      row.expect('model requests after holding Enter (no send)', requests(), before);
    } else {
      row.note(
        'held Enter',
        'not judged here: the driver sent the later key-downs as fresh presses, and a fresh Enter in the composer sends',
      );
      row.note('model requests after those presses', requests() - before);
    }

    await clearComposer(s, composer);
    await settled(s);
    const cell = await selectQuoteCell(s);
    row.note('selection inside one table cell', cell);
    await (await s.one('button', 'Quote selection')).click();
    row.expect('a table cell quotes', await composer.property('value'), '> a | b\n\n');

    await clearComposer(s, composer);
    const across = await selectText(
      s,
      `const bubbles = document.querySelectorAll('.fr-bubble');
      range.setStart(bubbles[0], 0);
      range.setEnd(bubbles[1], bubbles[1].childNodes.length);`,
    );
    row.note('selection across two messages', across.slice(0, 80));
    await sleep(800);
    row.expect(
      'no action offered across two messages',
      (await s.all('button', 'Quote selection')).length,
      0,
    );
    await s.execute('getSelection().removeAllRanges();');
    await clearComposer(s, composer);
  } catch (error) {
    row.error = error.message;
    await snapshot(row.id);
  }
  return row;
}

async function openSettingsGeneral(s) {
  await (await s.one('button', 'Open settings')).click();
  const settings = await s.one('dialog', 'Settings');
  await (await s.one('button', 'General', { within: settings })).click();
  return settings;
}

async function closeSettings(s) {
  await (await s.one('button', 'Close settings')).click();
  // Closing Settings is a step on the way, not something a row judges; if the
  // click has not closed it, Escape does what a person would try next.
  const closed = await s
    .gone('dialog', 'Settings', { timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (!closed) {
    await s.press(Key.Escape);
    await s.gone('dialog', 'Settings');
  }
}

/**
 * Focuses `element` and waits until focus stays there: a dialog that just
 * closed returns focus to its opener a moment later.
 */
async function focusSteadily(s, element) {
  await until(
    'focus to stay on the control',
    async () => {
      await element.focus();
      await sleep(150);
      return s.isActive(element);
    },
    5_000,
  );
}

async function viewport(s) {
  return s.execute(`return {
    width: innerWidth, height: innerHeight,
    pageWidth: document.documentElement.scrollWidth,
  };`);
}

async function resize(s, width, height) {
  await s.windowRect({ width, height });
  return until(
    `a ${width}x${height} window`,
    async () => {
      const size = await viewport(s);
      return Math.abs(size.width - width) <= 2 && Math.abs(size.height - height) <= 40
        ? size
        : null;
    },
    10_000,
  );
}

export async function waitForTableLayout(s) {
  // WebKit can report the new window size while React still shows the wide
  // inspector. Its bounds can hold still long enough to pass all five polls.
  let last = null;
  let steady = 0;
  const settled = Date.now();
  await until(
    'the compact layout to settle at 480x520',
    async () => {
      const now = await s.execute(`
        const shell = document.querySelector(
          '.coven-chat[data-tier="compact"][data-sidebar="closed"][data-inspector="closed"]'
        );
        const thread = shell?.querySelector('.fr-thread');
        const inspector = shell?.querySelector('.fr-inspector');
        if (!thread || !inspector || shell.querySelector('.coven-inspector-resizer')) return null;
        return [thread, inspector].map((el) => {
          const box = el.getBoundingClientRect();
          return [box.left, box.width].map(Math.round).join(',');
        }).join(';');`);
      steady = now !== null && now === last ? steady + 1 : 0;
      last = now;
      return steady >= 5 && Date.now() - settled >= 1_000;
    },
    10_000,
    200,
  );
}

/** Row 5: tables at 480x520 with Larger text. */
export async function tableRow(s, familiar) {
  const row = new Row('504-5', 'Tables and Copy table Markdown at 480x520 with Larger text');
  try {
    const settings = await openSettingsGeneral(s);
    await (
      await settings.evaluate(
        `return node.querySelector('input[name="coven-text-size"][value="larger"]').closest('label');`,
      )
    ).click();
    row.expect(
      'stored text size',
      await s.execute(
        `return JSON.parse(localStorage.getItem('opencoven.chat.preferences.v1') ?? '{}').textSize;`,
      ),
      'larger',
    );
    await closeSettings(s);

    await send(s, familiar, '[[table]] Show me the table.', 'button', 'Expand table');
    const size = await resize(s, 480, 520);
    row.note('viewport after resizing to 480x520', size);
    await waitForTableLayout(s);
    row.note(
      'inspector and its resize handle at 480x520',
      await s.execute(`const aside = document.querySelector('.fr-inspector');
        const handle = document.querySelector('.coven-inspector-resizer');
        const describe = (el) => {
          if (!el) return null;
          const b = el.getBoundingClientRect();
          const c = getComputedStyle(el);
          return {
            rect: [b.left, b.top, b.width, b.height].map(Math.round),
            inert: el.inert, ariaHidden: el.getAttribute('aria-hidden'),
            opacity: c.opacity, visibility: c.visibility, transform: c.transform,
            pointerEvents: c.pointerEvents, zIndex: c.zIndex,
          };
        };
        const strip = [];
        for (let x = 40; x < innerWidth; x += 40) {
          const hit = document.elementFromPoint(x, 260);
          strip.push(x + ':' + (hit ? hit.className.toString().split(' ')[0] || hit.tagName.toLowerCase() : 'none'));
        }
        return {
          inspector: document.querySelector('.coven-chat')?.getAttribute('data-inspector') ?? null,
          aside: describe(aside), handle: describe(handle), hitsAtY260: strip,
        };`),
    );

    const expand = await s.one('button', 'Expand table');
    await expand.click();
    const sheet = await s.one('dialog', 'Expanded table');
    row.expect('focus when the sheet opens', await focusedName(s), 'Copy table Markdown');
    const fit = await sheet.evaluate(`const box = node.getBoundingClientRect();
      const scroller = [...node.querySelectorAll('*')].find((el) => el.scrollWidth > el.clientWidth + 1);
      return {
        inside: box.left >= 0 && box.top >= 0 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5,
        pageWidth: document.documentElement.scrollWidth, width: innerWidth,
        scrollsAcross: Boolean(scroller),
      };`);
    row.expect('the sheet fits the window', fit.inside, true);
    row.check('no horizontal page scroll', fit.pageWidth <= fit.width, fit);
    row.expect('the wide table scrolls across inside the sheet', fit.scrollsAcross, true);

    const copy = await s.one('button', 'Copy table Markdown', { within: sheet });
    await copy.click();
    await until('Copied', async () => (await copy.attribute('data-state')) === 'copied');
    row.expect('system clipboard after Copy table Markdown in the sheet', readClipboard(), TABLE);

    const link = await s.one('link', 'Guide', { within: sheet });
    await link.focus();
    await s.press(Key.Enter);
    const { review, host } = await reviewParts(s);
    row.expect('a link in the sheet opens the review', host, 'docs.example.test');
    row.expect(
      'the review is above the sheet',
      await review.evaluate(`const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));`),
      true,
    );
    await (await s.one('button', 'Copy address', { within: review })).click();
    await until(
      'the copy status',
      async () => (await reviewParts(s)).status === 'Copied the address.',
    );
    row.expect(
      'clipboard after Copy address from the sheet',
      readClipboard(),
      'https://docs.example.test/guide',
    );
    await s.press(Key.Escape);
    await s.gone('dialog', REVIEW);
    row.expect(
      'Escape closes only the review',
      (await s.all('dialog', 'Expanded table')).length,
      1,
    );
    row.expect('focus returns to the link', await s.isActive(link), true);
    await s.press(Key.Escape);
    await s.gone('dialog', 'Expanded table');
    row.expect('focus returns to Expand table', await s.isActive(expand), true);

    const inline = (await s.all('button', 'Copy table Markdown')).at(-1);
    await inline.click();
    await until('Copied', async () => (await inline.attribute('data-state')) === 'copied');
    row.expect('system clipboard after Copy table Markdown in the reply', readClipboard(), TABLE);

    const composer = await composerOf(s, familiar);
    const reach = await composer.evaluate(`const box = node.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight + 0.5 && box.left >= 0 && box.right <= innerWidth + 0.5;`);
    row.expect('composer reachable at 480x520 after closing', reach, true);
  } catch (error) {
    row.error = error.message;
    await snapshot(row.id);
  } finally {
    await resize(s, 1180, 780).catch(() => undefined);
    try {
      const settings = await openSettingsGeneral(s);
      await (
        await settings.evaluate(
          `return node.querySelector('input[name="coven-text-size"][value="default"]').closest('label');`,
        )
      ).click();
      await closeSettings(s);
    } catch {
      // The text size is a convenience for later rows, not part of their evidence.
    }
  }
  return row;
}

/** True once no finite animation or transition is running in the window. */
const SETTLED = `return document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity);`;

/** Row 6, keyboard and in-window pointer parts. */
export async function inspectorRow(s, familiar) {
  const row = new Row('504-6', 'Inspector resize (keyboard part)');
  try {
    await s.execute('getSelection()?.removeAllRanges();');
    await resize(s, 1400, 800);
    const show = await s.all('button', 'Show inspector');
    if (show.length) {
      row.note('inspector at the start of the row', 'closed; pressed Show inspector');
      await s.click(show[0]);
    }
    const handle = await s.one('separator', 'Resize inspector');
    // Since #821 the panel's track and contents animate, and in a CI window
    // the frames can advance in uneven steps. A width a step expects is waited
    // for (up to 5s) and read in whole pixels; whatever it reached is what the
    // row records. Without an expected value, the width is read once the
    // animations report done and two reads 150ms apart agree.
    const read = async () =>
      Math.round(
        await s.execute(
          `return document.querySelector('.fr-inspector').getBoundingClientRect().width;`,
        ),
      );
    const width = async (expected) => {
      if (expected !== undefined) {
        let last;
        await until(
          `the details panel at ${expected}px`,
          async () => {
            last = await read();
            return last === expected;
          },
          5_000,
        ).catch(() => undefined);
        return last;
      }
      await until('the details panel to settle', () => s.execute(SETTLED), 5_000).catch(() =>
        row.note('details panel still animating after 5s', true),
      );
      let last = await read();
      for (let tries = 0; tries < 20; tries += 1) {
        await sleep(150);
        const now = await read();
        if (now === last) break;
        last = now;
      }
      return last;
    };
    row.expect('default width', await width(360), 360);
    row.expect('separator value', await handle.attribute('aria-valuenow'), '360');
    row.expect('separator orientation', await handle.attribute('aria-orientation'), 'vertical');
    await handle.focus();
    // The handle is the panel's inner edge, beside the conversation, so
    // ArrowRight moves it outward and widens the panel.
    await s.press(Key.ArrowRight);
    row.expect('ArrowRight widens by 16px', await width(376), 376);
    await s.press(Key.ArrowLeft);
    row.expect('ArrowLeft narrows by 16px', await width(360), 360);
    await s.press(Key.Home);
    row.note('Home', await width());
    await s.press(Key.End);
    const valuemax = await handle.attribute('aria-valuemax');
    const max = await width(Number(valuemax));
    row.expect('End reaches aria-valuemax', String(max), valuemax);

    await s.press(Key.Home);
    const min = await width();
    const box = await handle.evaluate(
      'const b = node.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 };',
    );
    await s.execute('getSelection()?.removeAllRanges();');
    await s.drag(box, { x: box.x + 100, y: box.y });
    row.note('in-window synthetic drag of 100px (not real pointer capture)', {
      before: min,
      after: await width(),
      selectedText: await s.execute('return getSelection().toString();'),
    });

    await handle.focus();
    await s.press(Key.End);
    row.expect('End at 1400 wide', await width(600), 600);
    let settings = await openSettingsGeneral(s);
    const general = await settings.evaluate('return node.textContent.replace(/\\s+/g, " ");');
    row.check(
      'Settings > General shows the width',
      general.includes('600px'),
      general.slice(0, 400),
    );
    await (await s.one('button', 'Reset inspector width', { within: settings })).click();
    await closeSettings(s);
    row.expect('Reset restores 360px', await width(360), 360);

    await focusSteadily(s, await s.one('separator', 'Resize inspector'));
    await s.press(Key.End);
    row.expect('stored width before narrowing', await width(600), 600);
    // Narrowing folds the rail away, and widening never forces it back open
    // (chat-layout.tsx); the stored width is what must survive the trip.
    const inspectorState = () =>
      s.execute("return document.querySelector('.coven-chat')?.getAttribute('data-inspector');");
    await resize(s, 1000, 800);
    await until(
      'the inspector to fold at 1000px',
      async () => (await inspectorState()) === 'closed',
      10_000,
    );
    row.note('inspector at 1000px wide', await inspectorState());
    const composer = await composerOf(s, familiar);
    row.check(
      'composer reachable at 1000px',
      await composer.evaluate(
        'const b = node.getBoundingClientRect(); return b.right <= innerWidth + 0.5 && b.bottom <= innerHeight + 0.5;',
      ),
    );
    await resize(s, 1400, 800);
    await sleep(1_000);
    row.expect(
      'inspector after widening to 1400px (not forced open)',
      await inspectorState(),
      'closed',
    );
    await s.click(await s.one('button', 'Show inspector'));
    await until(
      'the rail to open',
      async () => (await s.all('separator', 'Resize inspector')).length === 1,
      10_000,
    );
    row.expect('Show inspector opens it at the stored 600px', await width(600), 600);
    settings = await openSettingsGeneral(s);
    const again = await settings.evaluate('return node.textContent.replace(/\\s+/g, " ");');
    row.check('Settings still shows 600px', again.includes('600px'), again.slice(0, 400));
    await closeSettings(s);
  } catch (error) {
    row.error = error.message;
    await snapshot(row.id);
  } finally {
    await resize(s, 1180, 780).catch(() => undefined);
  }
  return row;
}

/** Waits for a reply containing `text`; reports how long, or how long it showed loading. */
export async function conversationLoaded(s, row, text, timeout = 90_000) {
  const started = Date.now();
  try {
    await until(
      `a reply containing "${text}"`,
      () =>
        s.execute(
          "return [...document.querySelectorAll('.fr-bubble--familiar')].some((node) => node.textContent.includes(arguments[0]));",
          text,
        ),
      timeout,
      250,
    );
  } catch {
    const loading = await s.execute(
      "return document.body.innerText.includes('Loading conversation');",
    );
    row.note('conversation still showing "Loading conversation"', loading);
    throw new Error(
      `No reply containing "${text}" after ${timeout / 1000} s (loading shown: ${loading}).`,
    );
  }
  return Date.now() - started;
}

/** Opens a waiting passage, the expanded table and a link review inside it. */
async function openEverything(s, row) {
  await conversationLoaded(s, row, 'three steps');
  await selectText(
    s,
    `const bubble = [...document.querySelectorAll('.fr-bubble--familiar')]
      .find((node) => node.textContent.includes('three steps'));
    range.selectNodeContents(bubble.querySelector('p'));`,
  );
  row.expect(
    'a passage is waiting to be quoted',
    (await s.all('button', 'Quote selection')).length,
    1,
  );
  await s.click((await s.all('button', 'Expand table')).at(-1));
  const sheet = await s.one('dialog', 'Expanded table');
  const link = await s.one('link', 'Guide', { within: sheet });
  await link.focus();
  await s.press(Key.Enter);
  await s.one('dialog', REVIEW);
}

/** Types into a familiar's composer once focus has settled there. */
async function typeDraft(s, familiar, text) {
  const composer = await composerOf(s, familiar);
  await sleep(500);
  await composer.focus();
  await until('the composer to hold focus', () => s.isActive(composer), 5_000);
  await composer.type(text);
  return composer;
}

/** Row 4: switching familiars with a passage, a sheet and a review open. */
export async function switchRow(s, first, second) {
  const row = new Row('504-4', 'Chat-switch isolation');
  const state = async () => ({
    review: (await s.all('dialog', REVIEW)).length,
    sheet: (await s.all('dialog', 'Expanded table')).length,
    quote: (await s.all('button', 'Quote selection')).length,
    chat: (await s.all('textbox', `Message ${second}`)).length ? second : first,
  });
  try {
    await s.chooseFamiliar(second);
    const typed = await (await typeDraft(s, second, 'Draft kept for later')).property('value');
    row.note(`${second}'s draft as the composer showed it after typing`, typed);
    await s.chooseFamiliar(first);
    const probe = await typeDraft(s, first, 'Probe');
    row.note(`${first}'s composer after typing "Probe"`, await probe.property('value'));
    await clearComposer(s, probe);
    await openEverything(s, row);
    row.note('open before switching', await state());

    // Ctrl+[ and Ctrl+] step familiars, but not while a dialog is open
    // (shellChord in rail-shortcuts.ts), so with the review open nothing moves.
    await s.press([Key.Control, ']']);
    await sleep(1_000);
    row.expect('Ctrl+] with the review and sheet open', await state(), {
      review: 1,
      sheet: 1,
      quote: 1,
      chat: first,
    });

    // The rail: each click first closes one open layer, then the next switches.
    const target = await s.execute(
      `const row = [...document.querySelectorAll('button.coven-agent-row')].find((b) => { const label = b.getAttribute('aria-label') ?? ''; return label === arguments[0] || (label.startsWith(arguments[0]) && /^ \\([^()]+\\)$/.test(label.slice(arguments[0].length))); });
      // The row's label may carry its state, such as "(unsent draft)" (#808).
      // The avatar: outside compact windows the list folds to it, and the
      // row's centre lies under the details panel.
      const box = row.querySelector('.coven-agent-face').getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };`,
      second,
    );
    let now = await state();
    for (let click = 1; click <= 3 && now.chat !== second; click += 1) {
      await s.clickPoint(target.x, target.y);
      await sleep(800);
      now = await state();
      row.note(`after click ${click} on ${second} in the rail`, now);
    }
    row.expect('switched by the rail', now.chat, second);
    row.expect('review after the switch', now.review, 0);
    row.expect('sheet after the switch', now.sheet, 0);
    row.expect('waiting quote after the switch', now.quote, 0);
    // Isolation means the draft is what that chat held before; how WebDriver's
    // typing reached it is recorded above, not judged here.
    row.expect(
      'the other chat kept its draft',
      await (await composerOf(s, second)).property('value'),
      typed,
    );
    row.note('focus after the switch', await focusedName(s));
    await clearComposer(s, await composerOf(s, second));

    // With nothing open, the keyboard switch works.
    await s.execute('document.activeElement?.blur();');
    await s.press([Key.Control, '[']);
    await until(
      'Ctrl+[ to step back',
      async () => (await s.all('textbox', `Message ${first}`)).length === 1,
      10_000,
    );
    row.note('Ctrl+[ with nothing open', `stepped back to ${first}`);
  } catch (error) {
    row.error = error.message;
    await snapshot(row.id);
    await reset(s);
    await s.chooseFamiliar(first).catch(() => undefined);
  }
  return row;
}

/** Row 8: only navigation and preferences, a numeric width, and no conversation text. */
export async function storageRow(s) {
  const row = new Row('504-8', 'Preference-only storage (per SECURITY.md)');
  try {
    const stored = await s.executeAsync(`const done = arguments[arguments.length - 1];
      const local = {};
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        local[key] = localStorage.getItem(key);
      }
      const session = sessionStorage.length;
      const finish = (databases) => done({ local, session, databases });
      if (indexedDB.databases) indexedDB.databases().then((list) => finish(list.map((db) => db.name)), () => finish('unreadable'));
      else finish('unsupported');`);
    // SECURITY.md: the window keeps only the selected familiar (navigation) and
    // Settings choices (preferences) in localStorage. #504's row names only the latter.
    const keys = Object.keys(stored.local).sort();
    row.note('localStorage keys', keys);
    row.check(
      'only the navigation and preferences keys',
      keys.every((key) =>
        ['opencoven.chat.navigation.v1', 'opencoven.chat.preferences.v1'].includes(key),
      ) && keys.includes('opencoven.chat.preferences.v1'),
      keys,
    );
    if (stored.local['opencoven.chat.navigation.v1']) {
      const navigation = JSON.parse(stored.local['opencoven.chat.navigation.v1']);
      row.expect('navigation fields', Object.keys(navigation).sort(), ['familiarId', 'sessionId']);
    }
    const preferences = JSON.parse(stored.local['opencoven.chat.preferences.v1']);
    row.note('stored preferences', preferences);
    row.expect('inspectorWidth is a number', typeof preferences.inspectorWidth, 'number');
    row.expect('sessionStorage entries', stored.session, 0);
    row.note('IndexedDB databases', stored.databases);
    if (Array.isArray(stored.databases)) row.expect('IndexedDB databases', stored.databases, []);
    const text = JSON.stringify(stored);
    for (const needle of [
      'example.com',
      'example.test',
      '[::1]',
      'three steps',
      'Field',
      'wide-',
      'Draft kept',
    ]) {
      row.expect(`stored text containing "${needle}"`, text.includes(needle), false);
    }
  } catch (error) {
    row.error = error.message;
    await snapshot(row.id);
  }
  return row;
}

/** The folder the familiar's engine works in, as Chat shows it under the thread. */
async function familiarFolder(s) {
  const line = await s.execute(
    "return [...document.querySelectorAll('body *')].find((node) => node.childElementCount === 0 && /^(Chat project|Familiar workspace): /.test(node.textContent))?.textContent ?? '';",
  );
  const folder = line.replace(/^(Chat project|Familiar workspace): /, '');
  if (!folder) throw new Error("Chat did not show the familiar's folder.");
  return folder;
}

/**
 * A familiar asks for permission. The engine really is asked to write a real
 * file on every turn here, so the file itself says what each turn could do. The
 * file goes in the familiar's own folder: an engine may refuse paths outside it
 * even with access, and that is not what this row is about.
 */
export async function approvalRow(s, familiar) {
  const row = new Row('approval', 'A familiar asks; one allowed turn writes, and the log says so');
  const heading = `${familiar} asks for permission`;
  const bodyHas = (text) =>
    s.execute('return document.body.innerText.includes(arguments[0]);', text);
  try {
    await s.chooseFamiliar(familiar);
    await composerOf(s, familiar);
    const folder = await familiarFolder(s);
    row.note("the familiar's folder", folder);
    const allowedProof = resolve(join(folder, 'approval-allowed.txt'));
    const declinedProof = resolve(join(folder, 'approval-declined.txt'));
    await send(s, familiar, `[[ask ${allowedProof}]] Write the proof file.`, 'heading', heading);
    row.expect('the read-only turn wrote the file', existsSync(allowedProof), false);
    const [summary] = await s.css('.coven-approval-summary');
    row.expect('the dialog shows the request', await summary.text(), APPROVAL_SUMMARY);
    row.expect(
      'the request block reads as prose',
      await bodyHas('coven-permission-request'),
      false,
    );

    await (await s.one('button', 'Allow once')).click();
    await until(
      'the allowed turn to report',
      async () => {
        const errors = await s.css('.coven-error-text');
        if (errors.length) throw new Stop(`The run failed: ${await errors[0].text()}`);
        const refused = await s.execute(
          "return document.body.innerText.split('\\n').find((line) => line.includes(arguments[0])) ?? '';",
          APPROVAL_REFUSED,
        );
        if (refused) throw new Stop(refused);
        return bodyHas(APPROVAL_DONE);
      },
      120_000,
      250,
    );
    await finished(s);
    row.check('the allowed turn wrote the file', existsSync(allowedProof));
    row.expect('the dialog is gone', (await s.all('button', 'Allow once')).length, 0);
    row.check(
      'the thread says the turn had access',
      await bodyHas('You allowed this turn to change files'),
    );
    row.check('the thread shows the click', await bodyHas(`Allowed: ${APPROVAL_SUMMARY}`));

    // Access ended with that turn: the next one is refused and has to ask again.
    await send(s, familiar, `[[ask ${declinedProof}]] Write another.`, 'heading', heading);
    row.expect('the next turn wrote the file', existsSync(declinedProof), false);
    await (await s.one('button', 'Decline')).click();
    await until('the decline to show in the thread', () =>
      bodyHas(`You declined this request: ${APPROVAL_SUMMARY}`),
    );
    row.expect('declining wrote the file', existsSync(declinedProof), false);
    row.expect('the dialog is gone after declining', (await s.all('button', 'Decline')).length, 0);

    const settings = await openSettingsGeneral(s);
    await (await s.one('button', 'Access', { within: settings })).click();
    const log = await s.one('list', 'Permission log, newest first', { within: settings });
    // Not text(): msedgedriver returns only what is on screen, and the oldest
    // entries sit below the fold of the Settings panel.
    const text = await log.property('innerText');
    row.note('permission log', text);
    for (const line of [
      `${familiar} asked: ${APPROVAL_SUMMARY}`,
      `Allowed on this computer for ${familiar}: ${APPROVAL_SUMMARY}`,
      `${familiar} used Write`,
      `${familiar}'s allowed turn finished.`,
      `Declined on this computer for ${familiar}: ${APPROVAL_SUMMARY}`,
    ]) {
      row.check(`the log says "${line}"`, text.includes(line), text);
    }
    await closeSettings(s);
  } catch (error) {
    row.error = error.message;
    await snapshot(row.id);
    // Settings left open would cover the next row's targets; that row
    // should fail on its own merits, not on this one's leftovers.
    const open = await s.all('dialog', 'Settings').catch(() => []);
    if (open.length) await closeSettings(s).catch(() => {});
  }
  return row;
}

/**
 * Exercise actual writes and check that even a reply carrying a legacy request
 * offers no approval. Use a disposable directory outside the workspace for
 * full access. Published read-only builds retain their original expectation.
 */
export async function defaultAccessRow(s, familiar, fullAccess) {
  const row = fullAccess
    ? new Row('full-access', 'Familiar turns write outside the workspace without asking')
    : new Row('asking-off', 'A read-only turn writes nothing and asks for nothing');
  const bodyHas = (text) =>
    s.execute('return document.body.innerText.includes(arguments[0]);', text);
  const nothingOffered = async (when) => {
    // Chat reads for requests when a run ends, so give that a moment to show one.
    await sleep(1_500);
    row.expect(`Allow once is offered ${when}`, (await s.all('button', 'Allow once')).length, 0);
    row.expect(`Decline is offered ${when}`, (await s.all('button', 'Decline')).length, 0);
    row.expect(`a request is shown ${when}`, (await s.css('.coven-approval-summary')).length, 0);
    row.expect(
      `the sidebar says "Asks permission" ${when}`,
      await bodyHas('Asks permission'),
      false,
    );
  };
  let proofDirectory;
  try {
    await s.chooseFamiliar(familiar);
    await composerOf(s, familiar);
    const workspace = await familiarFolder(s);
    proofDirectory = fullAccess ? mkdtempSync(join(tmpdir(), 'chat-full-access-')) : undefined;
    const folder = proofDirectory ?? workspace;
    row.note("the familiar's folder", workspace);
    row.note('proof folder', folder);
    const checkWrite = (proof, label) => {
      row.expect(label, existsSync(proof), fullAccess);
      if (fullAccess)
        row.expect('the proof file contents', readFileSync(proof, 'utf8'), 'allowed turn\n');
    };

    const proof = resolve(join(folder, 'default-access.txt'));
    await send(
      s,
      familiar,
      writeProofPrompt(proof, 'Write the proof file.'),
      'heading',
      APPROVAL_NO_NOTE,
    );
    checkWrite(proof, 'the first turn wrote the file');
    await nothingOffered('after the first turn');

    const unasked = resolve(join(folder, 'default-access-unasked.txt'));
    await send(
      s,
      familiar,
      writeProofPrompt(unasked, '[[request anyway]] Write another.'),
      'heading',
      APPROVAL_UNASKED,
    );
    checkWrite(unasked, 'the continued turn wrote the file');
    await nothingOffered('after a reply carrying a request');
    row.expect(
      'the request block reads as prose',
      await bodyHas('coven-permission-request'),
      false,
    );
    const ledger = await s.executeAsync(`const done = arguments[arguments.length - 1];
      window.__TAURI_INTERNALS__.invoke('coven_runtime_permission_log').then(
        (entries) => done(JSON.stringify(entries)),
        (error) => done('unreadable: ' + String(error)),
      );`);
    row.expect('the host filed or logged', ledger, '[]');

    const settings = await openSettingsGeneral(s);
    await (await s.one('button', 'Access', { within: settings })).click();
    await until(
      'Settings to show Access',
      async () => (await s.css('.coven-access-hero')).length === 1,
    );
    const access = await settings.property('innerText');
    row.expect(
      'Settings reports default full access',
      access.includes('Familiar chats run with full access as your user account.'),
      fullAccess,
    );
    row.expect(
      'Settings shows a permission log',
      access.toLowerCase().includes('permission log'),
      false,
    );
    await closeSettings(s);
  } catch (error) {
    row.error = error.message;
    await snapshot(row.id);
    const open = await s.all('dialog', 'Settings').catch(() => []);
    if (open.length) await closeSettings(s).catch(() => {});
  } finally {
    if (proofDirectory) rmSync(proofDirectory, { recursive: true, force: true });
  }
  return row;
}

/** Sets Settings › Model › Model rounds as a person would. */
async function setModelRounds(s, row, value) {
  await (await s.one('button', 'Open settings')).click();
  const settings = await s.one('dialog', 'Settings');
  await (await s.one('button', 'Model', { within: settings })).click();
  const field = await s.one('textbox', 'Model rounds', { within: settings });
  await field.click();
  await s.press([Key.Control, 'a'], Key.Backspace);
  await field.type(value);
  row.expect(`Model rounds reads ${value}`, await field.property('value'), value);
  await closeSettings(s);
}

/**
 * Run budgets (#654): with one model round allowed, a reply that needs a second
 * stops as Unfinished, keeps its saved tool result, and Continue saved work
 * finishes it from that result.
 */
export async function runBudgetRow(s, familiar) {
  const row = new Row(
    'run-budget',
    'A reply stops at its model-round allowance and continues from saved work',
  );
  const bodyHas = (text) =>
    s.execute('return document.body.innerText.includes(arguments[0]);', text);
  let folder;
  let narrowed = false;
  try {
    await s.chooseFamiliar(familiar);
    await composerOf(s, familiar);
    folder = mkdtempSync(join(tmpdir(), 'chat-run-budget-'));
    const proof = resolve(join(folder, 'one-round.txt'));
    writeFileSync(proof, 'one round\n');
    await setModelRounds(s, row, '1');
    narrowed = true;
    await send(s, familiar, loopPrompt(proof), 'button', 'Continue saved work');
    row.check(
      'the notice names the exhausted allowance',
      await bodyHas('Unfinished: model-round allowance exhausted (1/1)'),
    );
    row.expect('a second round ran', await bodyHas(LOOP_SECOND_ROUND), false);
    await (await s.one('button', 'Continue saved work')).click();
    await until(
      'the continuation to finish from the saved result',
      async () => {
        // The run can still end in an error after its last words, so look for one once it's over.
        const over = (await s.css(UNSETTLED)).length === 0;
        const errors = await s.css('.coven-error-text');
        if (errors.length) throw new Stop(`The continuation failed: ${await errors[0].text()}`);
        if (await bodyHas(LOOP_NOTHING_SAVED)) throw new Stop(LOOP_NOTHING_SAVED);
        return over && bodyHas(LOOP_DONE);
      },
      120_000,
      250,
    );
    row.expect(
      'Continue saved work is still offered',
      (await s.all('button', 'Continue saved work')).length,
      0,
    );
    row.expect('the Unfinished notice remains', await bodyHas('Unfinished: model-round'), false);
  } catch (error) {
    row.error = error.message;
    await snapshot(row.id);
    const open = await s.all('dialog', 'Settings').catch(() => []);
    if (open.length) await closeSettings(s).catch(() => {});
  } finally {
    if (narrowed) await setModelRounds(s, row, '50').catch(() => {});
    if (folder) rmSync(folder, { recursive: true, force: true });
  }
  return row;
}

/** Row 1's right-click part, last because a native menu can hold input. */
export async function rightClickRow(s, familiar, opened) {
  const row = new Row('504-1-context', 'Right-click on a link (partial)');
  try {
    const before = opened.received().length;
    await s.chooseFamiliar(familiar);
    await conversationLoaded(s, row, 'three steps');
    const link = (await s.all('link', 'Handoff check')).at(-1);
    await link.evaluate(`window.__linkEvents = [];
      for (const type of ['mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu']) {
        node.addEventListener(type, (event) => window.__linkEvents.push(type + ':' + event.button), true);
      }`);
    await s.click(link, { button: 2 });
    await sleep(1_500);
    const events = await s.execute('return window.__linkEvents;');
    row.note('events the link received', events);
    if (events.includes('click:0')) {
      // A real right-button release sends no primary click. This driver does,
      // so whatever the review does next says nothing about a person's right-click.
      row.notJudged =
        'WebKitWebDriver followed the right press with mouseup and click for the primary button.';
      await s.press(Key.Escape);
      return row;
    }
    row.expect('right-click opens the review', (await s.all('dialog', REVIEW)).length, 0);
    row.expect('right-click reaches the browser', opened.received().length - before, 0);
    row.note('native menu contents', 'not observable through WebDriver; hand-run');
    await s.press(Key.Escape);
  } catch (error) {
    row.error = error.message;
    await snapshot(row.id);
  }
  return row;
}

/** Set by the AppImage runtime to describe the image Chat runs from. */
const IMAGE_RUNTIME = ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD'];

/**
 * #525: an AppImage points library, plugin and data paths into its image so
 * Chat finds what it bundles. The programs Chat starts are the user's own and
 * must get the environment Chat was launched with. The browser **Open** started
 * is the one the suite can see; Coven and its installers go through the same
 * native helper. Linux only. `app` is Chat's own environment, `launch` the one
 * the suite started it with.
 */
export function launchEnvironmentRow(opened, app, launch) {
  const row = new Row('525', 'Programs Chat starts get the environment it was launched with');
  try {
    const image = app?.APPDIR;
    row.note('Chat runs from', image ? `an AppImage at ${image}` : 'its installed files');
    const received = opened.received().at(-1)?.env;
    row.check('the browser Chat started recorded what it received', Boolean(received));
    row.expect(
      "the AppImage runtime's variables the browser received",
      IMAGE_RUNTIME.filter((key) => key in received),
      [],
    );
    const inside = (entry) => entry === image || entry.startsWith(`${image}/`);
    row.expect(
      'variables pointing into the image',
      image ? Object.keys(received).filter((key) => received[key].split(':').some(inside)) : [],
      [],
    );
    for (const key of ['LD_LIBRARY_PATH', 'GDK_BACKEND', 'GTK_THEME']) {
      row.expect(`${key} as Chat was launched with it`, received[key] ?? null, launch[key] ?? null);
    }
    row.note('PATH as Chat was launched with it', received.PATH === launch.PATH);
  } catch (error) {
    row.error = error.message;
  }
  return row;
}
