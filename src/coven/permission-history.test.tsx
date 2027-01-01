import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { PermissionLogEntry } from '../lib/coven-runtime';
import { DEFAULT_PREFERENCES } from './preferences';
import { SettingsDialog } from './settings-dialog';

function access(read: () => Promise<PermissionLogEntry[]>) {
  return (
    <SettingsDialog
      section="access"
      onPermissionLog={read}
      familiar={{ name: 'Astra', projectAccess: [] }}
      onSection={vi.fn()}
      onClose={vi.fn()}
      preferences={DEFAULT_PREFERENCES}
      onPreferences={vi.fn()}
      status="Connected"
      connected
      onRefresh={vi.fn()}
      refreshDisabled={false}
    />
  );
}

it('never describes a failed permission log as empty', async () => {
  render(access(vi.fn().mockRejectedValue(new Error('  '))));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not read the permission log.');
  expect(screen.queryByText(/Nothing yet. When a familiar/)).toBeNull();
});
it('retries a failed history read without leaving Access', async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error('Busy')).mockResolvedValueOnce([]);
  render(access(read));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry permission log' }));
  expect(await screen.findByText(/Nothing yet. When a familiar/)).toBeVisible();
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
});
it('removes earlier history while a replacement reader is pending', async () => {
  const view = render(access(vi.fn().mockResolvedValue([entry])));
  expect(await screen.findByRole('list', { name: /Permission log/ })).toBeVisible();
  view.rerender(access(() => new Promise(() => {})));
  expect(screen.queryByRole('list', { name: /Permission log/ })).toBeNull();
  expect(screen.getByText('Reading the log…')).toBeVisible();
});

const entry: PermissionLogEntry = {
  at: 1000,
  event: 'declined',
  approvalId: 'a',
  familiarId: 'astra',
};
it('puts the scrollable permission history in keyboard order', async () => {
  render(access(vi.fn().mockResolvedValue([entry])));
  const list = await screen.findByRole('list', { name: 'Permission log, newest first' });
  list.focus();
  expect(list).toHaveFocus();
});
it.each([
  ['works', vi.fn().mockRejectedValueOnce(new Error('Busy')).mockResolvedValue([])],
  ['fails again', vi.fn().mockRejectedValue(new Error('Busy'))],
])('keeps the keyboard in Settings when a retry %s', async (_, read) => {
  render(access(read));
  const retry = await screen.findByRole('button', { name: 'Retry permission log' });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByText('Reading the log…')).toBeNull());
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
});
