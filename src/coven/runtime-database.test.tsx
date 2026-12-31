import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { RuntimeDetails } from './runtime-details';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('../lib/desktop-host', () => ({ canUseTauriCommands: () => true }));

function report(wardAudit: string) {
  return {
    path: '/fixture/coven',
    support: {
      state: 'qualified',
      source: 'managed',
      cli: 'coven v0.5.5',
      wardAudit,
      daemonCheck: 'blocked',
      matchesLaunchPath: false,
    },
  };
}

test.each([
  ['unknown', 'WARD_SCHEMA_UNKNOWN', 'updates'],
  ['damaged', 'WARD_DAMAGED', 'repair'],
  ['inconsistent', 'WARD_REFERENCES', 'missing audit history'],
  ['busy', 'WARD_BUSY', 'few seconds'],
  ['journal_present', 'WARD_JOURNAL', 'journal'],
  ['snapshot_limit', 'WARD_SNAPSHOT_LIMIT', 'other Coven apps'],
  ['unverified', 'WARD_UNVERIFIED', 'free space'],
])('explains %s independently of version and daemon checks', async (state, code, action) => {
  invoke.mockResolvedValueOnce(report(state));
  render(<RuntimeDetails label="Version" />);
  fireEvent.click(screen.getByRole('button', { name: 'Check Coven version' }));
  const warning = await screen.findByText(new RegExp(code));
  expect(warning).toHaveTextContent(action);
  expect(screen.getByText(/Chat selected coven v0.5.5/)).toBeInTheDocument();
  expect(screen.getByText(/running Coven daemon/)).toBeInTheDocument();
  expect(screen.getByText(/different copy/)).toBeInTheDocument();
});

test.each(['current', 'not_initialized', 'migration_required', 'absent', 'not_checked'])(
  'does not flag %s as a database failure in setup',
  async (state) => {
    invoke.mockResolvedValueOnce(report(state));
    render(<RuntimeDetails />);
    fireEvent.click(screen.getByRole('button', { name: 'Check Coven version' }));
    expect(await screen.findByText(/Chat selected coven/)).toBeInTheDocument();
    expect(screen.queryByText(/WARD_/)).toBeNull();
  },
);
