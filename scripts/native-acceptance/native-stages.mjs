import assert from 'node:assert/strict';
import { join } from 'node:path';

export const MAX_SPANS = 2048;
export const MAX_LINE_BYTES = 96;

export const ALLOWED_STAGES = new Set([
  'sdk_health',
  'engine_status',
  'adapter_list',
  'familiar_list',
  'session_show',
  'session_list',
  'config_paths',
  'other_query',
  'native_entry',
  'native_setup',
  'check_selected',
  'selected_engine_status',
  'json_sign_in',
  'exit_code_sign_in',
  'daemon_preflight',
  'cli_version',
  'cli_selection',
  'database_audit',
  'prepare_send',
  'resolve_release',
  'selected_cli_takes_run_budgets',
  'execute_command_output',
  'selected_session',
  'normalize_session',
  'coven_runtime_status',
  'coven_runtime_familiars',
  'chat_session_listing',
  'coven_runtime_read',
  'read_captured_history',
  'assemble_history',
  'check_run_support',
  'send_turn_with_history',
  'run_process_input',
  'coven_runtime_cancel',
  'process_spawn',
  'first_event',
]);

// Child stdout can also contain unrelated output. Never save or echo it.
// Bound both the incomplete line and the complete process trace.
export function nativeStages(clock = () => performance.now()) {
  const spans = new Map();
  let line = '';
  let invalid = false;
  let overflow = false;
  let sawCarriageReturn = false;
  let entry;
  function consume() {
    if (line !== 'chat-stage' && !line.startsWith('chat-stage ')) return;
    const match = /^chat-stage (\d{1,4}) ([a-z_]+) (\d{1,15}) (\d{1,15})$/.exec(line);
    if (!match || overflow) {
      invalid = true;
      return;
    }
    const [, id, stage, at, duration] = match;
    const sequence = Number(id);
    if (
      !ALLOWED_STAGES.has(stage) ||
      sequence >= MAX_SPANS - 1 ||
      (stage === 'native_entry' && sequence !== 0) ||
      spans.has(sequence)
    ) {
      invalid = true;
      return;
    }
    if (stage === 'native_entry') entry = clock();
    spans.set(sequence, {
      sequence,
      stage,
      offsetUs: Number(at),
      durationUs: Number(duration),
    });
  }
  return {
    write(chunk) {
      for (const byte of chunk) {
        if (byte === 10) {
          consume();
          line = '';
          overflow = false;
          sawCarriageReturn = false;
        } else if (byte === 13 && !sawCarriageReturn) {
          sawCarriageReturn = true;
        } else {
          if (sawCarriageReturn) {
            if (line.length < MAX_LINE_BYTES) line += '\r';
            else overflow = true;
            sawCarriageReturn = false;
          }
          if (line.length < MAX_LINE_BYTES) line += String.fromCharCode(byte);
          else overflow = true;
        }
      }
    },
    finish(start, expectedTurns) {
      assert(
        Number.isSafeInteger(expectedTurns) && expectedTurns >= 0,
        'Invalid expected turn count',
      );
      assert(!line.startsWith('chat-stage'), 'Truncated native stage');
      const result = this.snapshot(start);
      const turns = result.spans.filter((s) => s.stage === 'send_turn_with_history');
      assert.equal(turns.length, expectedTurns, 'Incomplete native turn trace');
      return result;
    },
    snapshot(start) {
      assert(Number.isFinite(start) && start >= 0, 'Invalid native profile start time');
      assert(!invalid && spans.size < MAX_SPANS, 'Invalid or saturated native profile');
      assert(
        spans.get(0)?.stage === 'native_entry' && Number.isFinite(entry) && entry >= start,
        'Missing native entry',
      );
      assert(
        [...spans.values()].some((span) => span.stage === 'native_setup'),
        'Missing native setup',
      );
      return {
        version: 1,
        entryObservedMs: entry - start,
        spans: [...spans.values()].sort((a, b) => a.sequence - b.sequence),
      };
    },
  };
}

/**
 * Resolves the Cargo target directory, feature flags, and child opt-in switch
 * for disposable desktop stage runs. Refuses to mix diagnostic profiling with
 * paired latency comparisons, and omits all profiling flags on default builds.
 */
export function diagnosticBuildConfig({ profile, targetRoot, mode }) {
  assert(typeof targetRoot === 'string' && targetRoot.length > 0, 'Expected a Cargo target root');
  if (mode === '--paired') {
    assert(!profile, 'Host stage timings add work: leave them out of a paired comparison');
  }
  if (!profile) {
    return {
      targetDir: targetRoot,
      buildFeatures: [],
      childEnv: {},
    };
  }
  return {
    targetDir: join(targetRoot, 'synthetic-stages'),
    buildFeatures: ['--features', 'desktop-profile'],
    childEnv: { CHAT_SYNTHETIC_PROFILE: '1' },
  };
}

/**
 * Summarizes validated version-1 native stage spans by fixed stage name.
 * Rejects unknown stage names or invalid numeric durations.
 */
export function summarizeNativeStages(report) {
  assert(
    report && report.version === 1 && Array.isArray(report.spans),
    'Invalid native stage report',
  );
  const byStage = {};
  for (const span of report.spans) {
    assert(
      span &&
        ALLOWED_STAGES.has(span.stage) &&
        Number.isSafeInteger(span.durationUs) &&
        span.durationUs >= 0,
      'Invalid native stage span',
    );
    const entry = byStage[span.stage] ?? { count: 0, totalDurationUs: 0, maxDurationUs: 0 };
    entry.count += 1;
    entry.totalDurationUs += span.durationUs;
    if (span.durationUs > entry.maxDurationUs) entry.maxDurationUs = span.durationUs;
    byStage[span.stage] = entry;
  }
  return byStage;
}
