import { expect, test, vi } from 'vitest';

const modulePath = '../scripts/native-acceptance/rows.mjs';
const { Row, withJapaneseInput } = await import(modulePath);

test('a failed native read in the quote test releases the Japanese input source before the next row', async () => {
  const ime = { japanese: '00000411', latin: '00000409', off: 'imeoff' };
  const sources: string[] = [];
  const native = {
    call: async ({ source }: { source: string }) => {
      sources.push(source);
      return { ok: true };
    },
  };
  const app = { key: vi.fn() };
  const failure = new Error('helper did not answer tree in 60000ms');
  const row = new Row('504-3', 'Quote');
  await expect(
    withJapaneseInput({ app, native }, row, ime, async () => {
      throw failure;
    }),
  ).rejects.toBe(failure);
  expect(sources).toEqual([ime.japanese, ime.latin]);
  expect(app.key).toHaveBeenCalledWith(ime.off);
});

test('a cleanup failure is recorded alongside the original quote failure', async () => {
  const first = new Error('tree unavailable');
  const native = {
    call: vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error('layout unavailable')),
  };
  const app = { key: vi.fn().mockRejectedValueOnce(new Error('key unavailable')) };
  const row = new Row('504-3', 'Quote');
  await expect(
    withJapaneseInput(
      { app, native },
      row,
      { japanese: 'ja', latin: 'en', off: 'imeoff' },
      async () => {
        throw first;
      },
    ),
  ).rejects.toBe(first);
  expect(row.failures).toBe(2);
  expect(row.observations.filter((o: { ok?: boolean }) => o.ok === false)).toEqual([
    expect.objectContaining({ value: { ok: false, error: 'layout unavailable' } }),
    expect.objectContaining({ value: 'key unavailable' }),
  ]);
});
