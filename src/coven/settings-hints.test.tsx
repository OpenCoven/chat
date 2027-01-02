import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { DEFAULT_PREFERENCES } from './preferences';
import { SettingsDialog, type SettingsDialogProps } from './settings-dialog';

function settings(
  section: SettingsDialogProps['section'],
  props: Partial<SettingsDialogProps> = {},
) {
  return (
    <SettingsDialog
      section={section}
      onSection={vi.fn()}
      onClose={vi.fn()}
      preferences={DEFAULT_PREFERENCES}
      onPreferences={vi.fn()}
      status="Coven is available"
      connected
      onRefresh={vi.fn()}
      refreshDisabled={false}
      {...props}
    />
  );
}

test.each([
  ['general', 'Group tool calls', /Fold two or more/],
  ['model', 'Think longer', /deeper reasoning/],
  ['chats', 'Show archived chats', /archived chats/],
] as const)('%s exposes its hint as a description of %s', (section, name, hint) => {
  const changed = vi.fn();
  render(settings(section, { onArchivedFilter: changed, onPreferences: changed }));
  expect(screen.getByRole('checkbox', { name })).toHaveAccessibleDescription(hint);
  fireEvent.click(screen.getByText(name));
  expect(changed).toHaveBeenCalledTimes(1);
});

test('the unavailable archive filter explains the lock and how to return to active chats', () => {
  const onArchivedFilter = vi.fn();
  const { rerender } = render(
    settings('chats', { onArchivedFilter, archivedFilterDisabled: true }),
  );
  const filter = screen.getByRole('checkbox', { name: 'Show archived chats' });
  expect(filter).toBeDisabled();
  expect(filter).toHaveAccessibleDescription(/chat change/);
  rerender(settings('chats', { onArchivedFilter }));
  expect(filter).toBeEnabled();
  expect(filter).toHaveAccessibleDescription(/only archived chats/);
  expect(filter).not.toHaveAccessibleDescription(/chat change/);
  fireEvent.click(filter);
  expect(onArchivedFilter).toHaveBeenCalledWith(true);
  rerender(settings('chats', { onArchivedFilter, archivedFilter: true }));
  expect(filter).toBeChecked();
  expect(filter).toHaveAccessibleDescription(/return to active chats/);
  fireEvent.click(filter);
  expect(onArchivedFilter).toHaveBeenLastCalledWith(false);
});

test('reasoning hints follow the current chat even when new chats use a different engine', () => {
  const onPreferences = vi.fn();
  const { rerender } = render(settings('model', { chatHarness: 'codex', onPreferences }));
  const think = screen.getByRole('checkbox', { name: 'Think longer' });
  expect(think).toHaveAccessibleDescription(/Codex/);
  expect(screen.getByText(/Codex does not use this speed/)).toBeVisible();
  fireEvent.click(think);
  expect(onPreferences).toHaveBeenCalledWith({ think: true });
  fireEvent.click(screen.getByRole('button', { name: 'Fast' }));
  expect(onPreferences).toHaveBeenCalledWith({ speed: 'fast' });
  rerender(
    settings('model', {
      chatHarness: 'claude',
      preferences: { ...DEFAULT_PREFERENCES, harness: 'codex' },
    }),
  );
  expect(think).toHaveAccessibleDescription(/deeper reasoning/);
  expect(think).not.toHaveAccessibleDescription(/Codex/);
  expect(screen.queryByText(/Codex does not use this speed/)).toBeNull();
});

test('refresh keeps the connection status and retires the wait message after a busy period', () => {
  const onRefresh = vi.fn();
  const { rerender } = render(settings('about', { onRefresh, refreshDisabled: true }));
  const refresh = screen.getByRole('button', { name: 'Refresh local data' });
  expect(refresh).toBeDisabled();
  expect(refresh).toHaveAccessibleDescription(/replies.*loading.*chat changes/);
  expect(screen.getByText('Coven is available')).toBeInTheDocument();
  rerender(settings('about', { onRefresh }));
  expect(refresh).toBeEnabled();
  expect(screen.queryByText(/replies.*loading.*chat changes/)).toBeNull();
  expect(refresh).not.toHaveAccessibleDescription(/chat changes/);
  fireEvent.click(refresh);
  expect(onRefresh).toHaveBeenCalledOnce();
});
