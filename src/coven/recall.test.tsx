import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatLayout } from './chat-layout';
import { draftQuote, quoteRecall, Recall, sourceRow } from './recall';

const call = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: call,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<unknown>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
type Request = {
  action: string;
  offset?: number;
  query?: string;
  kind?: string;
  body?: string;
  state?: string;
};
async function showRecall(
  handler?: (request: Request) => unknown,
  onDraft = vi.fn(),
  draft = 'Unsent',
  now?: string,
) {
  vi.useFakeTimers();
  if (now) vi.setSystemTime(new Date(now));
  const onOpen = vi.fn();
  call.mockImplementation(async (_, { request }) => {
    if (request.action === 'step') return { more: false, partial: true };
    if (request.action === 'groups') return handler?.(request) ?? { topics: [], projects: [] };
    return handler?.(request) ?? { hits: [hit], more: false };
  });
  await act(async () => {
    render(
      <Recall
        familiar="f"
        head="current"
        archived={false}
        onOpen={onOpen}
        onDraft={onDraft}
        draft={draft}
      />,
    );
  });
  await settle();
  return onOpen;
}

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const change = (input: HTMLElement, value: string) =>
  fireEvent.change(input, { target: { value } });
const requests = (action: string) =>
  call.mock.calls.map(([, data]) => data.request as Request).filter((q) => q.action === action);

it('keeps results when reselecting a view or the same date range', async () => {
  await showRecall();
  fireEvent.click(button('Timeline'));
  expect(button(/Original decision/)).toBeVisible();
  fireEvent.click(button('Filters'));
  fireEvent.click(button('Last week'));
  await settle();
  fireEvent.click(button('Last week'));
  await settle();
  expect(button(/Original decision/)).toBeVisible();
  expect(requests('search')).toHaveLength(2);
});

it('does not search inverted dates or oversized UTF-8 queries and clears filters in one search', async () => {
  await showRecall();
  fireEvent.click(button('Filters'));
  change(screen.getByLabelText('From'), '2026-03-11');
  change(screen.getByLabelText('Through'), '2026-03-10');
  await settle();
  expect(requests('search')).toHaveLength(1);
  expect(screen.getByRole('alert')).toHaveTextContent('end date');
  expect(screen.queryByText('Searching…')).toBeNull();
  change(screen.getByRole('searchbox'), '🦊'.repeat(129));
  change(screen.getByLabelText('Through'), '2026-03-12');
  await settle();
  expect(screen.getByRole('alert')).toHaveTextContent('512');
  expect(requests('search')).toHaveLength(1);
  fireEvent.click(button('Clear all'));
  await settle();
  expect(requests('search')).toHaveLength(2);
  expect(requests('search').at(-1)).toMatchObject({ query: '', after: '', before: '', offset: 0 });
  expect(screen.getByRole('searchbox')).toHaveFocus();
});

it.each(['resolved', 'rejected'])(
  'ignores a %s exchange after the reader changes search',
  async (state) => {
    const pending = deferred();
    const open = await showRecall((q) => (q.action === 'window' ? pending.promise : undefined));
    fireEvent.click(button(/Original decision/));
    change(screen.getByRole('searchbox'), 'other');
    expect(screen.queryByText('Opening exchange…')).toBeNull();
    if (state === 'resolved')
      pending.resolve({
        events: [
          { type: 'system', subtype: 'init', session_id: 'old' },
          { type: 'text_delta', text: 'Outdated' },
        ],
      });
    else pending.reject(Error('Old failure'));
    await settle();
    expect(open).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

it('opens a pending result once and lets another result take priority', async () => {
  const first = deferred();
  const next = deferred();
  const open = await showRecall((q) =>
    q.action === 'window'
      ? requests('window').length === 1
        ? first.promise
        : next.promise
      : { hits: [hit, { ...hit, first: 2, last: 2, excerpt: 'Next choice' }] },
  );
  const original = button(/Original decision/);
  original.focus();
  fireEvent.click(original);
  fireEvent.click(original);
  expect(requests('window')).toHaveLength(1);
  expect(original).toHaveFocus();
  expect(original).toHaveAttribute('aria-busy', 'true');
  expect(original).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByText('Opening exchange…')).toBeVisible();
  const later = button(/Next choice/);
  fireEvent.click(later);
  expect(requests('window')).toHaveLength(2);
  expect(original).not.toHaveAttribute('aria-busy', 'true');
  first.reject(Error('Superseded'));
  await settle();
  expect(later).toHaveAttribute('aria-busy', 'true');
  expect(screen.queryByRole('alert')).toBeNull();
  next.resolve({
    first: 2,
    events: [
      { type: 'system', subtype: 'init', session_id: 'old' },
      { type: 'text_delta', text: 'First' },
      { type: 'text_delta', text: 'Next choice' },
    ],
  });
  await settle();
  expect(open).toHaveBeenCalledOnce();
  expect(later).not.toHaveAttribute('aria-busy', 'true');
});

it('loads more below the results and moves focus to the first one it added', async () => {
  await showRecall((q) => ({
    hits: [{ ...hit, first: q.offset ?? 0, excerpt: q.offset ? 'Second batch' : 'First batch' }],
    more: !q.offset,
  }));
  expect(screen.getByRole('status')).toHaveTextContent('1 result · more below');
  const more = button('Load more');
  more.focus();
  fireEvent.click(more);
  fireEvent.click(more);
  // The first batch stays while the next one loads.
  expect(button(/First batch/)).toBeInTheDocument();
  await settle();
  expect(button(/First batch/)).toBeInTheDocument();
  expect(button(/Second batch/)).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('2 results');
  // The host counts 20 rows per batch, however many it returned.
  expect(requests('search').map((q) => q.offset)).toEqual([0, 20]);
});

const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ ...hit, first: i, excerpt: `Row ${i}.` }));
const batchOf = <T,>(rows: T[], offset = 0) => ({
  hits: rows.slice(offset, offset + 20),
  more: rows.length > offset + 20,
});
const shownRows = () =>
  [...document.querySelectorAll('.recall-hit')].map(
    (n) => /Row \d+\./.exec(n.textContent ?? '')?.[0],
  );

const loadMore = () => document.querySelector('.recall-more') as HTMLElement;

it('retries just the failed exchange without losing an independent page retry', async () => {
  const response = deferred();
  let refused = true;
  const open = await showRecall((q) => {
    if (q.action === 'window') {
      if (refused) throw Error('Read refused');
      return response.promise;
    }
    if (q.action !== 'search') return undefined;
    if (q.offset && refused) throw Error('Page refused');
    return q.offset ? { hits: [], more: false } : { hits: [hit], more: true };
  });
  fireEvent.click(loadMore());
  await settle();
  const original = button(/Original decision/);
  fireEvent.click(original);
  await settle();
  expect(screen.getByText(/Page refused/)).toBeVisible();
  expect(within(screen.getByRole('article')).getByRole('alert')).toHaveTextContent('Read refused');
  refused = false;
  const retry = button('Retry exchange');
  retry.focus();
  fireEvent.click(retry);
  expect(original).toHaveFocus();
  expect(screen.queryByText(/Read refused/)).toBeNull();
  const reads = requests('window');
  expect(reads).toHaveLength(2);
  expect(reads[1]).toEqual(reads[0]);
  expect(requests('search')).toHaveLength(2);
  expect(requests('step')).toHaveLength(1);
  response.resolve({
    first: 1,
    events: [
      { type: 'system', subtype: 'init', session_id: 'old' },
      { type: 'text_delta', text: 'Original decision' },
    ],
  });
  await settle();
  expect(open).toHaveBeenCalledOnce();
  fireEvent.click(button('Retry Recall'));
  await settle();
  expect(requests('search').map((q) => q.offset)).toEqual([0, 20, 20]);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('tries a failed Load more again', async () => {
  const rows = rowsOf(30);
  let fail = true;
  await showRecall((q) => {
    if (q.action !== 'search') return undefined;
    if (q.offset && fail) throw Error('busy');
    return batchOf(rows, q.offset);
  });
  fireEvent.click(loadMore());
  await settle();
  expect(screen.getByRole('alert')).toHaveTextContent('busy');
  expect(shownRows()).toHaveLength(20);
  fail = false;
  fireEvent.click(loadMore());
  await settle();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(shownRows()).toHaveLength(30);
  expect(requests('search').map((q) => q.offset)).toEqual([0, 20, 20]);
});

it('retries a failed page from the alert without losing earlier results or focus', async () => {
  let fail = true;
  await showRecall((q) => {
    if (q.action !== 'search') return undefined;
    if (q.offset === 40 && fail) throw Error('Later results unavailable');
    const first = q.offset ?? 0;
    return { hits: [{ ...hit, first, excerpt: `Row ${first}.` }], more: first < 40 };
  });
  fireEvent.click(loadMore());
  await settle();
  fireEvent.click(loadMore());
  await settle();
  expect(shownRows()).toEqual(['Row 0.', 'Row 20.']);
  fail = false;
  const retry = button('Retry Recall');
  retry.focus();
  fireEvent.click(retry);
  await settle();
  await settle();
  expect(requests('search').map((q) => q.offset)).toEqual([0, 20, 40, 40]);
  expect(shownRows()).toEqual(['Row 0.', 'Row 20.', 'Row 40.']);
  expect(button(/Row 40\./)).toHaveFocus();
  expect(requests('step')).toHaveLength(1);
});

it('settles a note pinned on an earlier batch after Load more', async () => {
  const rows: (typeof hit & { memory?: unknown })[] = rowsOf(30);
  await showRecall((q) => {
    if (q.action === 'remember') {
      const { kind, body, state } = q;
      rows[0] = {
        ...hit,
        first: 0,
        excerpt: 'Row 0.',
        memory: { kind, body, state, subject: '', expires: '', changed: '2026-12-15 10:00:00' },
      };
      return true;
    }
    return q.action === 'search' ? batchOf(rows, q.offset) : undefined;
  });
  fireEvent.click(loadMore());
  await settle();
  // Queries stay inside the first result: role lookups across 30 are slow.
  const first = within(document.querySelector('article') as HTMLElement);
  fireEvent.click(first.getByRole('button', { name: 'Memory and context' }));
  fireEvent.click(first.getByRole('button', { name: 'Pin memory' }));
  await settle();
  await settle();
  expect(screen.queryByText(/Checking the latest results/)).toBeNull();
  expect(shownRows()).toHaveLength(30);
});

it('shows each result once when the host skips changed messages', async () => {
  const rows = rowsOf(30);
  await showRecall((q) => {
    if (q.action !== 'search') return undefined;
    const page = batchOf(rows, q.offset);
    return { ...page, stale: !q.offset, hits: page.hits.filter((h) => ![3, 5].includes(h.first)) };
  });
  fireEvent.click(loadMore());
  await settle();
  expect(shownRows()).toHaveLength(28);
  expect(new Set(shownRows()).size).toBe(28);
});

it('returns focus to the current query when retrying a failed replacement', async () => {
  let fail = true;
  await showRecall((q) => {
    if (q.action === 'search' && q.query && fail) throw Error('History unavailable');
    return undefined;
  });
  const search = screen.getByRole('searchbox');
  change(search, 'decision');
  await settle();
  const retry = button('Retry Recall');
  retry.focus();
  fail = false;
  fireEvent.click(retry);
  await settle();
  await settle();
  expect(search).toHaveFocus();
  expect(search).toHaveValue('decision');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(button(/Original decision/)).toHaveFocus();
});

it('keeps focus on Load more when a skipped page adds no results', async () => {
  await showRecall((q) => {
    if (q.action !== 'search') return undefined;
    if (q.offset === 20) return { hits: [], more: true, stale: true };
    const first = q.offset ?? 0;
    return { hits: [{ ...hit, first, excerpt: `Row ${first}.` }], more: first < 40 };
  });
  const more = loadMore();
  more.focus();
  fireEvent.click(more);
  await settle();
  expect(more).toHaveFocus();
  fireEvent.click(more);
  await settle();
  expect(button(/Row 40\./)).toHaveFocus();
});

it('loads past a first batch the host skipped entirely', async () => {
  const rows = rowsOf(30);
  await showRecall((q) =>
    q.action === 'search'
      ? { ...batchOf(rows, q.offset), stale: true, ...(q.offset ? {} : { hits: [] }) }
      : undefined,
  );
  expect(screen.queryByText('No matches')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('Choose Load more');
  expect(screen.getByRole('status')).not.toHaveTextContent('No results');
  fireEvent.click(loadMore());
  await settle();
  expect(shownRows()).toHaveLength(10);
});

it('moves focus to Filters when choosing a topic takes its button away', async () => {
  await showRecall((q) =>
    q.action === 'groups'
      ? { topics: [{ name: 'release', count: 3, day: '2026-12-01' }], projects: [] }
      : undefined,
  );
  fireEvent.click(button('Topics'));
  await settle();
  button(/^release/).focus();
  fireEvent.click(button(/^release/));
  await settle();
  expect(button('Filters, 1 on')).toHaveFocus();
});

it('keeps the last results, dimmed, until the next search lands', async () => {
  const next = deferred();
  await showRecall((q) => (q.query ? next.promise : undefined));
  change(screen.getByRole('searchbox'), 'later');
  await settle();
  const region = button(/Original decision/).closest('.recall');
  expect(region).toHaveAttribute('data-pending');
  expect(screen.getByRole('status')).toHaveTextContent('Searching…');
  await act(async () => next.resolve({ hits: [], more: false }));
  expect(region).not.toHaveAttribute('data-pending');
  expect(screen.queryByText('Original decision')).toBeNull();
  expect(screen.getByText('No matches')).toBeInTheDocument();
  // The card isn't live, so the status says it for a screen reader.
  expect(screen.getByRole('status')).toHaveTextContent('No results for “later”');
});

it('keeps an obsolete result visible but cannot open it during a replacement search', async () => {
  const response = deferred();
  await showRecall((q) => (q.action === 'search' && q.query ? response.promise : undefined));
  const original = button(/Original decision/);
  change(screen.getByRole('searchbox'), 'new');
  fireEvent.click(original);
  expect(requests('window')).toHaveLength(0);
  await settle();
  expect(original).toBeVisible();
  expect(original).toBeDisabled();
  await act(async () => response.resolve({ hits: [hit], more: false }));
  expect(button(/Original decision/)).toBeEnabled();
});

it('moves from search to a current exchange while a later page loads or fails', async () => {
  const next = deferred();
  await showRecall((q) =>
    q.action !== 'search' ? undefined : q.offset ? next.promise : { hits: [hit], more: true },
  );
  fireEvent.click(loadMore());
  await settle();
  const search = screen.getByRole('searchbox');
  search.focus();
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(button(/Original decision/)).toHaveFocus();
  next.reject(Error('Page refused'));
  await settle();
  search.focus();
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(button(/Original decision/)).toHaveFocus();
  expect(button('Retry Recall')).toBeEnabled();
  expect(requests('window')).toHaveLength(0);
});

it('keeps current results navigable during Load more', async () => {
  const next = deferred();
  await showRecall((q) =>
    q.action !== 'search' ? undefined : q.offset ? next.promise : { hits: [hit], more: true },
  );
  fireEvent.click(loadMore());
  await settle();
  expect(button(/Original decision/)).toBeEnabled();
  await act(async () => next.resolve({ hits: [], more: false }));
});

it('prevents double submissions and keeps edits on a failed memory save', async () => {
  const write = deferred();
  await showRecall((q) => (q.action === 'remember' ? write.promise : undefined));
  fireEvent.click(button('Memory and context'));
  const note = screen.getByLabelText('Note for this familiar');
  change(note, 'Revised decision');
  fireEvent.click(button('Pin memory'));
  fireEvent.click(button('Pin memory'));
  expect(requests('remember')).toHaveLength(1);
  expect(button('Dismiss')).toBeDisabled();
  write.reject(Error('Save failed'));
  await settle();
  expect(note).toHaveValue('Revised decision');
  expect(button('Pin memory')).toBeEnabled();
  expect(screen.getByRole('alert')).toHaveTextContent('Save failed');
});

it('keeps a pending memory write locked when search remounts its result', async () => {
  const write = deferred();
  await showRecall((q) => {
    if (q.action === 'remember') return write.promise;
    if (q.action === 'search' && q.query) return { hits: [], more: false };
  });
  fireEvent.click(button('Memory and context'));
  fireEvent.click(button('Pin memory'));
  const search = screen.getByRole('searchbox');
  change(search, 'absent');
  await settle();
  expect(screen.queryByRole('article')).toBeNull();
  change(search, '');
  await settle();
  fireEvent.click(button('Memory and context'));
  expect(button('Pin memory')).toBeDisabled();
  expect(button('Dismiss')).toBeDisabled();
  expect(screen.getByText('Saving memory…')).toBeVisible();
  fireEvent.click(button('Dismiss'));
  expect(requests('remember')).toHaveLength(1);
  write.reject(Error('Busy'));
  await settle();
  expect(button('Pin memory')).toBeEnabled();
  expect(screen.getByRole('alert')).toHaveTextContent('Busy');
});

it('keeps each memory failure beside its editor until that result is retried', async () => {
  const retry = deferred();
  let writes = 0;
  await showRecall((q) => {
    if (q.action === 'search') return { hits: [hit, { ...hit, first: 2 }], more: false };
    if (q.action !== 'remember') return;
    writes++;
    if (writes === 3) return retry.promise;
    throw Error(`Failure ${writes}`);
  });
  const [first, second] = screen.getAllByRole('article').map((row) => within(row));
  if (!first || !second) throw Error('Expected both memory editors');
  for (const row of [first, second]) {
    fireEvent.click(row.getByText('Memory and context'));
    fireEvent.click(row.getByText('Pin memory'));
    await settle();
  }
  expect(first.getByRole('alert')).toHaveTextContent('Failure 1');
  expect(second.getByRole('alert')).toHaveTextContent('Failure 2');
  fireEvent.click(first.getByText('Pin memory'));
  expect(first.queryByRole('alert')).toBeNull();
  expect(second.getByRole('alert')).toHaveTextContent('Failure 2');
  expect(second.getByText('Dismiss')).toBeEnabled();
  retry.resolve({});
  await settle();
  expect(second.getByRole('alert')).toHaveTextContent('Failure 2');
});

it('announces a failed write while an invalid query hides its cached result', async () => {
  const write = deferred();
  await showRecall((q) => (q.action === 'remember' ? write.promise : undefined));
  fireEvent.click(button('Memory and context'));
  fireEvent.click(button('Pin memory'));
  const search = screen.getByRole('searchbox');
  change(search, '🦊'.repeat(129));
  expect(screen.queryByRole('article')).toBeNull();
  write.reject(Error('Save refused'));
  await settle();
  expect(screen.getByText(/Save refused/)).toBeVisible();
  change(search, '');
  await settle();
  expect(within(screen.getByRole('article')).getByRole('alert')).toHaveTextContent('Save refused');
  expect(screen.getAllByText(/Save refused/)).toHaveLength(1);
});

it.each([false, true])(
  'restores the refused note after search remounts its editor (failure while away = %s)',
  async (away) => {
    const write = deferred();
    await showRecall((q) => {
      if (q.action === 'remember') return write.promise;
      if (q.action === 'search' && q.query) return { hits: [], more: false };
    });
    fireEvent.click(button('Memory and context'));
    change(screen.getByLabelText('Memory type'), 'Preference');
    change(screen.getByLabelText('Keep through'), '2030-01-02');
    change(screen.getByLabelText(/Subject/), 'Theme');
    change(screen.getByLabelText('Note for this familiar'), 'Prefer dark colors');
    fireEvent.click(button('Pin memory'));
    const search = screen.getByRole('searchbox');
    change(search, 'absent');
    await settle();
    expect(screen.queryByRole('article')).toBeNull();
    if (away) {
      write.reject(Error('Busy'));
      await settle();
    }
    change(search, '');
    await settle();
    fireEvent.click(button('Memory and context'));
    if (!away) {
      write.reject(Error('Busy'));
      await settle();
    }
    expect(screen.getByRole('alert')).toHaveTextContent('Busy');
    expect(screen.getByLabelText('Note for this familiar')).toHaveValue('Prefer dark colors');
    expect(screen.getByLabelText('Memory type')).toHaveValue('Preference');
    expect(screen.getByLabelText('Keep through')).toHaveValue('2030-01-02');
    expect(screen.getByLabelText(/Subject/)).toHaveValue('Theme');
    expect(screen.getByRole('region', { name: 'Quote' })).toHaveTextContent(hit.excerpt);
    expect(requests('remember')).toHaveLength(1);
  },
);

it('checks memory limits in bytes before asking the host to save', async () => {
  await showRecall();
  fireEvent.click(button('Memory and context'));
  const note = screen.getByLabelText('Note for this familiar');
  change(note, '🌿'.repeat(1025));
  expect(button('Pin memory')).toBeDisabled();
  change(note, '🌿'.repeat(1024));
  expect(button('Pin memory')).toBeEnabled();
  change(screen.getByLabelText(/Subject/), 'é'.repeat(65));
  expect(button('Pin memory')).toBeDisabled();
});

it('matches a prefix in the right prose row after a tool', () => {
  const rows = [
    { id: '1', role: 'assistant', text: 'Search this' },
    { id: '1-1', role: 'assistant', text: 'Archived material' },
  ];
  expect(sourceRow(rows, 1, 'arch*')?.id).toBe('1-1');
});

it('keeps failed write feedback after switching to the Memory view', async () => {
  const write = deferred();
  await showRecall((q) => (q.action === 'remember' ? write.promise : undefined));
  fireEvent.click(button('Memory and context'));
  fireEvent.click(button('Pin memory'));
  fireEvent.click(button('Memory'));
  await settle();
  write.reject(Error('Write failed'));
  await settle();
  expect(screen.getByRole('alert')).toHaveTextContent('Write failed');
  expect(screen.getByText('Some earlier chats can’t be searched.')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('1 result');
});

it.each([false, true])('drops a retracted correction when refresh fails = %s', async (fail) => {
  const memory = {
    kind: 'Fact',
    body: 'Old corrected note',
    subject: 'Old subject',
    state: 'corrected',
    changed: '2026-12-12 12:30:01',
    expires: '2030-01-01',
  };
  let cleared = false;
  await showRecall((request) => {
    if (request.action === 'remember') {
      cleared = true;
      return true;
    }
    if (request.action === 'search') {
      if (cleared && fail) throw Error('Refresh failed');
      const current = cleared
        ? { ...memory, state: 'retracted', body: '', subject: '', expires: '' }
        : memory;
      return { hits: [{ ...hit, memory: current }], more: false };
    }
  });
  fireEvent.click(button('Memory and context'));
  expect(screen.getByLabelText('Note for this familiar')).toHaveValue(memory.body);
  fireEvent.click(button('Retract'));
  await settle();
  await settle();
  expect(cleared).toBe(true);
  if (fail) expect(screen.getByRole('alert')).toHaveTextContent('Refresh failed');
  expect(screen.getByText(/· retracted/)).toBeInTheDocument();
  expect(screen.queryByDisplayValue(memory.body)).toBeNull();
  expect(screen.queryByDisplayValue(memory.subject)).toBeNull();
  expect(screen.queryByText(memory.body, { exact: false })).toBeNull();
  expect(screen.queryByText(/Through 2030/)).toBeNull();
  fireEvent.click(button('Memory and context'));
  expect(screen.getByLabelText('Note for this familiar')).toHaveValue(hit.excerpt);
  expect(screen.getByLabelText(/Subject/)).toHaveValue('');
  expect(screen.getByLabelText(/Keep through/)).toHaveValue('');
  expect(screen.getByText(/Historical reference/)).toHaveTextContent(hit.excerpt);
});

it('keeps edits if the host refuses a retraction', async () => {
  const memory = {
    kind: 'Fact',
    body: 'Saved note',
    subject: 'Atlas',
    state: 'corrected',
    changed: '2026-12-12 12:30:01',
    expires: '',
  };
  await showRecall((q) => {
    if (q.action === 'remember') throw Error('Write refused');
    return { hits: [{ ...hit, memory }], more: false };
  });
  fireEvent.click(button('Memory and context'));
  change(screen.getByLabelText('Note for this familiar'), 'Unsubmitted edit');
  fireEvent.click(button('Retract'));
  await settle();
  expect(screen.getByRole('alert')).toHaveTextContent('Write refused');
  expect(screen.getByLabelText('Note for this familiar')).toHaveValue('Unsubmitted edit');
  expect(screen.getByLabelText(/Subject/)).toHaveValue('Atlas');
});

it('preserves an adjacent edit and a new edit while a retraction refresh is pending', async () => {
  const refresh = deferred();
  const memory = {
    kind: 'Fact',
    body: 'Old note',
    subject: 'Atlas',
    state: 'corrected',
    changed: '2026-12-12 12:30:01',
    expires: '',
  };
  const neighbor = { ...hit, first: 2, last: 2, excerpt: 'Other exchange' };
  let pending = false;
  await showRecall((q) => {
    if (q.action === 'remember') {
      pending = true;
      return true;
    }
    return pending ? refresh.promise : { hits: [{ ...hit, memory }, neighbor], more: false };
  });
  const [target, other] = screen.getAllByRole('article');
  if (!target || !other) throw Error('Both exchanges must be present');
  for (const row of [target, other]) fireEvent.click(within(row).getByText('Memory and context'));
  change(within(other).getByLabelText('Note for this familiar'), 'Keep me');
  fireEvent.click(within(target).getByText('Retract'));
  await settle();
  await settle();
  expect(screen.queryByDisplayValue(memory.body)).toBeNull();
  const first = screen.getAllByRole('article')[0];
  if (!first) throw Error('The original exchange must stay visible');
  fireEvent.click(within(first).getByText('Memory and context'));
  change(within(first).getByLabelText('Note for this familiar'), 'New edit');
  refresh.resolve({
    hits: [{ ...hit, memory: { ...memory, state: 'retracted', body: '', subject: '' } }, neighbor],
    more: false,
  });
  await settle();
  expect(screen.getByDisplayValue('Keep me')).toBeInTheDocument();
  expect(screen.getByDisplayValue('New edit')).toBeInTheDocument();
});

it('stops offering an obsolete quote after a confirmed correction and failed refresh', async () => {
  const memory = {
    kind: 'Fact',
    body: 'Obsolete address',
    subject: 'Atlas',
    state: 'corrected',
    changed: '2026-12-12 12:30:01',
    expires: '',
  };
  let written = false;
  await showRecall((q) => {
    if (q.action === 'remember') {
      written = true;
      return true;
    }
    if (written) throw Error('Refresh failed');
    return { hits: [{ ...hit, memory }], more: false };
  });
  fireEvent.click(button('Memory and context'));
  change(screen.getByLabelText('Note for this familiar'), 'Corrected address');
  fireEvent.click(button('Save correction'));
  await settle();
  await settle();
  expect(written).toBe(true);
  expect(screen.getByRole('alert')).toHaveTextContent('Refresh failed');
  expect(screen.queryAllByText(/Obsolete address/)).toHaveLength(0);
});

it('waits for the host to resolve subject replacement and keeps new edits', async () => {
  const refresh = deferred();
  const memory = {
    kind: 'Decision',
    body: 'Replace this plan',
    subject: 'Atlas',
    state: 'pinned',
    changed: '2026-12-01 12:31:00',
    expires: '',
  };
  const prior = { ...hit, first: 2, last: 2, excerpt: 'Earlier exchange', memory };
  const neighbor = { ...hit, first: 3, last: 3, excerpt: 'Unrelated' };
  let pending = false;
  await showRecall((q) => {
    if (q.action === 'remember') {
      pending = true;
      return true;
    }
    return pending ? refresh.promise : { hits: [hit, prior, neighbor], more: false };
  });
  const [target, old, other] = screen.getAllByRole('article');
  if (!target || !old || !other) throw Error('Missing exchanges');
  for (const row of [target, old, other])
    fireEvent.click(within(row).getByText('Memory and context'));
  const edit = (row: HTMLElement, value: string) =>
    change(within(row).getByLabelText('Note for this familiar'), value);
  edit(other, 'Keep this edit');
  edit(target, 'Current plan');
  change(within(target).getByLabelText(/Subject/), ' atlas ');
  fireEvent.click(within(target).getByText('Pin memory'));
  await settle();
  await settle();
  for (const row of [target, old]) expect(within(row).queryByText('Add quote to draft')).toBeNull();
  expect(within(other).getByText('Add quote to draft')).toBeEnabled();
  edit(target, 'Next edit');
  const changed = '2026-12-12 12:32:00';
  refresh.resolve({
    hits: [
      { ...hit, memory: { ...memory, changed, subject: 'atlas', body: 'Current plan' } },
      { ...prior, memory: { ...memory, changed, state: 'superseded' } },
      neighbor,
    ],
    more: false,
  });
  await settle();
  expect(screen.getByDisplayValue('Next edit')).toBeInTheDocument();
  expect(screen.getByDisplayValue('Keep this edit')).toBeInTheDocument();
  expect(within(target).getByText(/Historical reference/)).toHaveTextContent('Current plan');
  expect(within(old).getByText(/Historical reference/)).toHaveTextContent(prior.excerpt);
});

it('keeps a refused correction editable and quotes only the saved note', async () => {
  const memory = {
    kind: 'Fact',
    body: 'Saved address',
    subject: 'Atlas',
    state: 'corrected',
    changed: '2026-12-12 12:30:01',
    expires: '',
  };
  await showRecall((q) => {
    if (q.action === 'remember') throw Error('Write refused');
    return { hits: [{ ...hit, memory }], more: false };
  });
  fireEvent.click(button('Memory and context'));
  change(screen.getByLabelText('Note for this familiar'), 'Unsaved address');
  fireEvent.click(button('Save correction'));
  await settle();
  expect(screen.getByRole('alert')).toHaveTextContent('Write refused');
  expect(screen.getByLabelText('Note for this familiar')).toHaveValue('Unsaved address');
  expect(screen.getByText(/Historical reference/)).toHaveTextContent('Saved address');
});

it('retries a failed refresh without another write or discarding an edit and honors expiry', async () => {
  const memory = {
    kind: 'Decision',
    body: 'Past plan',
    subject: '',
    state: 'expired',
    changed: '2026-12-12 12:30:01',
    expires: '2001-01-01',
  };
  let writes = 0;
  let fail = true;
  await showRecall((q) => {
    if (q.action === 'remember') {
      writes++;
      return true;
    }
    if (!writes) return { hits: [hit], more: false };
    if (fail) throw Error('No current results');
    return { hits: [{ ...hit, memory }], more: false };
  });
  fireEvent.click(button('Memory and context'));
  change(screen.getByLabelText('Note for this familiar'), memory.body);
  change(screen.getByLabelText(/Keep through/), memory.expires);
  fireEvent.click(button('Pin memory'));
  await settle();
  await settle();
  expect(screen.getByRole('alert')).toHaveTextContent('No current results');
  expect(screen.queryByText(/Historical reference/)).toBeNull();
  expect(button('Save correction')).toBeDisabled();
  change(screen.getByLabelText('Note for this familiar'), 'Unsubmitted plan');
  fail = false;
  fireEvent.click(button('Retry Recall'));
  await settle();
  await settle();
  expect(writes).toBe(1);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByLabelText('Note for this familiar')).toHaveValue('Unsubmitted plan');
  expect(screen.getByText(/Historical reference/)).toHaveTextContent(hit.excerpt);
  expect(button('Save correction')).toBeEnabled();
});

const datedNote = {
  kind: 'Fact',
  body: 'Temporary plan',
  subject: '',
  changed: '',
  state: 'corrected',
  expires: '2030-01-02',
};
const beforeMidnight = '2030-01-02T23:59:59Z';

it.each(['pinned', 'corrected'])(
  'expires a retained %s note at UTC midnight without discarding edits',
  async (state) => {
    const onDraft = vi.fn();
    await showRecall(
      () => ({ hits: [{ ...hit, memory: { ...datedNote, state } }], more: false }),
      onDraft,
      'Unsent',
      beforeMidnight,
    );
    fireEvent.click(button('Memory and context'));
    change(screen.getByLabelText('Note for this familiar'), 'Still editing');
    expect(screen.getByText(/Historical reference/)).toHaveTextContent('Temporary plan');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(screen.getByText(/· expired/)).toBeInTheDocument();
    expect(screen.getByText(/Historical reference/)).toHaveTextContent(hit.excerpt);
    expect(screen.getByLabelText('Note for this familiar')).toHaveValue('Still editing');
    expect(onDraft).not.toHaveBeenCalled();
    fireEvent.click(button('Add quote to draft'));
    expect(onDraft).toHaveBeenCalledWith('Unsent\n\n' + quoteRecall(hit));
  },
);

it.each([true, false])(
  'rechecks the preview after suspended timers before toggling a quote (included %s)',
  async (included) => {
    const onDraft = vi.fn();
    const row = { ...hit, memory: datedNote };
    const draft = included
      ? 'Unsent\n\n' + quoteRecall({ ...hit, memory: { ...datedNote, expires: '' } })
      : 'Unsent';
    await showRecall(() => ({ hits: [row], more: false }), onDraft, draft, beforeMidnight);
    fireEvent.click(button('Memory and context'));
    const action = button(included ? 'Remove quote from draft' : 'Add quote to draft');
    vi.setSystemTime(new Date('2030-01-03T00:05:00Z'));
    fireEvent.click(action);
    expect(onDraft).not.toHaveBeenCalled();
    expect(screen.getByText(/Historical reference/)).toHaveTextContent(hit.excerpt);
    fireEvent.click(button('Add quote to draft'));
    expect(onDraft).toHaveBeenCalledWith(draft + '\n\n' + quoteRecall(hit));
  },
);

it('honors host decisions and keeps undated notes available', () => {
  for (const state of ['expired', 'superseded', 'dismissed', 'retracted']) {
    expect(quoteRecall({ ...hit, memory: { ...datedNote, state, expires: '' } })).toEqual(
      quoteRecall(hit),
    );
  }
  expect(quoteRecall({ ...hit, memory: { ...datedNote, expires: '' } })).toContain(datedNote.body);
});

it.each([
  { type: 'text_delta', text: '' },
  { type: 'tool_end', tool_id: 'lookup', result: 'Other content' },
  { type: 'tool_result', tool_use_id: 'lookup', content: 'Other content' },
])('opens a later passage joined across $type in its rendered row', async (gap) => {
  const events = [
    { type: 'text_delta', text: 'Atlas', session_id: 'previous' },
    { type: 'text_delta', text: 'Project ', session_id: 'old' },
    { ...gap, session_id: 'old' },
    { type: 'text_delta', text: 'Atlas', session_id: 'old' },
  ];
  const open = await showRecall((q) =>
    q.action === 'window'
      ? { first: 3, events }
      : { hits: [{ ...hit, first: 3, last: 3, role: 'assistant', excerpt: 'Atlas' }] },
  );
  fireEvent.click(button(/Atlas/));
  await settle();
  expect(open).toHaveBeenCalledWith(
    expect.objectContaining({
      first: '1',
      // Names the button it came from, so focus can go back there.
      result: button(/Atlas/).dataset.result,
      messages: [
        { id: '0', role: 'assistant', text: 'Atlas' },
        { id: '1', role: 'assistant', text: 'Project Atlas' },
      ],
    }),
  );
  expect(requests('window')).toEqual([expect.objectContaining({ first: 3 })]);
});

it('does not substitute adjacent prose for a tool or a hidden delta', async () => {
  const events = [
    { type: 'text_delta', text: 'Atlas' },
    { type: 'tool_start', tool_name: 'Read', tool_id: 'tool' },
    { type: 'text_delta', text: '```coven-permission-request\n{}\n```' },
    { type: 'text_delta', text: '', session_id: 'other' },
  ];
  for (const first of [1, 2, 3]) {
    const open = await showRecall((q) =>
      q.action === 'window'
        ? { first, events }
        : { hits: [{ ...hit, first, last: first, role: 'assistant' }] },
    );
    fireEvent.click(button(/Original decision/));
    await settle();
    expect(open).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('cannot be displayed');
    expect(screen.queryByRole('button', { name: 'Retry exchange' })).toBeNull();
    cleanup();
  }
});

it('opens the first prose for blank searches regardless of later punctuation', () => {
  const rows = [
    { id: '1', role: 'assistant', text: 'First paragraph' },
    { id: '1-2', role: 'assistant', text: 'Second paragraph.' },
  ];
  expect(sourceRow(rows, 1, '')?.id).toBe('1');
  expect(sourceRow(rows, 1, '  ')?.id).toBe('1');
  expect(sourceRow(rows, 1, 'second')?.id).toBe('1-2');
});

it('leaves composition keys to the input method in Recall search and Filters', async () => {
  await showRecall();
  const search = screen.getByRole('searchbox');
  const filters = button('Filters');
  fireEvent.click(filters);
  search.focus();
  expect(fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })).toBe(true);
  expect(search).toHaveFocus();
  for (const key of [{ isComposing: true }, { keyCode: 229 }]) {
    expect(fireEvent.keyDown(search, { key: 'Escape', ...key })).toBe(true);
    expect(filters).toHaveAttribute('aria-expanded', 'true');
  }
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(filters).toHaveAttribute('aria-expanded', 'false');
});

it('reserves modified result keys for browser and assistive navigation', async () => {
  await showRecall(() => ({ hits: rowsOf(3), more: false }));
  const first = button(/Row 0\./);
  first.focus();
  for (const modifier of [
    { altKey: true },
    { metaKey: true },
    { ctrlKey: true },
    { shiftKey: true },
  ]) {
    expect(fireEvent.keyDown(first, { key: 'ArrowDown', ...modifier })).toBe(true);
    expect(first).toHaveFocus();
  }
  fireEvent.keyDown(first, { key: 'ArrowDown' });
  expect(button(/Row 1\./)).toHaveFocus();
});

it('keeps filters behind one button, shows each as a removable chip, and closes on Escape', async () => {
  await showRecall(undefined, undefined, undefined, '2026-03-20T12:00:00Z');
  // The instant March 1 starts where the reader is.
  const march = new Date(2026, 2, 1).toISOString();
  const filters = button('Filters');
  expect(filters).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByLabelText('From')).toBeNull();

  fireEvent.click(filters);
  expect(filters).toHaveAttribute('aria-expanded', 'true');
  expect(screen.queryByText(/UTC/)).toBeNull();
  fireEvent.click(button('Decisions only'));
  change(screen.getByLabelText('From'), '2026-03-01');
  await settle();
  expect(requests('search').at(-1)).toMatchObject({ kind: 'Decision', after: march });
  expect(button('Filters, 2 on')).toBeInTheDocument();

  fireEvent.keyDown(screen.getByLabelText('From'), { key: 'Escape' });
  expect(screen.queryByLabelText('From')).toBeNull();
  expect(button('Filters, 2 on')).toHaveFocus();

  fireEvent.click(button('Remove filter: Decisions'));
  await settle();
  expect(requests('search').at(-1)).toMatchObject({ kind: '', after: march });
  expect(button('Filters, 1 on')).toHaveFocus();
  expect(button('Remove filter: From Mar 1')).toBeInTheDocument();
});

it('says what to change when nothing matches, and offers Clear all once something is set', async () => {
  await showRecall((q) => (q.action === 'search' ? { hits: [], more: false } : undefined));
  expect(screen.getByText('No matches')).toBeInTheDocument();
  // Off screen, not display: none, so a screen reader still hears it.
  expect(screen.getByRole('status')).toHaveClass('coven-sr-only');
  expect(screen.getByText(/End a word with \* to match its beginning\./)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
  change(screen.getByRole('searchbox'), 'nothing');
  await settle();
  fireEvent.click(
    within(screen.getByText('No matches').parentElement as HTMLElement).getByRole('button', {
      name: 'Clear all',
    }),
  );
  await settle();
  expect(screen.getByRole('searchbox')).toHaveValue('');
  expect(screen.getByRole('searchbox')).toHaveFocus();
});

it('clears the search words and keeps the caret in the field', async () => {
  await showRecall();
  expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  change(screen.getByRole('searchbox'), 'decision');
  await settle();
  fireEvent.click(button('Clear search'));
  await settle();
  expect(screen.getByRole('searchbox')).toHaveValue('');
  expect(screen.getByRole('searchbox')).toHaveFocus();
  expect(requests('search').at(-1)).toMatchObject({ query: '' });
});

it('says whether a memory has an end date', async () => {
  await showRecall();
  fireEvent.click(button('Memory and context'));
  expect(screen.getByText(/No end date, so the memory stays/)).toBeInTheDocument();
  change(screen.getByLabelText('Keep through'), '2030-01-02');
  expect(screen.queryByText(/No end date/)).toBeNull();
  expect(screen.getByText(/Clear the date to keep the memory/)).toBeInTheDocument();
});

it('names the familiar’s history and describes the prefix search', async () => {
  await showRecall();
  const search = screen.getByRole('searchbox', { name: 'Search this familiar’s history' });
  expect(search).toHaveAccessibleDescription(/End a word with \* to match its beginning/);
});

it('points a stale page to Rebuild index in plain words', async () => {
  await showRecall((q) =>
    q.action === 'search' ? { hits: [hit], more: false, stale: true } : undefined,
  );
  expect(screen.getByRole('group', { name: 'Some messages changed' })).toHaveTextContent(
    'choose Rebuild index',
  );
});

const recallGroups = {
  topics: ['release', 'archive', 'fixtures'].map((name) => ({ name, count: 2, day: '2026-01-01' })),
  projects: [{ name: 'notes', count: 1, day: '2026-02-01' }],
  refinements: [{ axis: 'topic', original: 'former', replacement: '' }],
};

async function editGroup(handler?: (request: Request) => unknown, projects = false) {
  await showRecall((q) => handler?.(q) ?? (q.action === 'groups' ? recallGroups : undefined));
  fireEvent.click(button(projects ? 'Projects' : 'Topics'));
  await settle();
  fireEvent.click(button(projects ? /^notes/ : /^release/));
  await settle();
  fireEvent.click(button(projects ? 'Edit notes' : 'Edit release'));
}

it('checks trimmed group names against the host byte limit before saving', async () => {
  await editGroup(undefined, true);
  const rename = screen.getByLabelText('Rename');
  change(rename, 'notes  ');
  expect(button('Save name')).toBeDisabled();
  change(rename, 'é'.repeat(51));
  expect(rename).toHaveAccessibleDescription(/100 bytes/);
  expect(rename).toHaveAttribute('aria-invalid', 'true');
  fireEvent.click(button('Save name'));
  expect(requests('refine')).toHaveLength(0);
  change(rename, `  ${'é'.repeat(50)}`);
  expect(rename).not.toHaveAttribute('aria-invalid', 'true');
  fireEvent.click(button('Save name'));
  await settle();
  expect(requests('refine')).toEqual([
    expect.objectContaining({ kind: 'project', query: 'notes', body: 'é'.repeat(50) }),
  ]);
});

it('cannot merge into a target no longer offered after a group refresh', async () => {
  let refreshed = false;
  await editGroup((q) => {
    if (q.action === 'remember') refreshed = true;
    if (q.action === 'groups' && refreshed)
      return { ...recallGroups, topics: recallGroups.topics.filter((g) => g.name !== 'archive') };
  });
  change(screen.getByLabelText('Merge into'), 'archive');
  expect(button('Merge')).toBeEnabled();
  fireEvent.click(button('Memory and context'));
  fireEvent.click(button('Pin memory'));
  await settle();
  expect(screen.queryByRole('option', { name: 'Archive' })).toBeNull();
  expect(button('Merge')).toBeDisabled();
  fireEvent.click(button('Merge'));
  expect(requests('refine')).toHaveLength(0);
  change(screen.getByLabelText('Merge into'), 'fixtures');
  fireEvent.click(button('Merge'));
  await settle();
  expect(requests('refine').at(-1)).toMatchObject({ query: 'release', body: 'fixtures' });
});

it('blocks competing group changes while allowing navigation during a rename', async () => {
  const changeGroup = deferred();
  await editGroup((q) => (q.action === 'refine' ? changeGroup.promise : undefined));
  change(screen.getByLabelText('Rename'), 'Deployment');
  change(screen.getByLabelText('Merge into'), 'archive');
  fireEvent.click(button('Save name'));
  expect(screen.getByLabelText('Rename')).toBeDisabled();
  expect(screen.getByText('Saving group changes…')).toBeVisible();
  fireEvent.click(button('Save name'));
  fireEvent.click(button('Merge'));
  fireEvent.click(button(/^Hide/));
  fireEvent.click(button('Local history'));
  fireEvent.click(button('Show former again'));
  expect(requests('refine')).toHaveLength(1);
  expect(requests('split')).toHaveLength(0);
  fireEvent.click(button('Clear all'));
  await settle();
  changeGroup.resolve(true);
  await settle();
  expect(screen.queryByRole('button', { name: /Remove filter/ })).toBeNull();
  expect(screen.queryByText('Saving group changes…')).toBeNull();
  expect(screen.getByRole('searchbox')).toHaveFocus();
});

it('follows a renamed topic when the search changed while it was saving', async () => {
  const changeGroup = deferred();
  await editGroup((q) => (q.action === 'refine' ? changeGroup.promise : undefined));
  change(screen.getByLabelText('Rename'), 'Deployment');
  fireEvent.click(button('Save name'));
  change(screen.getByRole('searchbox'), 'decision');
  await settle();
  changeGroup.resolve(true);
  await settle();
  await settle();
  expect(button('Remove filter: Deployment')).toBeVisible();
  expect(requests('search').at(-1)).toMatchObject({ query: 'decision', topic: 'Deployment' });
  expect(screen.getByLabelText('Rename')).toHaveValue('');
});

it('recovers a refused rename without retrying the index or leaving a load error', async () => {
  let fail = true;
  await editGroup((q) => {
    if (q.action === 'refine' && fail) throw Error('Library busy');
  });
  change(screen.getByLabelText('Rename'), 'Deployment');
  fireEvent.click(button('Save name'));
  await settle();
  expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t update the topic');
  expect(screen.getByRole('alert')).toHaveTextContent('Library busy');
  expect(screen.queryByRole('button', { name: 'Retry Recall' })).toBeNull();
  expect(screen.getByLabelText('Rename')).toHaveValue('Deployment');
  fail = false;
  fireEvent.click(button('Save name'));
  await settle();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('Remove filter: Deployment')).toBeVisible();
  expect(requests('step')).toHaveLength(1);
});

it('identifies a failed undo after Local history is closed', async () => {
  const undo = deferred();
  await showRecall((q) => {
    if (q.action === 'groups') return recallGroups;
    if (q.action === 'split') return undo.promise;
  });
  fireEvent.click(button('Local history'));
  fireEvent.click(button('Show former again'));
  fireEvent.click(button('Local history'));
  undo.reject(Error('Library busy'));
  await settle();
  const alert = screen.getByRole('alert');
  expect(alert).toBeVisible();
  expect(alert).toHaveTextContent('Couldn’t update the topic “former”');
  expect(alert).toHaveTextContent('Library busy');
});

it('keeps focus on Filters after restoring a hidden group removes its button', async () => {
  let restored = false;
  await showRecall((q) => {
    if (q.action === 'groups')
      return restored ? { ...recallGroups, refinements: [] } : recallGroups;
    if (q.action === 'split') restored = true;
  });
  fireEvent.click(button('Local history'));
  const restore = button('Show former again');
  restore.focus();
  fireEvent.click(restore);
  await settle();
  expect(restore).not.toBeInTheDocument();
  expect(button('Filters, 1 on')).toHaveFocus();
});

it('does not pull focus back from search when a delayed hide finishes', async () => {
  const hide = deferred();
  await editGroup((q) => (q.action === 'refine' ? hide.promise : undefined));
  const action = button('Hide release');
  action.focus();
  fireEvent.click(action);
  const search = screen.getByRole('searchbox');
  search.focus();
  hide.resolve(true);
  await settle();
  expect(action).not.toBeInTheDocument();
  expect(search).toHaveFocus();
});

it('moves focus from the named Hide action to the remaining Filters control', async () => {
  await editGroup();
  const action = button('Hide release');
  action.focus();
  fireEvent.click(action);
  await settle();
  expect(action).not.toBeInTheDocument();
  expect(button('Filters')).toHaveFocus();
});

it('merges a topic into another by choosing it, not by typing its name', async () => {
  vi.useFakeTimers();
  call.mockImplementation(async (_, { request }) => {
    if (request.action === 'step') return { more: false, partial: false };
    if (request.action === 'groups')
      return {
        topics: [
          { name: 'release', count: 3, day: '2026-12-01' },
          { name: 'releases', count: 1, day: '2026-11-01' },
        ],
        projects: [],
      };
    if (request.action === 'refine') return true;
    return { hits: [hit], more: false };
  });
  await act(async () => {
    render(
      <Recall
        familiar="f"
        head="current"
        archived={false}
        onOpen={vi.fn()}
        onDraft={vi.fn()}
        draft=""
      />,
    );
  });
  await settle();
  fireEvent.click(button('Topics'));
  await settle();
  fireEvent.click(button(/^releases/));
  await settle();
  fireEvent.click(button('Edit releases'));
  // Choosing only picks the topic; nothing merges until Merge is pressed.
  expect(button('Merge')).toBeDisabled();
  change(screen.getByLabelText('Merge into'), 'release');
  expect(requests('refine')).toHaveLength(0);
  fireEvent.click(button('Merge'));
  await settle();
  expect(requests('refine').at(-1)).toMatchObject({
    kind: 'topic',
    query: 'releases',
    body: 'release',
  });
  // The view follows the merge to the group it joined.
  expect(button('Remove filter: release')).toBeInTheDocument();
});

it('moves between results with the arrow keys, Home and End', async () => {
  await showRecall(() => ({
    hits: ['One', 'Two', 'Three'].map((excerpt, first) => ({ ...hit, first, excerpt })),
    more: false,
  }));
  const one = button(/One/);
  one.focus();
  fireEvent.keyDown(one, { key: 'ArrowDown' });
  expect(button(/Two/)).toHaveFocus();
  fireEvent.keyDown(button(/Two/), { key: 'End' });
  expect(button(/Three/)).toHaveFocus();
  fireEvent.keyDown(button(/Three/), { key: 'ArrowDown' });
  expect(button(/Three/)).toHaveFocus();
  fireEvent.keyDown(button(/Three/), { key: 'Home' });
  expect(one).toHaveFocus();
  // Preserve caret movement in the search field.
  const search = screen.getByRole('searchbox');
  search.focus();
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  expect(search).toHaveFocus();
  fireEvent.keyDown(search, { key: 'Enter', isComposing: true });
  expect(search).toHaveFocus();
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(one).toHaveFocus();
  fireEvent.keyDown(one, { key: 'ArrowUp' });
  expect(search).toHaveFocus();
  change(search, 'different');
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(search).toHaveFocus();
});

it('announces one summary per search, naming the words', async () => {
  await showRecall();
  change(screen.getByRole('searchbox'), 'decision');
  await settle();
  expect(screen.getByRole('status')).toHaveTextContent('1 result for “decision”');
});

it('accepts a date committed on blur and clears dates without changing the query', async () => {
  await showRecall();
  change(screen.getByRole('searchbox'), 'archive');
  fireEvent.click(button('Filters'));
  const start = screen.getByLabelText('From') as HTMLInputElement;
  expect(start).toHaveAccessibleDescription(/choose Today first/);
  start.value = '2026-09-15';
  fireEvent.blur(start);
  await settle();
  expect(requests('search').at(-1)).toMatchObject({
    query: 'archive',
    after: new Date(2026, 8, 15).toISOString(),
  });
  fireEvent.click(button('Today'));
  expect(screen.getByLabelText('Through')).toHaveValue(start.value);
  expect(start.value).not.toEqual('');
  fireEvent.click(button('Clear dates'));
  expect(start).toHaveFocus();
  expect(start.value).toBe('');
  expect(screen.getByRole('searchbox')).toHaveValue('archive');
});

it('commits both native date fields on Done without focus or change events', async () => {
  await showRecall();
  fireEvent.click(button('Filters'));
  (screen.getByLabelText('From') as HTMLInputElement).value = '2026-09-15';
  (screen.getByLabelText('Through') as HTMLInputElement).value = '2026-09-16';
  fireEvent.click(button('Done'));
  await settle();
  expect(requests('search').at(-1)).toMatchObject({
    after: new Date(2026, 8, 15).toISOString(),
    before: new Date(2026, 8, 17).toISOString(),
  });
  expect(button('Filters, 1 on')).toHaveFocus();
});
