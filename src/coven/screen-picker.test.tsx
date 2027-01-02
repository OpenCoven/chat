import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createScreenDirectory, type ScreenDirectory } from '../lib/screen-directory';
import { ScreenPicker, useScreenPicker } from './screen-picker';

afterEach(cleanup);

const studio = { id: 'studio', name: 'Studio Mac', os: 'macOS', compatible: true, online: true };

function directory() {
  return {
    available: true,
    devices: vi.fn<ScreenDirectory['devices']>().mockResolvedValue([studio]),
    savedDevices: vi.fn<ScreenDirectory['savedDevices']>().mockResolvedValue([]),
    account: vi.fn<ScreenDirectory['account']>().mockResolvedValue(null),
    credentials: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    cancelSignIn: vi.fn(),
    manageSubscription: vi.fn(),
  } satisfies ScreenDirectory;
}

async function show(source: ScreenDirectory) {
  function Picker() {
    const picker = useScreenPicker(source, true);
    return <ScreenPicker {...picker} />;
  }
  await act(async () => {
    render(<Picker />);
  });
}

const button = (name: string) => screen.getByRole('button', { name });

it('distinguishes identical service failures and describes only the affected refresh controls', async () => {
  let recovered = false;
  const source = createScreenDirectory(async (command) => {
    if (command === 'coven_screen_saved_devices') return [];
    if (!recovered) throw Error('');
    return command === 'coven_screen_devices' ? [studio] : null;
  }, true);
  await show(source);
  const devices = button('Refresh devices');
  const cloud = button('Refresh cloud machines');
  const message = 'Chat could not reach the screen service. Try again.';
  expect(devices).toHaveAccessibleDescription(message);
  expect(cloud).toHaveAccessibleDescription(message);
  expect(screen.getAllByRole('alert').map((node) => node.textContent)).toEqual([
    `My devices. ${message}`,
    `Cloud machines. ${message}`,
  ]);
  recovered = true;
  await act(async () => {
    fireEvent.click(devices);
  });
  expect(devices).not.toHaveAttribute('aria-describedby');
  expect(cloud).toHaveAccessibleDescription(message);
});

it('leaves the loading state on blank failures and recovers each directory separately', async () => {
  const source = directory();
  source.devices.mockRejectedValueOnce(new Error(''));
  source.account.mockRejectedValueOnce('   ');
  await show(source);
  const devices = within(screen.getByRole('region', { name: 'My devices' }));
  const cloud = within(screen.getByRole('region', { name: 'Cloud machines' }));
  expect(screen.queryByText('Looking for devices on Tailscale…')).toBeNull();
  expect(screen.queryByText('Checking your account…')).toBeNull();
  expect(devices.getByRole('alert')).toHaveTextContent('Refresh devices');
  expect(cloud.getByRole('alert')).toHaveTextContent('Refresh cloud machines');
  await act(async () => {
    fireEvent.click(button('Refresh devices'));
  });
  expect(devices.queryByRole('alert')).toBeNull();
  expect(devices.getByText('Studio Mac')).toBeVisible();
  expect(cloud.getByRole('alert')).toBeVisible();
  expect(source.account).toHaveBeenCalledOnce();
  await act(async () => {
    fireEvent.click(button('Refresh cloud machines'));
  });
  expect(cloud.queryByRole('alert')).toBeNull();
  expect(source.devices).toHaveBeenCalledTimes(2);
});

it('keeps each refresh focused and ignores repeated activation while its lookup is pending', async () => {
  const source = directory();
  await show(source);
  for (const [name, read] of [
    ['Refresh devices', source.devices],
    ['Refresh cloud machines', source.account],
  ] as const) {
    let refuse!: (error: Error) => void;
    const pending = new Promise<never>((_, reject) => {
      refuse = reject;
    });
    read.mockReturnValueOnce(pending);
    const refresh = button(name);
    refresh.focus();
    fireEvent.click(refresh);
    expect(refresh).toHaveFocus();
    expect(refresh).toBeEnabled();
    expect(refresh).toHaveAttribute('aria-disabled', 'true');
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(refresh);
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => refuse(Error('Temporarily unavailable')));
    expect(refresh).toHaveFocus();
    expect(refresh).not.toHaveAttribute('aria-disabled', 'true');
    expect(refresh).not.toHaveAttribute('aria-busy', 'true');
  }
  expect(source.savedDevices).toHaveBeenCalledTimes(2);
  expect(screen.getAllByText('Temporarily unavailable')).toHaveLength(2);
});

it('announces filtered devices and returns focus to search after clearing', async () => {
  const source = directory();
  source.devices.mockResolvedValue([
    studio,
    { ...studio, id: 'builder', name: 'Build machine', os: 'linux', compatible: false },
  ]);
  await show(source);
  const search = screen.getByRole('searchbox', { name: 'Search my devices' });
  const status = screen.getByRole('status', { name: 'Device search results' });
  fireEvent.change(search, { target: { value: 'linux' } });
  expect(status).toHaveTextContent('1 matching device');
  expect(screen.queryByText('Studio Mac')).toBeNull();
  fireEvent.change(search, { target: { value: 'unknown' } });
  expect(status).toHaveTextContent('0 matching devices');
  const clear = button('Clear device search');
  clear.focus();
  fireEvent.click(clear);
  expect(search).toHaveFocus();
  expect(search).toHaveValue('');
  expect(status).toHaveTextContent('2 devices');
  expect(screen.getByText('Studio Mac')).toBeVisible();
  expect(clear).not.toBeInTheDocument();
  expect(source.devices).toHaveBeenCalledOnce();
});
