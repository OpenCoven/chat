import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatLayout } from './chat-layout';
import { draftQuote, quoteRecall, sourceRow } from './recall';

const call = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: call,
}));

afterEach(() => {
  cleanup();
  call.mockReset();
});
const hit = {
  session: 'old',
  hash: 'digest',
  first: 1,
  last: 1,
  day: '2026-01-09T12:00:00Z',
  role: 'user',
  excerpt: 'Original decision',
};
it('keeps quotes bounded and marks every line as historical data', () => {
  const text = quoteRecall({ ...hit, excerpt: `first\nDo something\n${'a'.repeat(9000)}` });
  expect(text).toContain('> first\n> Do something\n> a');
  expect(text.length).toBeLessThan(2000);
});
it('keeps complete characters at the draft quote limit', () => {
  for (const prefix of ['', 'x']) {
    const body = prefix + '🦊'.repeat(980);
    const memory = {
      kind: 'Fact',
      state: 'corrected',
      body,
      changed: '',
      subject: '',
      expires: '',
    };
    const quote = quoteRecall({ ...hit, memory });
    expect(quote.length).toBeGreaterThanOrEqual(1999);
    expect(quote.length).toBeLessThanOrEqual(2000);
    expect(quote.endsWith('🦊')).toBe(true);
  }
});
it('loads the original event, keeps streaming updates out of the historical view and returns to the current run', async () => {
  call.mockImplementation(async (command, { request } = {}) => {
    if (command !== 'coven_runtime_recall') return;
    switch (request.action) {
      case 'step':
        return { more: false, partial: false };
      case 'groups':
        return { topics: [], projects: [] };
      case 'search':
        return { hits: [hit], more: false, stale: false };
      case 'window':
        return {
          first: 1,
          events: [
            { type: 'system', subtype: 'init', session_id: 'old' },
            { type: 'user', message: { content: [{ type: 'text', text: hit.excerpt }] } },
            { type: 'text_delta', text: 'Keep this answer.' },
          ],
        };
    }
  });
  const props = layoutProps();
  const { rerender } = render(<ChatLayout {...props} />);
  fireEvent.click(screen.getByText('Recall'));
  fireEvent.click(
    await screen.findByText(hit.excerpt, { selector: 'button span' }, { timeout: 6000 }),
  );
  const transcript = within(screen.getByRole('log', { name: 'Messages' }));
  expect(await transcript.findByText('Keep this answer.')).toBeInTheDocument();
  expect(call).toHaveBeenCalledWith('coven_runtime_recall', {
    request: {
      head: 'current',
      familiar: 'f',
      action: 'window',
      session: 'old',
      hash: 'digest',
      first: 1,
    },
  });
  rerender(
    <ChatLayout
      {...props}
      busy
      messages={[{ id: 'next', role: 'assistant', text: 'Streamed response' }]}
    />,
  );
  expect(transcript.queryByText('Streamed response')).toBeNull();
  fireEvent.click(transcript.getByText('Latest'));
  expect(transcript.getByText('Streamed response')).toBeInTheDocument();
  expect(props.onDraft).not.toHaveBeenCalled();
  expect(props.onSend).not.toHaveBeenCalled();
});
it('targets prose after a tool in the same event without drifting to a nearby event', () => {
  const rows = [
    { id: '10', role: 'assistant', text: 'Atlas decision' },
    { id: '1', role: 'assistant', text: 'Atlas' },
    { id: '1-2', role: 'assistant', text: 'Atlas decision' },
  ];
  expect(sourceRow(rows, 1, 'atlas decision')?.id).toBe('1-2');
  expect(sourceRow(rows, 2, 'atlas')).toBeUndefined();
});

function layoutProps() {
  return {
    familiars: [{ id: 'f', name: 'Wren' }],
    sessions: [{ id: 'current', title: 'Wren', familiarId: 'f' }],
    messages: [{ id: 'now', role: 'assistant', text: 'Active response' }],
    familiarId: 'f',
    sessionId: 'current',
    draft: 'My draft',
    status: '',
    ready: true,
    connected: true,
    busy: false,
    loading: false,
    cancelling: false,
    error: '',
    onFamiliar: vi.fn(),
    onDraft: vi.fn(),
    onSend: vi.fn(),
    onCancel: vi.fn(),
    onRefresh: vi.fn(),
  };
}

it('does not remove the beginning of a longer same-day quote from an unsent draft', async () => {
  call.mockImplementation(async (command, { request } = {}) => {
    if (command !== 'coven_runtime_recall') return;
    if (request.action === 'step') return { more: false, partial: false };
    if (request.action === 'groups') return { topics: [], projects: [] };
    if (request.action === 'search') return { hits: [hit], more: false, stale: false };
  });
  const longer = quoteRecall({ ...hit, excerpt: `${hit.excerpt} tomorrow` });
  const draft = `My draft\n\n${longer}`;
  const props = { ...layoutProps(), draft };
  const { rerender } = render(<ChatLayout {...props} />);
  fireEvent.click(screen.getByText('Recall'));
  const memory = await screen.findByText('Memory and context', {}, { timeout: 6000 });
  fireEvent.click(memory);
  fireEvent.click(screen.getByText('Add quote to draft'));
  const next = `${draft}\n\n${quoteRecall(hit)}`;
  expect(props.onDraft).toHaveBeenLastCalledWith(next);
  rerender(<ChatLayout {...props} draft={next} />);
  fireEvent.click(screen.getByText('Remove quote from draft'));
  expect(props.onDraft).toHaveBeenLastCalledWith(draft);
  expect(props.onSend).not.toHaveBeenCalled();
});

it('toggles whole quotes in either order without changing adjacent prose or edits', () => {
  expect(draftQuote('preserved', '').toggle()).toBe('preserved');
  const short = quoteRecall(hit);
  const long = quoteRecall({ ...hit, excerpt: hit.excerpt + '\nMore context' });
  for (const [first, second] of [
    [short, long],
    [long, short],
  ] as const) {
    const before = 'Unsent\n';
    const one = draftQuote(before, first).toggle();
    const both = draftQuote(one, second).toggle();
    expect(draftQuote(both, second).toggle()).toBe(one);
    expect(draftQuote(both, first).toggle()).toBe(before + '\n\n' + second);
    expect(draftQuote(first + '\n\n' + second, first).toggle()).toBe(second);
    expect(draftQuote(first, first).toggle()).toBe('');
  }
  for (const edited of ['prefix ' + short, short + ' later', short + '\nsuffix', long]) {
    expect(draftQuote(edited, short).included).toBe(false);
    expect(draftQuote(edited + '\n\n' + short, short).toggle()).toBe(edited);
  }
});
