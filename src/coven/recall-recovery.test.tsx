import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Recall } from './recall';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async (original) => ({
  ...(await original<typeof import('@tauri-apps/api/core')>()),
  invoke,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  invoke.mockReset();
});

const indexed = { more: false, partial: false };
const page = {
  hits: [
    {
      session: 'old',
      hash: 'digest',
      first: 1,
      last: 1,
      day: '2026-01-09T12:00:00Z',
      role: 'user',
      excerpt: 'Original decision',
    },
  ],
  more: false,
};

const button = (name: string) => screen.getByRole('button', { name });
const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });

async function mount(handle: (action: string) => unknown) {
  vi.useFakeTimers();
  const actions: string[] = [];
  invoke.mockImplementation(async (_, { request }) => {
    const action = request.action;
    actions.push(action);
    return (
      handle(action) ??
      (action === 'groups' ? { topics: [], projects: [] } : action === 'search' ? page : indexed)
    );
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
  return actions;
}

function deferred() {
  let resolve!: (value: typeof indexed) => void;
  const promise = new Promise<typeof indexed>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('keeps a rebuild single-flight through the last index step', async () => {
  const first = deferred();
  const last = deferred();
  let started = false;
  const actions = await mount((action) => {
    if (action === 'rebuild') {
      started = true;
      return first.promise;
    }
    if (action === 'step' && started) return last.promise;
  });
  fireEvent.click(button('Local history'));
  const rebuild = button('Rebuild index');
  rebuild.focus();
  fireEvent.click(rebuild);
  fireEvent.click(rebuild);
  expect(actions.filter((action) => action === 'rebuild')).toHaveLength(1);
  first.resolve({ more: true, partial: false });
  await settle();
  expect(rebuild).toHaveAttribute('aria-disabled', 'true');
  expect(rebuild).toHaveFocus();
  fireEvent.click(rebuild);
  expect(actions.filter((action) => action === 'rebuild')).toHaveLength(1);
  last.resolve(indexed);
  await settle();
  expect(rebuild).not.toHaveAttribute('aria-disabled');
  expect(rebuild).toHaveFocus();
});

it.each(['rebuild', 'step'])(
  'retries the failed %s without losing completed index work',
  async (failed) => {
    let started = false;
    let refused = false;
    const actions = await mount((action) => {
      if (action === 'rebuild') started = true;
      if (!started || refused) return;
      if (action === failed) {
        refused = true;
        throw Error('Index busy');
      }
      if (action === 'rebuild') return { more: true, partial: false };
    });
    fireEvent.click(button('Local history'));
    fireEvent.click(button('Rebuild index'));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('Index busy');
    fireEvent.click(button('Retry Recall'));
    await settle();
    expect(actions.filter((action) => action === 'step' || action === 'rebuild')).toEqual(
      failed === 'rebuild' ? ['step', 'rebuild', 'rebuild'] : ['step', 'rebuild', 'step', 'step'],
    );
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

it('retires a failed group read when a memory write refreshes groups', async () => {
  let groups = 0;
  await mount((action) => {
    if (action === 'groups' && ++groups === 1) throw Error('Groups unavailable');
  });
  expect(screen.getByRole('alert')).toHaveTextContent('Groups unavailable');
  fireEvent.click(button('Memory and context'));
  fireEvent.click(button('Pin memory'));
  await settle();
  await settle();
  expect(groups).toBe(2);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps an interrupted index visible when groups still load', async () => {
  let steps = 0;
  const actions = await mount((action) => {
    if (action !== 'step') return;
    if (++steps === 1) return { more: true, partial: false };
    throw Error('Index interrupted');
  });
  await settle();
  expect(actions).toContain('groups');
  expect(screen.getByRole('alert')).toHaveTextContent('Index interrupted');
});

it('keeps one retry in flight while confirming a saved memory', async () => {
  let reads = 0;
  const refresh = deferred();
  const actions = await mount((action) => {
    if (action !== 'search') return;
    if (++reads === 2) throw Error('Results unavailable');
    if (reads > 2) return refresh.promise.then(() => page);
  });
  fireEvent.click(button('Memory and context'));
  fireEvent.click(button('Pin memory'));
  await settle();
  await settle();
  expect(screen.getByRole('alert')).toHaveTextContent('Results unavailable');
  fireEvent.click(button('Retry Recall'));
  await settle();
  const retry = screen.queryByRole('button', { name: 'Retry Recall' });
  if (retry) fireEvent.click(retry);
  await settle();
  expect(reads).toBe(3);
  refresh.resolve(indexed);
  await settle();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(actions.filter((action) => action === 'remember')).toHaveLength(1);
});
