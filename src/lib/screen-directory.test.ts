import { expect, it, vi } from 'vitest';
import { createScreenDirectory } from './screen-directory';

it('rejects invalid inventory, deceptive names and unsubscribed machines', async () => {
  const peer = { id: 'mac', name: 'Studio', os: 'macOS', online: true, compatible: true };
  const request = vi
    .fn()
    .mockResolvedValueOnce([peer])
    .mockResolvedValueOnce([{ ...peer, name: 'M\u202eac' }])
    .mockResolvedValueOnce({
      accountId: 'a',
      email: 'a@example.test',
      subscribed: false,
      machines: [{ id: 'm', name: 'desktop', status: 'ready' }],
    });
  const directory = createScreenDirectory(request, true);
  expect(await directory.devices()).toEqual([peer]);
  await expect(directory.devices()).rejects.toThrow(/directory/);
  await expect(directory.account()).rejects.toThrow(/directory/);
});
it('lists only labels and handles, requires a relay for use, and forgets without one', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce([{ id: 'mac', name: 'Studio', unexpected: 'hidden' }])
    .mockResolvedValue(null);
  const directory = createScreenDirectory(request, true);
  expect(await directory.savedDevices()).toEqual([{ id: 'mac', name: 'Studio' }]);
  await expect(directory.credentials('mac', 'load')).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
  await directory.credentials('mac', 'load', undefined, 'relay');
  expect(request).toHaveBeenLastCalledWith('coven_screen_credentials', {
    id: 'mac',
    action: 'load',
    relayId: 'relay',
  });
  await directory.credentials('mac', 'forget');
  expect(request).toHaveBeenLastCalledWith('coven_screen_credentials', {
    id: 'mac',
    action: 'forget',
  });
});
it('does not surface transport diagnostics and does not attempt sign-in in a browser', async () => {
  const request = vi.fn().mockRejectedValue(new Error('private details'));
  await expect(createScreenDirectory(request, false).signIn()).rejects.toThrow(/desktop/);
  expect(request).not.toHaveBeenCalled();
  await expect(createScreenDirectory(request, true).signIn()).rejects.toThrow(/could not reach/);
});

it('distinguishes a build without cloud access from signed out and validates headless machines', async () => {
  const machine = { id: 'worker', name: 'Worker', status: 'headless' };
  const account = { accountId: 'example', email: 'alex@example.test', subscribed: true };
  const request = vi
    .fn()
    .mockResolvedValueOnce({ configured: false })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...account, machines: [machine] })
    .mockResolvedValueOnce({ ...account, machines: [{ ...machine, status: 'active' }] });
  const directory = createScreenDirectory(request, true);
  expect(await directory.account()).toBe('unconfigured');
  expect(await directory.account()).toBeNull();
  expect(await directory.account()).toEqual({ ...account, machines: [machine] });
  await expect(directory.account()).rejects.toThrow(/directory/);
});
