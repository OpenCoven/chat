import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { CovenRuntime, CovenSession } from '../lib/coven-runtime';
import { ChatApp } from './chat-app';

// Hold the real Recall module at its import boundary. The controller, layout,
// session keys, loader and the panel's own data requests all run normally.
const gate = vi.hoisted(() => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release, requested: vi.fn(), invoke: vi.fn() };
});
vi.mock('./recall', async (original) => {
  gate.requested();
  await gate.pending;
  return original<typeof import('./recall')>();
});
vi.mock('@tauri-apps/api/core', async (original) => ({
  ...(await original<typeof import('@tauri-apps/api/core')>()),
  invoke: gate.invoke,
}));

const first: CovenSession = {
  id: 'one',
  title: 'First head',
  harness: 'coven-code',
  status: 'completed',
  familiarId: 'f',
  updatedAt: '2026-09-14',
  projectRoot: '/work',
};
const second = { ...first, id: 'two', familiarId: 'g', title: 'Other head' };

test('delayed Recall follows the canonical head through archive, restore and replacement', async () => {
  let sessions = [first, second];
  const api: CovenRuntime = {
    status: vi.fn().mockResolvedValue({ available: true, version: 'fixture' }),
    listFamiliars: async () => [
      { id: 'f', name: 'finch', displayName: 'Finch' },
      { id: 'g', name: 'robin', displayName: 'Robin' },
    ],
    listSessions: async () => sessions,
    readSession: vi.fn(async (id: string) => {
      const session = sessions.find((item) => item.id === id);
      if (!session) throw Error('Unexpected session');
      return { session, events: [] };
    }),
    send: vi.fn(),
    cancel: vi.fn(),
    readAttachment: vi.fn(),
    changeChatLifecycle: vi.fn(async (id, next) => {
      sessions = sessions.map((item) =>
        item.id === id ? { ...item, archived: next === 'archived' } : item,
      );
    }),
    pendingApprovals: async () => [],
    allow: vi.fn(),
    decline: vi.fn(),
    permissionLog: async () => [],
    listHandoffs: async () => [],
  };
  gate.invoke.mockImplementation(async (_, { request }) => {
    if (request.action === 'groups') return { topics: [], projects: [] };
    if (request.action === 'search') return { hits: [], more: false };
    return { more: false, partial: false };
  });
  const click = async (name: string) => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name }));
    });
  };
  const composer = (name: string) => screen.getByRole('textbox', { name: `Message ${name}` });
  await act(async () => {
    render(<ChatApp runtime={api} />);
  });
  fireEvent.change(composer('Finch'), { target: { value: 'Original draft' } });
  await click('Recall');
  await waitFor(() => expect(gate.requested).toHaveBeenCalledOnce());
  await click('Overview');
  await click('Archive chat');
  expect(composer('Robin')).toHaveValue('');
  await click('Recall');
  await click('Open settings');
  const settings = within(screen.getByRole('dialog', { name: 'Settings' }));
  fireEvent.click(settings.getByRole('button', { name: 'Chats' }));
  fireEvent.click(settings.getByRole('checkbox', { name: 'Show archived chats' }));
  await click('Close settings');
  await click('Restore chat');
  expect(api.changeChatLifecycle).toHaveBeenCalledTimes(2);
  expect(api.changeChatLifecycle).toHaveBeenNthCalledWith(1, 'one', 'archived');
  expect(api.changeChatLifecycle).toHaveBeenNthCalledWith(2, 'one', 'active');
  expect(composer('Finch')).toHaveValue('Original draft');
  await click('Overview');
  sessions = [{ ...first, id: 'replacement' }, second];
  const inspector = screen.getByRole('complementary', { name: 'Familiar inspector' });
  await act(async () => {
    fireEvent.click(within(inspector).getByRole('button', { name: 'Refresh local data' }));
  });
  expect(api.readSession).toHaveBeenLastCalledWith('replacement');
  // The draft belongs to the familiar, while Recall must use the new head.
  expect(composer('Finch')).toHaveValue('Original draft');
  fireEvent.change(composer('Finch'), { target: { value: 'New draft' } });
  await click('Recall');
  expect(gate.invoke).not.toHaveBeenCalled();
  gate.release();
  await screen.findByText('Search this familiar’s history');
  await waitFor(() =>
    expect(gate.invoke).toHaveBeenCalledWith('coven_runtime_recall', {
      request: expect.objectContaining({ action: 'search' }),
    }),
  );
  for (const [command, { request }] of gate.invoke.mock.calls) {
    expect(command).toBe('coven_runtime_recall');
    expect(request).toMatchObject({ familiar: 'f', head: 'replacement' });
  }
  expect(composer('Finch')).toHaveValue('New draft');
  expect(api.send).not.toHaveBeenCalled();
  expect(api.cancel).not.toHaveBeenCalled();
  expect(JSON.stringify(localStorage)).not.toMatch(/Original draft|New draft/);
});
