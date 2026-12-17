import { expect, test } from 'vitest';

const modulePath = '../scripts/native-acceptance/rows.mjs';
const { Row, browserSnapshot, expectBrowsers } = await import(modulePath);

const firefox = {
  browser: 'firefox',
  pid: 1856,
  parent: 77,
  parentName: 'OpenCoven-Chat.exe',
  command: String.raw`"C:\Users\PrivateUser\Firefox Browser\firefox.exe" -headless -profile "C:\Private Profile" -url https://private.invalid/secret?key=token`,
};

function report(before: object[], after: object[]) {
  const row = new Row('504-1', 'Link gestures');
  expectBrowsers(row, 'browser processes', browserSnapshot(before), browserSnapshot(after));
  return JSON.parse(JSON.stringify({ status: row.status, observations: row.observations }));
}

test('a simulated Chat launch fails with only allowlisted process evidence', () => {
  const result = report([], [firefox]);
  expect(result).toEqual({
    status: 'failed',
    observations: [
      { label: 'browser processes', value: ['firefox:1856'], expected: [], ok: false },
      {
        label: 'browser processes (process evidence)',
        value: {
          appeared: [
            {
              browser: 'firefox',
              pid: 1856,
              parent: 77,
              parentName: 'opencoven-chat',
              command: 'firefox -headless -url [redacted]',
            },
          ],
          disappeared: [],
        },
      },
    ],
  });
});

test('unrelated and unknown parents still fail without leaking paths or encoded arguments', () => {
  const other = {
    browser: 'edge',
    pid: 42,
    parent: 99,
    parentName: 'PrivateUser.exe',
    command: 'msedge.exe --profile-directory=PrivateUser https%3A%2F%2Fsecret.invalid --token=abc',
  };
  const result = report(
    [],
    [
      { ...firefox, parentName: 'explorer.exe' },
      { browser: 'firefox', pid: 9204, parent: 100 },
      other,
    ],
  );
  expect(result.status).toBe('failed');
  expect(result.observations[0].value).toEqual(['firefox:1856', 'firefox:9204', 'edge:42']);
  expect(result.observations[1].value.appeared).toEqual([
    expect.objectContaining({ parentName: 'explorer' }),
    { browser: 'firefox', pid: 9204, parent: 100, parentName: 'unknown', command: 'unknown' },
    { browser: 'edge', pid: 42, parent: 99, parentName: 'unknown', command: 'edge [redacted]' },
  ]);
  expect(JSON.stringify(result)).not.toMatch(/private|secret|token|abc|%3A|https/i);
});

test('only ordered browser and PID identities decide the assertion', () => {
  const anonymous = { browser: 'firefox', pid: 1856 };
  const result = report([firefox], [anonymous]);
  expect(result.status).toBe('observed');
  expect(result.observations).toHaveLength(1);
  const changed = report([anonymous], [{ ...anonymous, pid: 42 }]);
  expect(changed.status).toBe('failed');
  expect(changed.observations[1].value.disappeared).toEqual([
    { ...anonymous, parent: 'unknown', parentName: 'unknown', command: 'unknown' },
  ]);
  const safari = { browser: 'safari', pid: 99 };
  const reordered = report([safari, firefox], [firefox, safari]);
  expect(reordered.status).toBe('failed');
  expect(reordered.observations[1].value.after[0].parent).toBe(77);
  expect(report([anonymous], [{ ...anonymous, browser: 'chrome' }]).status).toBe('failed');
});

test('non-string Windows metadata cannot interrupt a browser check', () => {
  const wrapped = { ...firefox, parentName: { value: 'explorer.exe', extra: 'private' } };
  const missing = { browser: 'edge', pid: 23, parentName: {}, command: { value: 'private' } };
  const result = report([], [wrapped, missing]);
  expect(result.status).toBe('failed');
  expect(result.observations[1].value.appeared).toEqual([
    expect.objectContaining({ parentName: 'explorer' }),
    { browser: 'edge', pid: 23, parent: 'unknown', parentName: 'unknown', command: 'unknown' },
  ]);
  expect(JSON.stringify(result)).not.toMatch(/private/i);
  expect(report([wrapped], [firefox]).status).toBe('observed');
});
