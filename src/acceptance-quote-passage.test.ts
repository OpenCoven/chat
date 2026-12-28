// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';

const rows = '../scripts/packaged-acceptance/rows.mjs';
const { quoteRow, runBudgetRow, selectQuoteCell, send, settled } = await import(rows);
const passage = 'The plan has three steps.\n\nFirst, read the source.\n\nHandoff check';

// Drive the real row up to the first action lookup. A missing action after
// a valid selection must fail immediately, without another selection.
async function setup(...selections: string[]) {
  const composer = { focus: vi.fn(), property: async () => '' };
  const action = vi.fn(() => {
    throw new Error('action unavailable');
  });
  const link = { focus: vi.fn() };
  const select = vi.fn((_script: string) => selections.shift());
  // The earlier reply starts above the viewport, then shifts once more.
  const positions = [null, '10:20', '12:22', '12:22'];
  const measure = vi.fn(() => positions.shift());
  const session = {
    press: vi.fn(),
    one: async (role: string, name: string) => {
      if (role === 'textbox') return composer;
      if (role === 'link' && name === 'Handoff check') return link;
      return action();
    },
    isActive: async (node: unknown) => node === link && link.focus.mock.calls.length === 1,
    execute: async (script: string) => {
      if (script.includes('elementFromPoint')) return measure();
      if (script.includes('selection.addRange')) return select(script);
      throw new Error('unexpected script');
    },
  };
  const row = await quoteRow(session, 'Sage', vi.fn());
  return { action, select, row, link, measure };
}

test('records the WebKitGTK newline and establishes the passage before looking for the action', async () => {
  const { action, select, row, link } = await setup('\n', passage);
  expect(select).toHaveBeenCalledTimes(2);
  expect(link.focus).toHaveBeenCalledOnce();
  expect(link.focus.mock.invocationCallOrder[0]).toBeLessThan(
    select.mock.invocationCallOrder[1] ?? 0,
  );
  // Execute the actual WebDriver probe. Neither the next list item nor
  // the controls surrounding the reply should be part of the range.
  const script = select.mock.calls[1]?.[0];
  if (!script) throw new Error('No second selection');
  const bubble = document.createElement('div');
  bubble.className = 'fr-bubble--familiar';
  bubble.innerHTML = `<p>The plan has three steps.</p>\n\n<p>First, read the source.</p>\n\n<ul><li><span role="link" tabindex="0">Handoff check</span></li><li>Plain address</li></ul>`;
  document.body.append(bubble);
  try {
    bubble.querySelector('span')?.focus();
    expect(new Function(script)()).toBe(passage);
    const range = document.getSelection()?.getRangeAt(0);
    expect(range?.startContainer).toBe(bubble.querySelector('p')?.firstChild);
    expect(range?.endContainer).toBe(bubble.querySelector('span')?.firstChild);
  } finally {
    document.getSelection()?.removeAllRanges();
    bubble.remove();
  }
  expect(action).toHaveBeenCalledOnce();
  expect(row.error).toBe('action unavailable');
  expect(row.observations).toContainEqual(expect.objectContaining({ value: '\n' }));
  expect(row.observations).toContainEqual(expect.objectContaining({ value: passage }));
});

test.each([['\n', '\n'], ['\n', 'wrong words'], ['First, read the source.']])(
  'rejects persistent whitespace or incomplete text starting with %j',
  async (...samples) => {
    const { action, select, row } = await setup(...samples);
    expect(action).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledTimes(samples.length);
    expect(row.error).toContain('complete quote passage');
  },
);

test('keeps a missing action visible after the first valid selection', async () => {
  const { action, select, row, link } = await setup(passage, passage);
  expect(link.focus).not.toHaveBeenCalled();
  expect(select).toHaveBeenCalledOnce();
  expect(action).toHaveBeenCalledOnce();
  expect(row.error).toBe('action unavailable');
});

test('requires two stable visible samples before making any selection', async () => {
  const { measure, select } = await setup(passage);
  expect(measure).toHaveBeenCalledTimes(4);
  expect(measure.mock.invocationCallOrder[3]).toBeLessThan(select.mock.invocationCallOrder[0] ?? 0);
});

test('waits for the real table cell across a held-Enter send and transcript reload', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  try {
    const table =
      '<table class="fr-bubble--familiar"><tbody><tr><td>a | b</td></tr></tbody></table>';
    const frames = [`<div class="oc-composer" data-running></div>${table}`, '', table];
    const execute = vi.fn((script: string) => {
      container.innerHTML = frames.shift() ?? '';
      return new Function(script)();
    });
    await expect(selectQuoteCell({ execute })).resolves.toBe('a | b');
    expect(execute).toHaveBeenCalledTimes(3);
    expect(document.getSelection()?.getRangeAt(0).startContainer).toBe(
      container.querySelector('td'),
    );
  } finally {
    document.getSelection()?.removeAllRanges();
    container.remove();
  }
});

// What the window shows once a reply ends (#1122): the composer stops saying it
// is running while Chat checks the saved chat, and only then are the messages
// replaced. A link pressed in between opens a review that closes at once.
const reply = '<div class="fr-bubble--familiar"><span role="link">Handoff check</span></div>';
const composerBox = '<div class="oc-composer"></div>';
const phases = {
  running: `<div class="oc-composer" data-running></div>${reply}<p class="coven-run-status">Responding</p>`,
  checking: `${composerBox}${reply}<p class="coven-run-status">Checking Astra’s saved chat…</p>`,
  loading: `${composerBox}<div class="fr-transcript" aria-busy="true"></div>`,
  saved: `${composerBox}<div class="fr-transcript" aria-busy="false">${reply}</div>`,
};

function windowShowing(...frames: string[]) {
  const container = document.createElement('div');
  document.body.append(container);
  const session = {
    shown: '',
    css: async (selector: string) => {
      session.shown = frames.length > 1 ? (frames.shift() ?? '') : (frames[0] ?? '');
      container.innerHTML = session.shown;
      return [...container.querySelectorAll(selector)];
    },
    all: async () => ['link'],
    execute: async () => false,
    one: async () => ({
      click: async () => undefined,
      type: async () => undefined,
      property: async () => false,
    }),
  };
  return { session, done: () => container.remove() };
}

test('a reply is settled only once its saved chat is on screen', async () => {
  const { running, checking, loading, saved } = phases;
  const { session, done } = windowShowing(running, checking, checking, saved, loading, saved);
  try {
    await settled(session);
    expect(session.shown).toBe(saved);
    // One quiet look between the check and a reload isn't enough.
    expect(await session.css('[aria-busy="true"]')).toHaveLength(0);
  } finally {
    done();
  }
});

test('send waits out the saved-chat check, so the next step holds the final messages', async () => {
  const { running, checking, saved } = phases;
  // The first look is send's own check for a failed run.
  const { session, done } = windowShowing(running, running, checking, checking, saved);
  try {
    await send(session, 'Astra', 'Where are the docs?', 'link', 'Handoff check');
    expect(session.shown).toBe(saved);
  } finally {
    done();
  }
});

test('send reports a run that fails after its reply is on screen', async () => {
  const { running, checking } = phases;
  const failed = `${composerBox}${reply}<p class="coven-error-text">Engine stopped</p>`;
  const { session, done } = windowShowing(running, running, checking, failed);
  const css = session.css;
  session.css = async (selector: string) =>
    (await css(selector)).map((node) =>
      Object.assign(node, { text: async () => node.textContent ?? '' }),
    );
  try {
    await expect(
      send(session, 'Astra', 'Where are the docs?', 'link', 'Handoff check'),
    ).rejects.toThrow('The run failed: Engine stopped');
  } finally {
    done();
  }
});

test('the quoted cell is not selected while its chat is still being checked', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  try {
    const table =
      '<table class="fr-bubble--familiar"><tbody><tr><td>a | b</td></tr></tbody></table>';
    const frames = [
      `${composerBox}<p class="coven-run-status">Checking Astra’s saved chat…</p>${table}`,
      table,
    ];
    const execute = vi.fn((script: string) => {
      container.innerHTML = frames.shift() ?? '';
      return new Function(script)();
    });
    await expect(selectQuoteCell({ execute })).resolves.toBe('a | b');
    expect(execute).toHaveBeenCalledTimes(2);
  } finally {
    document.getSelection()?.removeAllRanges();
    container.remove();
  }
});

test('a continuation that fails as it ends fails the run-budget row', async () => {
  // The reply's last words are on screen before the run reports its error.
  const screens = [
    `${composerBox}<p class="coven-run-status">Responding</p>`,
    `${composerBox}<p class="coven-error-text">Engine stopped</p>`,
  ];
  const container = document.createElement('div');
  document.body.append(container);
  let continued = false;
  const control = {
    click: async () => undefined,
    type: async () => undefined,
    property: async () => '1',
    text: async () => 'Engine stopped',
  };
  const session = {
    chooseFamiliar: async () => undefined,
    press: async () => undefined,
    gone: async () => undefined,
    css: async (selector: string) => {
      container.innerHTML = continued ? (screens[0] ?? '') : composerBox;
      return [...container.querySelectorAll(selector)].map(() => control);
    },
    all: async (_role: string, name: string) =>
      name === 'Continue saved work' && !continued ? [control] : [],
    one: async (_role: string, name: string) =>
      name === 'Continue saved work'
        ? {
            ...control,
            click: async () => {
              continued = true;
            },
          }
        : { ...control, property: async (key: string) => (key === 'disabled' ? false : '1') },
    execute: async (_script: string, text?: string) => {
      if (!text) return false;
      // Each look at the text after Continue saved work is one step nearer the end.
      if (continued && screens.length > 1) screens.shift();
      const words = continued
        ? 'The saved work is finished.'
        : 'Unfinished: model-round allowance exhausted (1/1)';
      return words.includes(text);
    },
  };
  try {
    const row = await runBudgetRow(session, 'Astra');
    expect(row.error).toBe('The continuation failed: Engine stopped');
  } finally {
    container.remove();
  }
});
