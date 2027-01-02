import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CovenHandoff } from '../lib/coven-runtime';
import { HandoffPanel } from './handoff-panel';

afterEach(() => {
  vi.useRealTimers();
});

async function showResults(add = vi.fn<(result: string) => string | undefined>()) {
  const handoffs: CovenHandoff[] = ['Bram', 'Cole'].map((name, index) => ({
    runId: name,
    fromFamiliarId: 'a',
    fromSessionId: null,
    toFamiliarId: name,
    toSessionId: name,
    startedMs: 1_760_000_000_000 + index * 60_000,
    status: 'finished',
    events: [
      { type: 'user', message: { content: [{ type: 'text', text: 'Review.' }] } },
      { type: 'assistant', message: { content: [{ type: 'text', text: `From ${name}.` }] } },
    ],
  }));
  await act(async () => {
    render(
      <HandoffPanel
        familiarId="a"
        familiars={['Bram', 'Cole'].map((name) => ({ id: name, name }))}
        listHandoffs={async () => handoffs}
        refreshKey={1}
        onOpenChat={vi.fn()}
        onAddResult={add}
      />,
    );
  });
  return screen.getAllByRole('button', { name: 'Add result to message' });
}

it('describes the reply behind each Add result action without changing the quote', async () => {
  const add = vi.fn<(result: string) => string | undefined>();
  const [bram, cole] = await showResults(add);
  if (!bram || !cole) throw Error('Expected both handoff actions');
  expect(bram).toHaveAccessibleDescription(/Bram/);
  expect(cole).toHaveAccessibleDescription(/Cole/);
  fireEvent.click(cole);
  expect(add).toHaveBeenCalledExactlyOnceWith('From Cole.');
});

it('keeps a refused quote readable until retry, then clears the success message', async () => {
  vi.useFakeTimers();
  const add = vi
    .fn<(result: string) => string | undefined>()
    .mockReturnValueOnce('Shorten your draft.');
  const [button] = await showResults(add);
  if (!button) throw Error('Missing handoff action');
  fireEvent.click(button);
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  expect(screen.getByText('Shorten your draft.')).toBeVisible();
  fireEvent.click(button);
  expect(screen.queryByText('Shorten your draft.')).toBeNull();
  expect(screen.getByText('Added to your message.')).toBeVisible();
  await act(async () => vi.advanceTimersByTimeAsync(6000));
  expect(screen.queryByText('Added to your message.')).toBeNull();
  expect(add).toHaveBeenCalledTimes(2);
});
