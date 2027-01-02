import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { DEFAULT_PREFERENCES } from './preferences';
import { SettingsDialog } from './settings-dialog';

function access(refresh: () => Promise<void>, unavailable = false) {
  return (
    <SettingsDialog
      section="access"
      onSection={vi.fn()}
      onClose={vi.fn()}
      preferences={DEFAULT_PREFERENCES}
      onPreferences={vi.fn()}
      familiar={{ name: 'Astra', projectAccess: [], projectAccessUnavailable: unavailable }}
      onRefreshProjectAccess={refresh}
      status="Connected"
      connected
      onRefresh={vi.fn()}
      refreshDisabled={false}
    />
  );
}

test('a pending project refresh keeps a retry target and ignores repeated activation', async () => {
  let reject!: () => void;
  const first = new Promise<void>((_, fail) => {
    reject = () => fail(new Error('Temporary read failure'));
  });
  const refresh = vi.fn().mockReturnValueOnce(first).mockResolvedValue(undefined);
  render(access(refresh));
  const button = screen.getByRole('button', { name: 'Refresh project access' });
  button.focus();
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toHaveAttribute('aria-busy', 'true');
  fireEvent.click(button);
  expect(refresh).toHaveBeenCalledOnce();
  await act(async () => reject());
  expect(screen.getByRole('alert')).toHaveTextContent(/Try again/);
  expect(button).toHaveFocus();
  expect(button).not.toHaveAttribute('aria-disabled', 'true');
  const close = screen.getByRole('button', { name: 'Close settings' });
  await act(async () => {
    fireEvent.click(button);
    close.focus();
  });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(close).toHaveFocus();
});

test('the result distinguishes unreadable grants from a successful empty refresh', async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const { rerender } = render(access(refresh, true));
  const button = screen.getByRole('button', { name: 'Refresh project access' });
  await act(async () => {
    fireEvent.click(button);
  });
  expect(screen.getByText(/Project access is still unknown/)).toHaveAttribute(
    'aria-live',
    'polite',
  );
  expect(screen.queryByText(/Project access refreshed/)).toBeNull();
  await act(async () => {
    fireEvent.click(button);
    rerender(access(refresh));
  });
  expect(screen.getByText(/Project access refreshed/)).toHaveAttribute('aria-live', 'polite');
  expect(screen.getByText(/No project access is declared/)).toBeVisible();
});
