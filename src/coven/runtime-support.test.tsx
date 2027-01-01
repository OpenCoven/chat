import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { RuntimeDetails } from './runtime-details';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('../lib/desktop-host', () => ({ canUseTauriCommands: () => true }));

beforeEach(() => {
  invoke.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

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

test.each([
  ['unknown state', { path, support: { ...support, state: 'unrecognized' } }],
  ['missing selected version', { path, support: { ...support, cli: null } }],
  [
    'absent recommendation',
    { path, support: { ...support, state: 'unverified', recommended: null } },
  ],
  ['invalid PATH comparison', { path, support: { ...support, matchesLaunchPath: 'false' } }],
  ['path in a version', { path, support: { ...support, chat: '/fixture/version' } }],
  ['structured metadata', { path, support: { ...support, wardAudit: { path } } }],
  ['object in place of a path', { path: { location: path }, support }],
] as const)('a report with %s can be retried without exposing paths', async (_, reply) => {
  invoke.mockResolvedValueOnce(reply).mockResolvedValueOnce({ path, support });
  render(<RuntimeDetails />);
  const check = screen.getByRole('button', { name: 'Check Coven version' });
  fireEvent.click(check);
  expect(await screen.findByText(/could not check Coven/)).toBeInTheDocument();
  expect(screen.queryByText(path)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Copy Coven version details' })).toBeNull();
  fireEvent.click(check);
  expect(await screen.findByText(path)).toBeInTheDocument();
  expect(screen.queryByText(/could not check Coven/)).toBeNull();
});

test.each([
  ['missing', 'none', /No Coven installation found/],
  ['unverified', 'npm', /could not verify this installation. Recommended version: 0.5.5/],
])('shows the %s result even without a CLI label', async (state, source, message) => {
  invoke.mockResolvedValueOnce({
    path: state === 'missing' ? null : path,
    support: {
      ...support,
      state,
      source,
      cli: null,
      matchesLaunchPath: null,
      wardAudit: 'not_checked',
    },
  });
  render(<RuntimeDetails />);
  fireEvent.click(screen.getByRole('button', { name: 'Check Coven version' }));
  expect(await screen.findByText(message)).toBeInTheDocument();
});

test.each([false, null])(
  'copies only support fields when PATH match is %s',
  async (matchesLaunchPath) => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const expected = { ...support, matchesLaunchPath };
    invoke.mockResolvedValueOnce({
      path,
      support: { ...expected, debug: { path }, message: 'details' },
    });
    render(<RuntimeDetails label="Version" />);
    fireEvent.click(screen.getByRole('button', { name: 'Check Coven version' }));
    expect(await screen.findByText(path)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy Coven version details' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(JSON.parse(writeText.mock.calls[0]?.[0] ?? 'null')).toEqual(expected);
  },
);
