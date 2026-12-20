import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { nativeStages } from './native-stages.mjs';

function trace() {
  const p = nativeStages(() => 11);
  for (const chunk of [
    'private information\nchat-st',
    'age 0 native_entry 0 0\nchat-stage 2 cli_version 30 12\nchat-stage 1 native_setup 1 100\n',
  ])
    p.write(Buffer.from(chunk));
  return p;
}

test('keeps only bounded spans and separates the observer clock from native offsets', () => {
  const p = trace().snapshot(9);
  assert.equal(p.entryObservedMs, 2);
  assert.deepEqual(
    p.spans.map((s) => s.sequence),
    [0, 1, 2],
  );
  assert.equal(p.spans[2].durationUs, 12);
  assert(!JSON.stringify(p).includes('private'));
});

test('rejects missing, invalid, duplicated and oversized records without echoing output', () => {
  assert.throws(() => nativeStages().snapshot(0), /Missing native entry/);
  for (const line of [
    'overflow',
    '3 native_entry 0 0',
    '2047 cli_version 0 0',
    '3 secret 9 10',
    '1 cli_version 4 5',
    '2048 native_entry 0 0',
    '3 cli_version -1 5',
    `3 cli_version 1 2${'x'.repeat(100000)}`,
  ]) {
    const p = trace();
    p.write(Buffer.from(`chat-stage ${line}\n`));
    assert.throws(() => p.snapshot(0), /Invalid or saturated native profile/);
  }
});

test('all instrumented stages have safe observer names', () => {
  const p = trace();
  let id = 3;
  for (const file of [
    'lib',
    'cli_selection',
    'audit_preflight',
    'chat_canonical',
    'setup',
    'coven_runtime',
  ]) {
    const source = readFileSync(new URL(`../../src-tauri/src/${file}.rs`, import.meta.url), 'utf8');
    for (const [, name] of source.matchAll(/profile_stage!\((\w+)\)/g)) {
      if (name !== 'native_entry') p.write(Buffer.from(`chat-stage ${id++} ${name} 0 0\n`));
    }
  }
  assert.equal(p.snapshot(0).spans.length, id);
});

test('checks the complete launch after late turn output drains', () => {
  const p = trace();
  assert.throws(() => p.finish(0, 1), /Incomplete native turn/);
  p.write(Buffer.from('chat-stage 3 send_turn_with_history 11 42\n'));
  assert.equal(p.finish(0, 1).spans.length, 4);
  p.write(Buffer.from('chat-stage 4 first_event'));
  assert.throws(() => p.finish(0, 1), /Truncated/);
});
