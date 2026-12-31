import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { RuntimeDetails } from './runtime-details';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('../lib/desktop-host', () => ({ canUseTauriCommands: () => true }));
afterEach(() => {
  vi.unstubAllGlobals();
});

test('checks on demand and copies only version information', async () => {
  const support = {
    state: 'qualified',
    cli: 'coven v0.5.3',
    source: 'managed',
    wardAudit: 'unknown',
    matchesLaunchPath: false,
  };
  invoke.mockResolvedValueOnce({ path: '/private/profile/coven', support });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  render(<RuntimeDetails />);
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Check Coven version' }));
  expect(await screen.findByText('/private/profile/coven')).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith('setup_check', { diagnosticsOnly: true });
  expect(screen.getByText(/different copy/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Copy Coven version details' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(JSON.stringify(support)));
  invoke.mockRejectedValueOnce(new Error('/private/path'));
  fireEvent.click(screen.getByRole('button', { name: 'Check Coven version' }));
  expect(await screen.findByText(/could not check/)).toBeInTheDocument();
  expect(screen.queryByText(/private/)).toBeNull();
});

test('says when Coven was too slow to answer, not that it is the wrong version (#1141)', async () => {
  invoke.mockResolvedValueOnce({
    path: '/bin/coven',
    support: { state: 'slow', cli: null, source: 'managed', recommended: '0.5.3' },
  });
  render(<RuntimeDetails />);
  fireEvent.click(screen.getByRole('button', { name: 'Check Coven version' }));
  expect(await screen.findByText(/didn't answer in time/)).toBeInTheDocument();
  expect(screen.queryByText(/could not verify/)).toBeNull();
});
