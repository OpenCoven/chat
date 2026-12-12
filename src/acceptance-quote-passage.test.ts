import { expect, test, vi } from 'vitest';

const rows = '../scripts/packaged-acceptance/rows.mjs';
const { quoteRow } = await import(rows);
const passage = 'The plan has three steps.\n\nFirst, read the source.\n\nHandoff check';

// Drive the real row up to the first action lookup. A missing action after
// a valid selection must fail immediately, without another selection.
async function setup(...selections: string[]) {
  const composer = { focus: vi.fn(), property: async () => '' };
  const action = vi.fn(() => {
    throw new Error('action unavailable');
  });
  const select = vi.fn((_script: string) => selections.shift());
  const session = {
    press: vi.fn(),
    one: async (role: string) => (role === 'textbox' ? composer : action()),
    execute: async (script: string) => {
      if (script.includes('selection.addRange')) return select(script);
      throw new Error('unexpected script');
    },
  };
  const row = await quoteRow(session, 'Sage', vi.fn());
  return { action, select, row };
}

test('records the WebKitGTK newline and establishes the passage before looking for the action', async () => {
  const { action, select, row } = await setup('\n', passage);
  expect(select).toHaveBeenCalledTimes(2);
  expect(select.mock.calls[0]?.[0]).not.toContain('scrollIntoView');
  expect(select.mock.calls[1]?.[0]).toContain('scrollIntoView');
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
  const { action, select, row } = await setup(passage, passage);
  expect(select).toHaveBeenCalledOnce();
  expect(action).toHaveBeenCalledOnce();
  expect(row.error).toBe('action unavailable');
});
