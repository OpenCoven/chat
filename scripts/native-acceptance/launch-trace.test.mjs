import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { instrument } from './launch-trace.mjs';

test(
  'native trace records categories only and preserves argv',
  { skip: process.platform === 'win32' },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), 'chat-trace-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const source = join(home, 'fixture');
    writeFileSync(source, '#!/bin/sh\nprintf "%s\\0" "$@"\n', { mode: 0o700 });
    const expected = [];
    for (const kind of ['cli', 'engine']) {
      const bin = join(home, kind);
      instrument(source, bin, kind);
      for (const [label, ...args] of [
        ['sessions --all', 'sessions', '--json', '--all'],
        ['sessions --all', 'sessions', '--all', '--json'],
        ['sessions show', 'sessions', 'show', 'private id', '--json'],
        ['sessions', 'sessions', 'events', 'show', '--json'],
        ['sessions', 'sessions', '--', '--all'],
        ['run', 'run', 'secret\ncli sessions show', '--all'],
        ['other', 'private', 'data', ''],
        ['version', '--version'],
      ]) {
        const output = execFileSync(bin, args, { env: { HOME: home }, encoding: 'utf8' });
        assert.equal(output, `${args.join('\0')}\0`);
        expected.push(`${kind} ${label}`);
      }
    }
    assert.equal(readFileSync(join(home, 'launches'), 'utf8'), `${expected.join('\n')}\n`);
  },
);
