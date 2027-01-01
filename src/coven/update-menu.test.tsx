import { emit } from '@tauri-apps/api/event';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultUpdateStore } from '../lib/updater';
import { ChatLayout, type ChatLayoutProps } from './chat-layout';

afterEach(() => {
  clearMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('handles the macOS install command only for an offered update and an idle chat', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', {});
  const install = vi.fn().mockRejectedValue(new Error('Download interrupted.'));
  mockIPC(
    (command) => {
      if (command === 'updater_check')
        return { available: true, version: '0.1.2', currentVersion: '0.1.1' };
      if (command === 'updater_install') return install();
    },
    { shouldMockEvents: true },
  );
  const props: ChatLayoutProps = {
    familiars: [],
    sessions: [],
    messages: [],
    familiarId: '',
    sessionId: '',
    draft: '',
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
  const { rerender, unmount } = render(<ChatLayout {...props} />);
  const chooseInstall = () => act(async () => emit('install-chat-update'));
  await chooseInstall();
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();

  await act(async () => defaultUpdateStore.check());
  rerender(<ChatLayout {...props} busy />);
  await chooseInstall();
  expect(screen.getByRole('button', { name: 'Restart to update' })).toBeDisabled();
  expect(install).not.toHaveBeenCalled();

  rerender(<ChatLayout {...props} />);
  expect(install).not.toHaveBeenCalled();
  await chooseInstall();
  expect(screen.getByText('Download interrupted.')).toBeInTheDocument();
  await chooseInstall();
  expect(install).toHaveBeenCalledOnce();

  unmount();
  await defaultUpdateStore.check();
  await chooseInstall();
  expect(install).toHaveBeenCalledOnce();
});
