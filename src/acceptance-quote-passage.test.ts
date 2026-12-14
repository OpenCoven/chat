// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';

const rows = '../scripts/packaged-acceptance/rows.mjs';
const { quoteRow, selectQuoteCell } = await import(rows);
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
