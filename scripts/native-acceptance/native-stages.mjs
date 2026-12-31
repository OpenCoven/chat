import assert from 'node:assert/strict';

const allowed = new Set([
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
  let entry;
  function consume() {
    if (!line.startsWith('chat-stage ')) return;
    const match = /^chat-stage (\d{1,4}) ([a-z_]+) (\d{1,15}) (\d{1,15})$/.exec(line);
    if (!match || overflow) {
      invalid = true;
      return;
    }
    const [, id, stage, at, duration] = match;
    if (
      !allowed.has(stage) ||
      +id >= 2047 ||
      (stage === 'native_entry' && +id !== 0) ||
      spans.has(+id)
    ) {
      invalid = true;
      return;
    }
    if (stage === 'native_entry') entry = clock();
    spans.set(+id, { sequence: +id, stage, offsetUs: +at, durationUs: +duration });
  }
  return {
    write(chunk) {
      for (const byte of chunk) {
        if (byte === 10) {
          consume();
          line = '';
          overflow = false;
        } else if (line.length < 96) line += String.fromCharCode(byte);
        else overflow = true;
      }
    },
    finish(start, expectedTurns) {
      assert(!line.startsWith('chat-stage'), 'Truncated native stage');
      const result = this.snapshot(start);
      const turns = result.spans.filter((s) => s.stage === 'send_turn_with_history');
      assert.equal(turns.length, expectedTurns, 'Incomplete native turn trace');
      return result;
    },
    snapshot(start) {
      assert(!invalid && spans.size < 2048, 'Invalid or saturated native profile');
      assert(spans.get(0)?.stage === 'native_entry' && entry >= start, 'Missing native entry');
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
