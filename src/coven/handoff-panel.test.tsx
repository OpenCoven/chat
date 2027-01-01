import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { type CovenHandoff, DamagedHandoffs } from '../lib/coven-runtime';
import { HandoffPanel } from './handoff-panel';

const row: CovenHandoff = {
  runId: 'run',
  fromFamiliarId: 'a',
  toFamiliarId: 'b',
  fromSessionId: null,
  toSessionId: null,
  status: 'finished',
  startedMs: 1000,
};
function props() {
  return {
    familiarId: 'a',
    familiars: [
      { id: 'a', name: 'Astra' },
      { id: 'b', name: 'Bram' },
    ],
    listHandoffs: vi.fn().mockResolvedValue([row]),
    refreshKey: 1,
    onOpenChat: vi.fn(),
    onAddResult: vi.fn(),
  };
}
it('leaves history visible without offering to navigate to a removed familiar', async () => {
  const data = props();
  const view = render(<HandoffPanel {...data} />);
  expect(await screen.findByText('To Bram')).toBeVisible();
  view.rerender(<HandoffPanel {...data} familiars={data.familiars.slice(0, 1)} />);
  expect(screen.getByText('To b')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Open .*chat/ })).toBeNull();
  expect(screen.getByText('This familiar is no longer available.')).toBeVisible();
});
it('distinguishes two familiar chat buttons with the same display name', async () => {
  const data = props();
  data.familiars.push({ id: 'c', name: 'Bram' });
  data.listHandoffs.mockResolvedValue([row, { ...row, runId: 'other', toFamiliarId: 'c' }]);
  render(<HandoffPanel {...data} />);
  expect(await screen.findByRole('button', { name: 'Open Bram (b)’s chat' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Open Bram (c)’s chat' })).toBeEnabled();
});
it('ignores a retry that returns after a newer automatic refresh', async () => {
  const data = props();
  let resolve!: (rows: CovenHandoff[]) => void;
  const pending = new Promise<CovenHandoff[]>((done) => {
    resolve = done;
  });
  data.listHandoffs.mockRejectedValueOnce(new Error('Busy')).mockReturnValueOnce(pending);
  const view = render(<HandoffPanel {...data} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  view.rerender(<HandoffPanel {...data} refreshKey={2} />);
  expect(await screen.findByText('To Bram')).toBeVisible();
  await act(async () => {
    resolve([]);
    await pending;
  });
  expect(screen.getByText('To Bram')).toBeVisible();
});
it('marks prior results after a transient failure and clears them on a damaged list', async () => {
  const data = props();
  const view = render(<HandoffPanel {...data} />);
  expect(await screen.findByText('To Bram')).toBeVisible();
  data.listHandoffs
    .mockRejectedValueOnce(new Error('Busy'))
    .mockRejectedValueOnce(new DamagedHandoffs('damage'));
  view.rerender(<HandoffPanel {...data} refreshKey={2} />);
  expect(await screen.findByText(/Showing the last available list/)).toBeVisible();
  expect(screen.getByText('To Bram')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/Reset handoff list/)).toBeInTheDocument();
  expect(screen.queryByText('To Bram')).toBeNull();
});
it('does not say to open the chat of a familiar that is gone', async () => {
  const data = props();
  data.listHandoffs.mockResolvedValue([
    { ...row, tooLarge: true },
    { ...row, runId: 'other', unreadable: true },
  ]);
  const view = render(<HandoffPanel {...data} />);
  expect(await screen.findAllByText(/Open Bram’s chat to read it/)).toHaveLength(2);
  view.rerender(<HandoffPanel {...data} familiars={data.familiars.slice(0, 1)} />);
  expect(screen.queryByText(/chat to read it/)).toBeNull();
  expect(screen.getByText(/This turn is too long to show here/)).toBeVisible();
});
