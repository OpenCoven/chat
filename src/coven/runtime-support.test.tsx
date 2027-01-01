import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { RuntimeDetails } from './runtime-details';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('../lib/desktop-host', () => ({ canUseTauriCommands: () => true }));

const support = {
  chat: '0.1.13',
  os: 'macos',
  arch: 'aarch64',
  wardAudit: 'current',
  daemonCheck: 'clear',
  state: 'qualified',
  cli: 'coven v0.5.5',
  source: 'external',
  recommended: '0.5.5',
  matchesLaunchPath: false,
};
const path = '/fixture/bin/coven';

test('a blocked daemon check explains when to retry and clears after recovery', async () => {
  invoke
    .mockResolvedValueOnce({ path, support: { ...support, daemonCheck: 'blocked' } })
    .mockResolvedValueOnce({ path, support });
  render(<RuntimeDetails label="Version" />);
  const check = screen.getByRole('button', { name: 'Check Coven version' });
  fireEvent.click(check);
  const warning = await screen.findByText(/running Coven daemon/);
  expect(warning).toHaveTextContent(/active sessions/);
  expect(warning).toHaveTextContent(/try again/);
  expect(screen.getByText(/Chat selected coven v0.5.5/)).toBeInTheDocument();
  fireEvent.click(check);
  expect(await screen.findByText(/Chat selected coven v0.5.5/)).toBeInTheDocument();
  expect(screen.queryByText(/running Coven daemon/)).toBeNull();
});
