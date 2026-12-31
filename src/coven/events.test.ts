import { describe, expect, it } from 'vitest';
import {
  projectEvents,
  RAW_LIMIT,
  RAW_TRUNCATED,
  stripPermissionRequests,
  summarizeToolInput,
} from './events';

describe('genuine Coven event projection', () => {
  it('reports the model the latest run named, and nothing when no run did', () => {
    expect(projectEvents([{ type: 'system', subtype: 'init', session_id: 'run' }]).model).toBe('');
    expect(
      projectEvents([
        {
          type: 'system',
          subtype: 'init',
          session_id: 'run',
          model: 'anthropic/claude-sonnet-5-5',
        },
        { type: 'system', subtype: 'init', session_id: 'run', model: 'claude-sonnet-5-5' },
        { type: 'result', session_id: 'run', result: 'done' },
        { type: 'system', subtype: 'init', session_id: 'run', model: '' },
        { type: 'system', subtype: 'status', model: 'not-an-init' },
      ]).model,
    ).toBe('claude-sonnet-5-5');
  });

  it('preserves explicitly imported Cave system text without displaying runtime system metadata', () => {
    const message = { role: 'system', content: [{ type: 'text', text: 'Cave system notice' }] };
    expect(
      projectEvents([
        { type: 'system', source: 'cave-import', message },
        { type: 'system', subtype: 'init', message },
      ]).messages,
    ).toEqual([{ id: '0', role: 'system', text: 'Cave system notice' }]);
  });
  it('shows the replay disclosure as a notice and hides other runtime system frames', () => {
    const message = {
      role: 'system',
      content: [{ type: 'text', text: 'Chat replayed the last 2 turns into this message.' }],
    };
    expect(
      projectEvents([
        { type: 'system', subtype: 'init', session_id: 'run' },
        { type: 'system', subtype: 'notice', source: 'chat-replay', session_id: 'run', message },
        { type: 'system', subtype: 'notice', session_id: 'run', message },
        { type: 'text_delta', session_id: 'run', text: 'Reply' },
      ]).messages,
    ).toEqual([
      {
        id: '1',
        role: 'notice',
        notice: 'replay',
        text: 'Chat replayed the last 2 turns into this message.',
      },
      { id: '3', role: 'assistant', text: 'Reply' },
    ]);
  });
  it("shows a failed run's kept report as a diagnostic notice", () => {
    const text = "This run failed. Coven's error output:\nexit 1";
    const message = { role: 'system', content: [{ type: 'text', text }] };
    expect(
      projectEvents([
        { type: 'system', subtype: 'init', session_id: 'run' },
        { type: 'text_delta', session_id: 'run', text: 'Partial' },
        {
          type: 'system',
          subtype: 'notice',
          source: 'chat-diagnostic',
          session_id: 'run',
          message,
        },
      ]).messages,
    ).toEqual([
      { id: '1', role: 'assistant', text: 'Partial' },
      { id: '2', role: 'notice', notice: 'diagnostic', text },
    ]);
  });
  it('restores attachment-only history metadata without exposing bytes or trusting invalid entries', () => {
    expect(
      projectEvents([
        {
          type: 'user',
          source: 'chat-input',
          message: { role: 'user', content: [{ type: 'text', text: '' }] },
          attachments: [
            { name: 'notes.txt', size: 10 },
            { name: 'bad.txt', size: -1 },
            { name: 'huge.txt', size: 65537 },
            { name: 123, size: 2 },
          ],
        },
      ]).messages,
    ).toEqual([
      {
        id: '0',
        role: 'user',
        text: '',
        attachments: [{ name: 'notes.txt', size: 10 }],
      },
    ]);
  });
  it('gives each Chat-written card its own turn and original slot, and other cards none', () => {
    const message = { role: 'user', content: [{ type: 'text', text: 'see files' }] };
    const files = [
      { name: 'bad.txt', size: -1 },
      { name: 'a.txt', size: 1 },
      { name: 'b.txt', size: 2 },
    ];
    const [chat, other, unnamed] = projectEvents([
      { type: 'user', source: 'chat-input', session_id: 'turn-1', message, attachments: files },
      { type: 'user', source: 'cave-import', session_id: 'turn-2', message, attachments: files },
      { type: 'user', source: 'chat-input', message, attachments: files },
    ]).messages;
    // The discarded first entry keeps the slots of the ones after it, which
    // match the staged file names Chat reads back.
    expect(chat?.attachments).toEqual([
      { name: 'a.txt', size: 1, source: { session: 'turn-1', index: 1 } },
      { name: 'b.txt', size: 2, source: { session: 'turn-1', index: 2 } },
    ]);
    for (const message of [other, unnamed])
      expect(message?.attachments).toEqual([
        { name: 'a.txt', size: 1 },
        { name: 'b.txt', size: 2 },
      ]);
  });
  it('accumulates genuine coven-code text deltas into one assistant message per run', () => {
    expect(
      projectEvents([
        { type: 'system', subtype: 'init', session_id: 'first' },
        { type: 'text_delta', session_id: 'first', text: 'Hello' },
        { type: 'text_delta', session_id: 'first', text: ' world' },
        { type: 'result', session_id: 'first', cost_usd: 0 },
        { type: 'result', session_id: 'first', is_error: false },
        { type: 'system', subtype: 'init', session_id: 'second' },
        { type: 'text_delta', session_id: 'second', text: 'Next response' },
      ]).messages,
    ).toEqual([
      { id: '1', role: 'assistant', text: 'Hello world' },
      { id: '6', role: 'assistant', text: 'Next response' },
    ]);
  });

  it('renders only actual user/assistant text blocks and extracts the session identity', () => {
    expect(
      projectEvents([
        { type: 'system', subtype: 'init', session_id: 'new-session' },
        {
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: 'Actual request' }] },
        },
        {
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: 'Actual answer' },
              { type: 'tool_use', name: 'shell' },
            ],
          },
        },
        { type: 'tool', content: 'not an assistant message' },
      ]),
    ).toEqual({
      sessionId: 'new-session',
      error: '',
      model: '',
      messages: [
        { id: '1', role: 'user', text: 'Actual request' },
        { id: '2', role: 'assistant', text: 'Actual answer' },
        { id: '2-1', role: 'tool', text: 'shell', tool: { name: 'shell', args: '' } },
      ],
    });
  });

  it('keeps consecutive assistant text blocks as separate paragraphs while user text stays literal', () => {
    expect(
      projectEvents([
        {
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'First thought' },
              { type: 'tool_use', name: 'shell' },
              { type: 'text', text: 'Second thought' },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [
              { type: 'text', text: 'line one' },
              { type: 'text', text: 'line two' },
            ],
          },
        },
      ]).messages,
    ).toEqual([
      { id: '0', role: 'assistant', text: 'First thought' },
      { id: '0-1', role: 'tool', text: 'shell', tool: { name: 'shell', args: '' } },
      { id: '0-2', role: 'assistant', text: 'Second thought' },
      { id: '1', role: 'user', text: 'line one\nline two' },
    ]);
  });

  it('joins uninterrupted assistant text blocks as paragraphs', () => {
    expect(
      projectEvents([
        {
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'First thought' },
              { type: 'text', text: 'Second thought' },
            ],
          },
        },
      ]).messages,
    ).toEqual([{ id: '0', role: 'assistant', text: 'First thought\n\nSecond thought' }]);
  });

  it('turns the engine tool_start frame into a row that splits streamed prose', () => {
    // coven-code in --print mode reports only the tool name (main.rs `tool_start`).
    expect(
      projectEvents([
        { type: 'system', subtype: 'init', session_id: 'run' },
        { type: 'text_delta', session_id: 'run', text: 'Looking.' },
        { type: 'tool_start', session_id: 'run', tool: 'Bash' },
        { type: 'text_delta', session_id: 'run', text: 'Found it.' },
        { type: 'tool_start', session_id: 'run' },
      ]).messages,
    ).toEqual([
      { id: '1', role: 'assistant', text: 'Looking.' },
      { id: '2', role: 'tool', text: 'Bash', tool: { name: 'Bash', args: '' } },
      { id: '3', role: 'assistant', text: 'Found it.' },
    ]);
  });

  it('summarises structured tool input like the engine notice and keeps the full input', () => {
    const input = { command: 'ls -la\n# second line', description: 'List files' };
    const [row] = projectEvents([
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input }] },
      },
    ]).messages;
    expect(row).toEqual({
      id: '0',
      role: 'tool',
      text: 'Bash',
      tool: { id: 'toolu_1', name: 'Bash', args: 'ls -la', raw: JSON.stringify(input, null, 2) },
    });
    expect(summarizeToolInput({ other: 'x'.repeat(100) }).args).toHaveLength(81);
    const large = summarizeToolInput({ content: 'y'.repeat(RAW_LIMIT) }).raw;
    expect(large.endsWith(RAW_TRUNCATED)).toBe(true);
    expect(large).toHaveLength(RAW_LIMIT + RAW_TRUNCATED.length);
    expect(summarizeToolInput({ content: 'y'.repeat(100) }).raw).not.toContain('truncated');
    expect(summarizeToolInput({}).args).toBe('');
    expect(summarizeToolInput('plain').args).toBe('"plain"');
  });

  it('bounds displayed JSON by UTF-8 bytes without clipping a character or warning at the limit', () => {
    const exact = '界'.repeat((RAW_LIMIT - 4) / 3) + 'ab';
    expect(summarizeToolInput(exact).raw).toBe(JSON.stringify(exact));
    const over = summarizeToolInput(exact + '字').raw;
    expect(over.endsWith(RAW_TRUNCATED)).toBe(true);
    expect(over.slice(0, -RAW_TRUNCATED.length)).toBe('"' + exact);

    const prefix = 'x'.repeat(RAW_LIMIT - 2);
    expect(summarizeToolInput(prefix + '🐈').raw === '"' + prefix + RAW_TRUNCATED).toBe(true);
  });

  it('counts whole characters in compact tool summaries including the fallback', () => {
    const command = 'c'.repeat(79) + '🐈';
    expect(summarizeToolInput({ command }).args).toBe(command);
    expect(summarizeToolInput({ command: command + 'x' }).args).toBe(command + '…');
    const text = '猫'.repeat(78) + '🐈';
    expect(summarizeToolInput(text).args).toBe('"' + text + '…');
  });

  it('shows the first useful command line and leaves its raw whitespace intact', () => {
    for (const newline of ['\r\n', '\n', '\r', '\u2028', '\u2029']) {
      const input = { command: '  ' + newline + '  pwd' + newline + 'ls', path: 'fallback' };
      expect(summarizeToolInput(input)).toEqual({
        args: 'pwd',
        raw: JSON.stringify(input, null, 2),
      });
    }
    expect(summarizeToolInput({ command: '\n ', path: 'fallback' }).args).toBe('fallback');
    expect(summarizeToolInput(['a', 'b']).args).toBe('["a","b"]');
  });

  it('settles a row from the protocol tool_result frame or a Claude-style user block', () => {
    const messages = projectEvents([
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', id: 'a', name: 'Read', input: { file_path: 'x.ts' } },
            { type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'false' } },
          ],
        },
      },
      { type: 'tool_result', tool_use_id: 'a', content: [{ type: 'text', text: 'file body' }] },
      {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'exit 1' }],
        },
      },
      { type: 'tool_result', tool_use_id: 'missing', content: 'ignored' },
    ]).messages;
    expect(messages.map((message) => message.role)).toEqual(['tool', 'tool']);
    expect(messages[0]?.tool).toMatchObject({ id: 'a', result: 'file body' });
    expect(messages[0]?.tool?.isError).toBeUndefined();
    expect(messages[1]?.tool).toMatchObject({ id: 'b', result: 'exit 1', isError: true });
  });

  it('settles a bridge tool_end by id, then by the latest open row of that name', () => {
    const messages = projectEvents([
      { type: 'tool_start', tool_name: 'Bash', tool_id: 't1', input: { command: 'a' } },
      { type: 'tool_start', tool: 'Bash' },
      { type: 'tool_end', tool_name: 'Bash', result: 'second done' },
      { type: 'tool_end', tool_id: 't1', result: 'first done', is_error: true },
    ]).messages;
    expect(messages[1]?.tool).toMatchObject({ name: 'Bash', result: 'second done' });
    expect(messages[0]?.tool).toMatchObject({ id: 't1', result: 'first done', isError: true });
  });

  it('surfaces run failure and never turns metadata or unknown data into a reply', () => {
    const result = projectEvents([
      { type: 'assistant', message: { content: [{ type: 'image', source: 'unknown' }] } },
      { type: 'result', is_error: true, error: 'Credentials missing', session_id: 's' },
    ]);
    expect(result.error).toBe('Credentials missing');
    expect(result.messages).toEqual([]);
  });

  it('says to update Claude Code when it is too old for the engine', () => {
    // Coven Code 0.9.1 fails a Sign in with Claude turn whose Claude Code has no
    // --permission-mode. The result as Coven recorded it in a hand run (#635):
    const { error } = projectEvents([
      {
        type: 'result',
        is_error: true,
        session_id: 's',
        error:
          'coven-code exited with code 1: {"error":"API error: [anthropic] Error: claude CLI exited without producing output: error: unknown option \'--permission-mode\'","type":"error"}',
      },
    ]);
    expect(error).toBe(
      'Claude Code is too old for this version of Coven. Run claude update in a terminal, then use Try again.',
    );
  });

  it('names the server Coven could not reach and the control that sends again', () => {
    // A ChatGPT familiar's run on Coven Code 0.9.1, as Coven recorded it (#686).
    const failed = (error: string) =>
      projectEvents([{ type: 'result', is_error: true, session_id: 's', error }]).error;
    expect(
      failed(
        'coven-code exited with code 1: WARN Failed to create Anthropic client for semantic extraction\n{"error":"API error: [codex] Error: HTTP request failed: error sending request for url (https://chatgpt.com/backend-api/codex/responses)","type":"error"}',
      ),
    ).toBe(
      "Coven couldn't reach chatgpt.com, so this run stopped. Check your internet connection, then use Try again.",
    );
    // Coven Code 0.9.4 leaves the URL out and names the cause, measured with a
    // refusing proxy on OpenCoven/coven-code#640. Its codex provider sends only
    // to chatgpt.com, so the tag names the host (#754).
    expect(
      failed(
        'API error: [codex] Error: HTTP request failed: error sending request: client error (Connect): tunnel error: failed to create underlying connection: tcp connect error: Connection refused (os error 61)',
      ),
    ).toBe(
      "Coven couldn't reach chatgpt.com, so this run stopped. Check your internet connection, then use Try again.",
    );
    // With neither a URL nor a known provider it still says what happened.
    expect(failed('API error: Error: HTTP request failed: error sending request')).toBe(
      "Coven couldn't reach the model's server, so this run stopped. Check your internet connection, then use Try again.",
    );
    // Any other failure keeps Coven's text.
    expect(failed('[codex] Rate limited')).toBe('[codex] Rate limited');
  });

  it('names the kept report and the control when a failed result carries no error text', () => {
    const { error } = projectEvents([
      { type: 'result', is_error: true, error: null, session_id: 's' },
    ]);
    expect(error).toBe(
      "The run failed. Coven's report, when it gave one, is the last line of the chat. Try again resends your message.",
    );
    expect(error).not.toContain('CLI');
  });

  it('projects streamed Antigravity events and translates auth, quota, and model errors', () => {
    const projected = projectEvents([
      {
        type: 'system',
        subtype: 'init',
        session_id: 'agy-session-1',
        model: 'gemini-4-neon-high',
      },
      { type: 'text_delta', session_id: 'agy-session-1', text: 'Checking files.' },
      {
        type: 'tool_start',
        session_id: 'agy-session-1',
        tool_name: 'read_file',
        tool_id: 'call-1',
        input: { path: 'README.md' },
      },
      {
        type: 'tool_result',
        session_id: 'agy-session-1',
        tool_use_id: 'call-1',
        content: 'ok',
        is_error: false,
      },
      { type: 'text_delta', session_id: 'agy-session-1', text: 'All clear.' },
      { type: 'result', session_id: 'agy-session-1', is_error: false },
    ]);
    expect(projected.sessionId).toBe('agy-session-1');
    expect(projected.model).toBe('gemini-4-neon-high');
    expect(projected.error).toBe('');
    expect(projected.messages).toMatchObject([
      { role: 'assistant', text: 'Checking files.' },
      { role: 'tool', text: 'read_file', tool: { id: 'call-1', name: 'read_file', result: 'ok' } },
      { role: 'assistant', text: 'All clear.' },
    ]);

    const failed = (error: string) =>
      projectEvents([{ type: 'result', is_error: true, error, session_id: 's' }]).error;
    expect(failed('agy exited with code 1: Please sign in with agy login')).toContain('agy login');
    const quota = failed(
      'agy exited with code 1: gemini-4-neon-high is not available on your plan',
    );
    expect(quota).toContain('agy usage');
    expect(quota).toContain('Settings › Model');
    expect(quota).not.toContain('one.google.com');
    expect(failed('agy exited with code 1: invalid model selection "gemini-4-nope"')).toContain(
      'Settings › Model',
    );
  });

  it('shows older CLI output without pretending it is an assistant message', () => {
    expect(
      projectEvents([
        { type: 'output', text: 'Recorded CLI output', session_id: 'old' },
        { type: 'recorded', kind: 'unknown', payload: { text: 'not chat text' } },
      ]).messages,
    ).toEqual([{ id: '0', role: 'output', text: 'Recorded CLI output' }]);
  });
});

describe('a familiar asking for permission', () => {
  const BLOCK =
    '```coven-permission-request\n{"summary":"Create probe.txt","reason":"It needs a new file"}\n```';

  it('reads as a reply without the block, because the block becomes a dialog', () => {
    expect(stripPermissionRequests(`Done.\n\n${BLOCK}\n`)).toBe('Done.');
    expect(stripPermissionRequests(BLOCK)).toBe('');
  });

  it('hides a block still arriving, however far it has got', () => {
    expect(stripPermissionRequests('Needs access.\n\n```coven-permission-request\n{"summ')).toBe(
      'Needs access.',
    );
    expect(stripPermissionRequests('Needs access.\n\n```coven-perm')).toBe('Needs access.');
  });

  it('hides a block a stream ran straight into a tool line', () => {
    expect(stripPermissionRequests(`⚒ Read(notes.md)${BLOCK}`)).toBe('⚒ Read(notes.md)');
    expect(stripPermissionRequests('⚒ Read(notes.md)```coven-perm')).toBe('⚒ Read(notes.md)');
  });

  it('leaves everything else exactly as written', () => {
    const code = '```rust\nfn main() {}\n```\n';
    expect(stripPermissionRequests(code)).toBe(code);
    expect(stripPermissionRequests('Text\n```')).toBe('Text\n```');
    const prose = 'A request starts with ```coven-permission-request inline.';
    expect(stripPermissionRequests(prose)).toBe(prose);
  });

  it('applies to streamed and whole replies, and a reply that was only the block leaves nothing', () => {
    expect(
      projectEvents([
        { type: 'text_delta', text: 'Needs access.\n\n```coven-permission' },
        { type: 'text_delta', text: '-request\n{}\n```' },
      ]).messages.map((message) => message.text),
    ).toEqual(['Needs access.']);
    expect(
      projectEvents([{ type: 'assistant', message: { content: [{ type: 'text', text: BLOCK }] } }])
        .messages,
    ).toEqual([]);
  });

  it("doesn't touch what a person typed", () => {
    expect(
      projectEvents([
        { type: 'user', message: { content: [{ type: 'text', text: BLOCK }] } },
      ]).messages.map((message) => message.text),
    ).toEqual([BLOCK]);
  });

  it("shows Chat's own line about an answer as a notice", () => {
    expect(
      projectEvents([
        {
          type: 'system',
          subtype: 'notice',
          source: 'chat-approval',
          message: { content: [{ type: 'text', text: 'You declined this request: X' }] },
        },
      ]).messages,
    ).toMatchObject([{ role: 'notice', notice: 'approval', text: 'You declined this request: X' }]);
  });
});
