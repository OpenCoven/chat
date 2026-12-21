import { expect, test } from 'vitest';

const rows = '../scripts/native-acceptance/rows.mjs';
const { runPending } = await import(rows);

test('native readiness waits through Stop and the saved chat check', () => {
  expect(runPending({ role: 'button', name: 'Stop run' })).toBe(true);
  expect(runPending({ role: 'button', name: 'Send unavailable while checking saved chat' })).toBe(
    true,
  );
  expect(runPending({ role: 'button', name: 'Send' })).toBe(false);
  expect(runPending({ role: 'text', name: 'Stop run' })).toBe(false);
});
