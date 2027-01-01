import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ALLOWED_STAGES,
  diagnosticBuildConfig,
  MAX_SPANS,
  nativeStages,
  summarizeNativeStages,
} from './native-stages.mjs';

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

test('Rust Stage allowlist matches observer ALLOWED_STAGES exactly', () => {
  const rustSource = readFileSync(
    new URL('../../src-tauri/src/desktop_profile.rs', import.meta.url),
    'utf8',
  );
  const asStrBlock = rustSource.match(/const fn as_str[\s\S]*?\n {4}\}/)?.[0];
  assert(asStrBlock, 'Missing Stage::as_str in desktop_profile.rs');
  const rustStages = new Set([...asStrBlock.matchAll(/=> "([a-z_]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...rustStages].sort(), [...ALLOWED_STAGES].sort());
});

test('accepts CRLF records, rejects bare markers and missing setup, and never echoes child payloads', () => {
  const crlf = nativeStages(() => 20);
  crlf.write(
    Buffer.from(
      'unrelated /Users/alice/notes\r\nchat-stage 0 native_entry 0 1\r\nchat-stage 1 native_setup 2 9\r\n',
    ),
  );
  const snap = crlf.snapshot(15);
  assert.equal(snap.entryObservedMs, 5);
  assert.equal(snap.spans.length, 2);
  assert(!JSON.stringify(snap).includes('alice'));

  const missingSetup = nativeStages(() => 10);
  missingSetup.write(Buffer.from('chat-stage 0 native_entry 0 0\n'));
  assert.throws(() => missingSetup.snapshot(0), /Missing native setup/);

  for (const malformed of [
    'chat-stage\n',
    'chat-stage 3 /Users/alice/path 0 1\n',
    'chat-stage 3 cli_version\r 0 1\n',
  ]) {
    const p = trace();
    p.write(Buffer.from(malformed));
    assert.throws(
      () => p.snapshot(0),
      (err) => {
        assert.match(err.message, /Invalid or saturated native profile/);
        assert(!err.message.includes('alice'));
        return true;
      },
    );
  }

  assert.throws(() => trace().snapshot(-1), /Invalid native profile start time/);
  assert.throws(() => trace().finish(0, -1), /Invalid expected turn count/);
});

test('accepts up to MAX_SPANS - 1 valid spans and rejects saturation at MAX_SPANS', () => {
  const p = nativeStages(() => 5);
  p.write(Buffer.from('chat-stage 0 native_entry 0 1\nchat-stage 1 native_setup 1 2\n'));
  for (let seq = 2; seq < MAX_SPANS - 1; seq += 1) {
    p.write(Buffer.from(`chat-stage ${seq} cli_version ${seq} 1\n`));
  }
  const full = p.snapshot(0);
  assert.equal(full.spans.length, MAX_SPANS - 1);

  p.write(Buffer.from('chat-stage overflow\n'));
  assert.throws(() => p.snapshot(0), /Invalid or saturated native profile/);
});

test('diagnosticBuildConfig isolates profiling targets and blocks paired comparisons', () => {
  assert.deepEqual(diagnosticBuildConfig({ profile: false, targetRoot: '/tmp/target' }), {
    targetDir: '/tmp/target',
    buildFeatures: [],
    childEnv: {},
  });
  assert.deepEqual(diagnosticBuildConfig({ profile: true, targetRoot: '/tmp/target' }), {
    targetDir: join('/tmp/target', 'synthetic-stages'),
    buildFeatures: ['--features', 'desktop-profile'],
    childEnv: { CHAT_SYNTHETIC_PROFILE: '1' },
  });
  assert.throws(
    () => diagnosticBuildConfig({ profile: true, targetRoot: '/tmp/target', mode: '--paired' }),
    /Host stage timings add work/,
  );
  assert.deepEqual(
    diagnosticBuildConfig({ profile: false, targetRoot: '/tmp/target', mode: '--paired' }),
    {
      targetDir: '/tmp/target',
      buildFeatures: [],
      childEnv: {},
    },
  );
});

test('summarizeNativeStages aggregates validated stage durations and rejects unknown stages', () => {
  const p = trace();
  p.write(Buffer.from('chat-stage 3 cli_version 50 30\n'));
  const summary = summarizeNativeStages(p.snapshot(0));
  assert.deepEqual(summary.cli_version, { count: 2, totalDurationUs: 42, maxDurationUs: 30 });
  assert.deepEqual(summary.native_setup, { count: 1, totalDurationUs: 100, maxDurationUs: 100 });
  assert.throws(
    () => summarizeNativeStages({ version: 1, spans: [{ stage: 'unregistered', durationUs: 1 }] }),
    /Invalid native stage span/,
  );
});
