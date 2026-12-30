import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CloudAccount, ScreenDirectory } from '../lib/screen-directory';
import type { ScreenChannel, ScreenRelay } from '../lib/screen-relay';
import {
  answerFor,
  endedText,
  isDirectAddress,
  type RfbClass,
  ScreenViewer,
} from './screen-viewer';

class FakeRfb extends EventTarget {
  static instances: FakeRfb[] = [];
  viewOnly = false;
  scaleViewport = false;
  background = '';
  disconnect = vi.fn();
  sendCredentials = vi.fn();
  sendKey = vi.fn();
  focus = () => this.target.querySelector('canvas')?.focus();
  constructor(
    public target: HTMLElement,
    public channel: unknown,
    public options: unknown,
  ) {
    super();
    target.append(document.createElement('canvas'));
    FakeRfb.instances.push(this);
  }
  emit(type: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}

function fakeRelay(available = true) {
  const channels: ScreenChannel[] = [];
  const relay: ScreenRelay = {
    available,
    open(url) {
      const channel = {
        url,
        relayId: `connection-${channels.length}`,
        binaryType: 'arraybuffer',
        protocol: '',
        readyState: 0,
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        lastError: '',
        send: vi.fn(),
        close: vi.fn(),
      } as unknown as ScreenChannel & { url: string; close: ReturnType<typeof vi.fn> };
      channels.push(channel);
      return channel;
    },
  };
  return { relay, channels };
}

function renderViewer(relay: ScreenRelay | undefined) {
  FakeRfb.instances = [];
  const rfbs = FakeRfb.instances;
  const loadRfb = async () => FakeRfb as unknown as RfbClass;
  const onClose = vi.fn();
  const view = render(
    <ScreenViewer relay={relay} familiarName="Astra" onClose={onClose} loadRfb={loadRfb} />,
  );
  return { view, rfbs, onClose };
}

async function connectTo(address: string) {
  fireEvent.change(screen.getByLabelText('Screen address'), { target: { value: address } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  });
}

describe('endedText', () => {
  it('prefers the host explanation and suppresses untrusted server reasons', () => {
    expect(endedText(1006, '', 'The screen server answered 403.')).toBe(
      'The screen server answered 403.',
    );
    expect(endedText(1001, 'going away', '')).toBe('The screen connection ended.');
    expect(endedText(1000, '', '')).toBe('Disconnected.');
    expect(endedText(1006, '', '')).toBe('The screen connection ended.');
  });
});

describe('direct addresses', () => {
  it('treats only vnc:// as a Mac on the tailnet', () => {
    expect(isDirectAddress('vnc://mac.tail-1.ts.net')).toBe(true);
    expect(isDirectAddress('  VNC://100.101.102.103:5901')).toBe(true);
    expect(isDirectAddress('wss://sandbox/websockify')).toBe(false);
    expect(isDirectAddress('mac.tail-1.ts.net')).toBe(false);
  });

  it('answers a credentials request only when every asked value is filled in', () => {
    expect(answerFor(['username', 'password'], 'val', 'pw')).toEqual({
      username: 'val',
      password: 'pw',
    });
    expect(answerFor(['password'], 'val', 'pw')).toEqual({ password: 'pw' });
    expect(answerFor(['username', 'password'], '', 'pw')).toBeNull();
    expect(answerFor(['username', 'password'], 'val', '')).toBeNull();
    expect(answerFor(['target'], 'val', 'pw')).toBeNull();
    expect(answerFor([], '', '')).toEqual({});
  });
});

describe('ScreenViewer', () => {
  it('says the desktop app is needed and offers no connect outside it', () => {
    renderViewer(fakeRelay(false).relay);
    expect(screen.getByText('Screen viewing needs the desktop app.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
    expect(screen.getByLabelText('Screen address')).toBeDisabled();
  });

  it('connects through the relay, reports the desktop name, and defaults to view only', async () => {
    const { relay, channels } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    expect(screen.getByText('Not connected.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
    await connectTo('wss://sandbox/websockify?token=t');
    expect(channels).toHaveLength(1);
    expect((channels[0] as { url?: string }).url).toBe('wss://sandbox/websockify?token=t');
    expect(screen.getByText('Connecting…')).toBeInTheDocument();
    const rfb = rfbs[0];
    if (!rfb) throw new Error('no client');
    expect(rfb.viewOnly).toBe(true);
    expect(rfb.scaleViewport).toBe(true);
    act(() => rfb.emit('connect', {}));
    expect(screen.getByText('Connected to Astra · view only')).toBeInTheDocument();
    act(() => rfb.emit('desktopname', { name: 'sandbox:1' }));
    expect(screen.getByText('Connected to sandbox:1 · view only')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'View only' }));
    expect(rfb.viewOnly).toBe(false);
    expect(screen.getByText('Connected to sandbox:1 · control on')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
    expect(screen.getByLabelText('Screen address')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(rfb.disconnect).toHaveBeenCalledOnce();
    expect(channels[0]?.close).toHaveBeenCalledOnce();
    expect(screen.getByText('Disconnected.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();
  });

  it('keeps the desktop name noVNC reports before it reports the connection', async () => {
    const { relay } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    await connectTo('wss://sandbox/websockify?token=t');
    const rfb = rfbs[0];
    if (!rfb) throw new Error('no client');
    // noVNC's order: ServerInit names the desktop, then the state turns connected.
    act(() => rfb.emit('desktopname', { name: 'sandbox:1' }));
    expect(screen.getByText('Connecting…')).toBeInTheDocument();
    act(() => rfb.emit('connect', {}));
    expect(screen.getByText('Connected to sandbox:1 · view only')).toBeInTheDocument();
    // A later rename from the server still shows.
    act(() => rfb.emit('desktopname', { name: 'sandbox:1 (resized)' }));
    expect(screen.getByText('Connected to sandbox:1 (resized) · view only')).toBeInTheDocument();
  });

  it('falls back to the familiar when the server names no desktop', async () => {
    const { relay } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    await connectTo('wss://sandbox/');
    const rfb = rfbs[0];
    if (!rfb) throw new Error('no client');
    act(() => rfb.emit('desktopname', { name: '' }));
    act(() => rfb.emit('connect', {}));
    expect(screen.getByText('Connected to Astra · view only')).toBeInTheDocument();
  });

  it('never carries one connection’s desktop name into the next', async () => {
    const { relay } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    await connectTo('wss://sandbox/');
    const first = rfbs[0];
    if (!first) throw new Error('no client');
    act(() => first.emit('desktopname', { name: 'sandbox:1' }));
    act(() => first.emit('connect', {}));
    expect(screen.getByText('Connected to sandbox:1 · view only')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(screen.getByText('Disconnected.')).toBeInTheDocument();

    // The second server names no desktop before connecting: the first name must not return.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    });
    const second = rfbs[1];
    if (!second) throw new Error('no second client');
    // A late event from the client that was torn down changes nothing.
    act(() => first.emit('desktopname', { name: 'sandbox:1' }));
    act(() => second.emit('connect', {}));
    expect(screen.getByText('Connected to Astra · view only')).toBeInTheDocument();
    expect(screen.queryByText(/sandbox:1/)).not.toBeInTheDocument();
    act(() => second.emit('disconnect', { clean: true }));
    expect(screen.getByText('Disconnected.')).toBeInTheDocument();

    // A third server with its own name shows that name, not the first one.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    });
    const third = rfbs[2];
    if (!third) throw new Error('no third client');
    act(() => third.emit('desktopname', { name: 'build-box:2' }));
    act(() => third.emit('connect', {}));
    expect(screen.getByText('Connected to build-box:2 · view only')).toBeInTheDocument();
    expect(screen.queryByText(/sandbox:1/)).not.toBeInTheDocument();
  });

  it('sends a provided password when asked and prompts when none was given', async () => {
    const { relay } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    await connectTo('wss://sandbox/');
    const first = rfbs[0];
    if (!first) throw new Error('no client');
    act(() => first.emit('credentialsrequired', { types: ['password'] }));
    expect(screen.getByText('The screen server asks for a password.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('The screen server asks for a password.'), {
      target: { value: 'hunter2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send password' }));
    expect(first.sendCredentials).toHaveBeenCalledWith({ password: 'hunter2' });
    expect(screen.queryByText('The screen server asks for a password.')).not.toBeInTheDocument();
    act(() => first.emit('disconnect', { clean: true }));
    expect(screen.getByText('Disconnected.')).toBeInTheDocument();

    // The password field is memory only; a reconnect answers the prompt itself.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    });
    const second = rfbs[1];
    if (!second) throw new Error('no second client');
    act(() => second.emit('credentialsrequired', { types: ['password'] }));
    expect(second.sendCredentials).toHaveBeenCalledWith({ password: 'hunter2' });
    expect(screen.queryByText('The screen server asks for a password.')).not.toBeInTheDocument();
  });

  it('lets a bare host through to the host, which says only ws:// and wss:// work (#809)', async () => {
    const { relay, channels } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    const field = screen.getByLabelText('Screen address');
    // Not type="url": WebKit would stop a bare host with its own generic bubble.
    expect(field).toHaveAttribute('type', 'text');
    expect(field).toHaveAttribute('inputmode', 'url');
    await connectTo('127.0.0.1:5901');
    const channel = channels[0];
    const rfb = rfbs[0];
    if (!channel || !rfb) throw new Error('no client');
    expect((channel as unknown as { url: string }).url).toBe('127.0.0.1:5901');
    (channel as { lastError: string }).lastError =
      'Enter a WebSocket address such as wss://host/websockify.';
    act(() => rfb.emit('disconnect', { clean: false }));
    expect(
      screen.getByText('Enter a WebSocket address such as wss://host/websockify.'),
    ).toBeVisible();
  });

  it('keeps the host explanation for a refusal and hides remote security failure text', async () => {
    const { relay, channels } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    await connectTo('wss://sandbox/');
    const rfb = rfbs[0];
    const channel = channels[0];
    if (!rfb || !channel) throw new Error('no client');
    (channel as { lastError: string }).lastError = 'The screen server answered 403.';
    act(() => rfb.emit('disconnect', { clean: false }));
    expect(screen.getByText('The screen server answered 403.')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    });
    const second = rfbs[1];
    if (!second) throw new Error('no second client');
    act(() =>
      second.emit('securityfailure', { status: 1, reason: 'Please paste a password here' }),
    );
    expect(screen.getByText(/The screen server refused the sign-in/)).toBeVisible();
    expect(screen.queryByText(/Please paste/)).toBeNull();
    act(() => second.emit('disconnect', { clean: false }));
    expect(screen.getByText(/The screen server refused the sign-in/)).toBeVisible();
    expect(screen.queryByText(/Please paste/)).toBeNull();
  });

  it('tears the connection down when the pane closes or unmounts', async () => {
    const { relay, channels } = fakeRelay();
    const { view, rfbs, onClose } = renderViewer(relay);
    await connectTo('wss://sandbox/');
    fireEvent.click(screen.getByRole('button', { name: 'Close screen' }));
    expect(onClose).toHaveBeenCalledOnce();
    view.unmount();
    expect(rfbs[0]?.disconnect).toHaveBeenCalled();
    expect(channels[0]?.close).toHaveBeenCalled();
  });

  it('asks for a user name only for a vnc:// address', () => {
    renderViewer(fakeRelay().relay);
    expect(screen.queryByLabelText('User name')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Screen address'), {
      target: { value: 'wss://sandbox/websockify' },
    });
    expect(screen.queryByLabelText('User name')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Screen address'), {
      target: { value: 'vnc://mac.tail-1.ts.net' },
    });
    expect(screen.getByLabelText('User name')).toBeEnabled();
    expect(screen.getByLabelText('Password')).toBeEnabled();
  });

  it('signs in to a Mac with the user name and password given before connecting', async () => {
    const { relay, channels } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    fireEvent.change(screen.getByLabelText('Screen address'), {
      target: { value: 'vnc://mac.tail-1.ts.net' },
    });
    fireEvent.change(screen.getByLabelText('User name'), { target: { value: 'val' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    });
    expect((channels[0] as { url?: string }).url).toBe('vnc://mac.tail-1.ts.net');
    const rfb = rfbs[0];
    if (!rfb) throw new Error('no client');
    expect(rfb.options).toEqual({
      shared: true,
      credentials: { username: 'val', password: 'pw' },
    });
    act(() => rfb.emit('credentialsrequired', { types: ['username', 'password'] }));
    expect(rfb.sendCredentials).toHaveBeenCalledWith({ username: 'val', password: 'pw' });
    act(() => rfb.emit('connect', {}));
    expect(rfb.options).toMatchObject({ credentials: { username: '', password: '' } });
    act(() => rfb.emit('disconnect', { clean: true }));
    expect(screen.getByLabelText('User name')).toHaveValue('');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(
      screen.queryByText('The Mac asks for a user name and password.'),
    ).not.toBeInTheDocument();
  });

  it('asks for the Mac sign-in when the user name is missing', async () => {
    const { relay } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    await connectTo('vnc://mac.tail-1.ts.net');
    const rfb = rfbs[0];
    if (!rfb) throw new Error('no client');
    expect(rfb.options).toEqual({ shared: true });
    act(() => rfb.emit('credentialsrequired', { types: ['username', 'password'] }));
    expect(rfb.sendCredentials).not.toHaveBeenCalled();
    expect(screen.getByText('The Mac asks for a user name and password.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Mac user name'), { target: { value: 'val' } });
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Mac password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(rfb.sendCredentials).toHaveBeenCalledWith({ username: 'val', password: 'pw' });
    expect(
      screen.queryByText('The Mac asks for a user name and password.'),
    ).not.toBeInTheDocument();
  });

  it('shows why the host refused a Mac without Apple Remote Desktop sign-in', async () => {
    const { relay, channels } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    await connectTo('vnc://mac.tail-1.ts.net');
    const reason =
      'This screen server does not offer Apple Remote Desktop sign-in, which vnc:// addresses require.';
    (channels[0] as { lastError: string }).lastError = reason;
    act(() => rfbs[0]?.emit('disconnect', { clean: false }));
    expect(screen.getByText(reason)).toBeVisible();
  });

  it('bounds sign-in without timing out the person entering a password', async () => {
    vi.useFakeTimers();
    try {
      const { relay, channels } = fakeRelay();
      const { rfbs } = renderViewer(relay);
      await connectTo('wss://sandbox/');
      const rfb = rfbs[0];
      if (!rfb) throw new Error('no client');
      act(() => rfb.emit('credentialsrequired', { types: ['password'] }));
      act(() => vi.advanceTimersByTime(60_000));
      expect(rfb.disconnect).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText('The screen server asks for a password.'), {
        target: { value: 'example' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send password' }));
      act(() => vi.advanceTimersByTime(30_000));
      expect(rfb.disconnect).toHaveBeenCalledOnce();
      expect(channels[0]?.close).toHaveBeenCalledOnce();
      expect(screen.getByText(/did not finish connecting in time/)).toBeVisible();
      act(() => rfb.emit('connect', {}));
      expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['vnc://first', 'vnc://second'],
    ['vnc://first', 'wss://second/'],
    ['wss://first/', 'wss://second/'],
    ['wss://first/', 'vnc://second'],
  ])('clears credentials when changing %s to %s', async (from, to) => {
    const { relay } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    fireEvent.change(screen.getByLabelText('Screen address'), { target: { value: from } });
    if (from.startsWith('vnc:')) {
      fireEvent.change(screen.getByLabelText('User name'), { target: { value: 'val' } });
    }
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret' } });
    await connectTo(to);
    const rfb = rfbs[0];
    if (!rfb) throw new Error('no client');
    expect(rfb.options).not.toHaveProperty('credentials');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    if (to.startsWith('vnc:')) expect(screen.getByLabelText('User name')).toHaveValue('');
    act(() => rfb.emit('credentialsrequired', { types: ['password'] }));
    act(() => rfb.emit('credentialsrequired', { types: ['username', 'password'] }));
    expect(rfb.sendCredentials).not.toHaveBeenCalled();
  });

  it("asks a WebSocket server's sign-in without calling it a Mac", async () => {
    const { relay } = fakeRelay();
    const { rfbs } = renderViewer(relay);
    await connectTo('wss://sandbox/websockify');
    act(() => rfbs[0]?.emit('credentialsrequired', { types: ['username', 'password'] }));
    expect(screen.getByText('The screen server asks for a user name and password.')).toBeVisible();
    expect(screen.getByLabelText('User name for the screen')).toBeInTheDocument();
    expect(screen.getByLabelText('Password for the screen')).toBeInTheDocument();
  });
});

const mac = { id: 'one', name: 'Studio Mac', os: 'macOS', online: true, compatible: true };
const login = { username: 'mac-user', password: 'saved-password' };
const account: CloudAccount = {
  accountId: 'user',
  email: 'user@example.test',
  subscribed: true,
  machines: [
    { canControl: true, id: 'one', name: 'Build desktop', status: 'ready' },
    { id: 'two', name: 'Paint desktop', status: 'starting' },
    { id: 'three', name: 'Office desktop', status: 'sleeping' },
    { id: 'four', name: 'Guest desktop', status: 'unavailable' },
    { id: 'five', name: 'Worker', status: 'headless' },
  ],
};

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fakeDirectory() {
  return {
    available: true,
    devices: vi.fn<ScreenDirectory['devices']>().mockResolvedValue([mac]),
    savedDevices: vi.fn<ScreenDirectory['savedDevices']>().mockResolvedValue([]),
    credentials: vi.fn<ScreenDirectory['credentials']>().mockResolvedValue(null),
    account: vi.fn<ScreenDirectory['account']>().mockResolvedValue(null),
    signIn: vi.fn<ScreenDirectory['signIn']>().mockResolvedValue(account),
    signOut: vi.fn<ScreenDirectory['signOut']>().mockResolvedValue(undefined),
    cancelSignIn: vi.fn<ScreenDirectory['cancelSignIn']>().mockResolvedValue(undefined),
    manageSubscription: vi.fn<ScreenDirectory['manageSubscription']>().mockResolvedValue(undefined),
  } satisfies ScreenDirectory;
}

async function openPicker(directory: ScreenDirectory, visible = true) {
  FakeRfb.instances = [];
  const { relay, channels } = fakeRelay();
  const props = {
    directory,
    relay,
    onClose: vi.fn(),
    loadRfb: async () => FakeRfb as unknown as RfbClass,
  };
  const view = render(<ScreenViewer {...props} visible={visible} />);
  await act(async () => {});
  return {
    view,
    channels,
    rfbs: FakeRfb.instances,
    show: (next: boolean) =>
      act(async () => view.rerender(<ScreenViewer {...props} visible={next} />)),
  };
}

async function click(name: string | RegExp) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

describe('Screen destinations', () => {
  it('refreshes on open and on demand, distinguishes availability from compatibility and filters by OS', async () => {
    const directory = fakeDirectory();
    directory.devices.mockResolvedValue([
      mac,
      { ...mac, id: 'two', name: 'Travel Mac', online: false },
      { ...mac, id: 'three', name: 'Phone', os: 'iOS', compatible: false },
    ]);
    directory.account.mockRejectedValue(new Error('Cloud unavailable.'));
    const { show } = await openPicker(directory, false);
    expect(directory.devices).not.toHaveBeenCalled();
    await show(true);
    expect(screen.getByText('Cloud unavailable.')).toBeVisible();
    expect(screen.getByRole('button', { name: /Phone.*iOS.*Online.*Unsupported/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Travel Mac.*Offline/ })).toBeVisible();
    expect(screen.getByText(/Connect to check Screen Sharing/)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Search my devices'), { target: { value: 'MACos' } });
    expect(screen.queryByText('Phone')).toBeNull();
    expect(screen.getByRole('button', { name: /Studio Mac.*Online.*Compatible/ })).toBeEnabled();
    directory.devices.mockResolvedValue([mac]);
    await click('Refresh devices');
    expect(screen.queryByText('Travel Mac')).toBeNull();
    await show(false);
    await show(true);
    expect(directory.devices).toHaveBeenCalledTimes(3);
  });

  it('does not send Mac credentials that noVNC would silently truncate', async () => {
    const { channels } = await openPicker(fakeDirectory());
    await click(/Studio Mac/);
    fireEvent.change(screen.getByLabelText('User name'), { target: { value: 'macuser' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'é'.repeat(32) } });
    expect(screen.getByText(/63 bytes/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
    expect(channels).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: `${'é'.repeat(31)}a` },
    });
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('User name'), { target: { value: 'a'.repeat(64) } });
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  });

  it('switches from a refused saved Mac sign-in to fresh entry without repeating it', async () => {
    const directory = fakeDirectory();
    directory.savedDevices.mockResolvedValue([mac]);
    directory.credentials.mockResolvedValue(login);
    const { rfbs } = await openPicker(directory);
    await click(/Studio Mac/);
    await click('Connect');
    await act(async () =>
      rfbs[0]?.emit('credentialsrequired', { types: ['username', 'password'] }),
    );
    act(() => rfbs[0]?.emit('securityfailure', { status: 2, reason: 'private remote error' }));
    expect(screen.getByLabelText('Use saved sign-in')).not.toBeChecked();
    expect(screen.getByText(/too many attempts/i)).toBeVisible();
    expect(screen.queryByText(/private remote error/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeDisabled();
  });

  it('saves only after opt-in and successful sign-in and forgets only that Mac', async () => {
    const directory = fakeDirectory();
    const { channels, rfbs } = await openPicker(directory);
    await click(/Studio Mac/);
    expect(directory.credentials).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('User name'), { target: { value: login.username } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: login.password } });
    const consent = screen.getByLabelText('Save sign-in on this computer');
    expect(consent).not.toBeChecked();
    await click('Connect');
    expect(channels[0]).toMatchObject({ url: 'peer:one' });
    expect(rfbs[0]?.options).toMatchObject({ credentials: login });
    act(() => rfbs[0]?.emit('connect', {}));
    await click('Disconnect');
    expect(directory.credentials).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Save sign-in on this computer'));
    await click('Reconnect');
    act(() => rfbs[1]?.emit('securityfailure', { status: 1 }));
    act(() => rfbs[1]?.emit('connect', {}));
    expect(directory.credentials).not.toHaveBeenCalled();
    expect(screen.getByText(/Allow access for/)).toBeVisible();
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: login.password } });
    await click('Reconnect');
    directory.savedDevices.mockResolvedValueOnce([mac]);
    await act(async () => rfbs[2]?.emit('connect', {}));
    expect(directory.credentials).toHaveBeenCalledWith('one', 'save', login, 'connection-2');
    expect(screen.getByText('Connected to Studio Mac · view only')).toBeVisible();
    await click('Disconnect');
    await click('Forget sign-in');
    expect(directory.credentials).toHaveBeenCalledWith('one', 'forget');
    expect(screen.getByLabelText('User name')).toHaveValue('');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeDisabled();
  });

  it('ignores a delayed credential lookup after choosing a different Mac and clears the form on identity loss', async () => {
    const directory = fakeDirectory();
    const late = deferred<typeof login>();
    directory.credentials.mockReturnValueOnce(late.promise);
    directory.savedDevices.mockResolvedValue([mac]);
    directory.devices.mockResolvedValue([mac, { ...mac, id: 'two', name: 'Office Mac' }]);
    const { rfbs } = await openPicker(directory);
    await click(/Studio Mac/);
    await click('Connect');
    act(() => rfbs[0]?.emit('credentialsrequired', { types: ['username', 'password'] }));
    await click('Disconnect');
    await click('Back to screens');
    await click(/Office Mac/);
    await act(async () => late.resolve(login));
    expect(rfbs[0]?.sendCredentials).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Password')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: login.password } });
    directory.devices.mockResolvedValue([{ ...mac, id: 'new-tailnet' }]);
    await click('Refresh');
    expect(screen.getByText(/Check your Tailscale connection/)).toBeVisible();
    await click(/Studio Mac/);
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('loads the saved Mac sign-in, retains the session while hidden and disconnects on a tailnet change', async () => {
    vi.useFakeTimers();
    try {
      const directory = fakeDirectory();
      directory.credentials.mockResolvedValue(login);
      directory.savedDevices.mockResolvedValue([mac]);
      const { show, rfbs, channels } = await openPicker(directory);
      await click(/Studio Mac/);
      await click('Connect');
      expect(rfbs[0]?.options).not.toHaveProperty('credentials');
      expect(directory.credentials).not.toHaveBeenCalled();
      await act(async () =>
        rfbs[0]?.emit('credentialsrequired', { types: ['username', 'password'] }),
      );
      expect(directory.credentials).toHaveBeenCalledWith('one', 'load', undefined, 'connection-0');
      expect(rfbs[0]?.sendCredentials).toHaveBeenCalledWith(login);
      expect(document.body.innerHTML).not.toContain(login.password);
      act(() => rfbs[0]?.emit('connect', {}));
      expect(rfbs[0]?.sendCredentials).toHaveBeenCalledWith({ username: '', password: '' });
      await show(false);
      expect(rfbs[0]?.disconnect).not.toHaveBeenCalled();
      directory.devices.mockResolvedValue([{ ...mac, id: 'other-network' }]);
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(rfbs[0]?.disconnect).toHaveBeenCalledOnce();
      expect(channels[0]?.close).toHaveBeenCalledOnce();
      await show(true);
      expect(screen.getByText(/Check your Tailscale connection/)).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it('pauses the handshake deadline during native consent and resumes after the answer', async () => {
    vi.useFakeTimers();
    try {
      const directory = fakeDirectory();
      directory.savedDevices.mockResolvedValue([mac]);
      const prompt = deferred<typeof login>();
      directory.credentials.mockReturnValueOnce(prompt.promise);
      const { rfbs } = await openPicker(directory);
      await click(/Studio Mac/);
      await click('Connect');
      act(() => rfbs[0]?.emit('credentialsrequired', { types: ['username', 'password'] }));
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(rfbs[0]?.disconnect).not.toHaveBeenCalled();
      await act(async () => prompt.resolve(login));
      expect(rfbs[0]?.sendCredentials).toHaveBeenCalledWith(login);
      await act(async () => vi.advanceTimersByTimeAsync(30_000));
      expect(rfbs[0]?.disconnect).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps unexpected noVNC errors out of the status even during a saved challenge', async () => {
    const directory = fakeDirectory();
    directory.savedDevices.mockResolvedValue([mac]);
    directory.credentials.mockResolvedValue(login);
    const { rfbs } = await openPicker(directory);
    await click(/Studio Mac/);
    await click('Connect');
    rfbs[0]?.sendCredentials.mockImplementation(() => {
      throw new Error(login.password);
    });
    await act(async () =>
      rfbs[0]?.emit('credentialsrequired', { types: ['username', 'password'] }),
    );
    expect(screen.getByText(/Could not send the sign-in/)).toBeVisible();
    expect(document.body.innerHTML).not.toContain(login.password);
  });

  it('keeps advanced connection available without credentials from a previously selected device', async () => {
    const directory = fakeDirectory();
    directory.savedDevices.mockResolvedValue([mac]);
    const { channels } = await openPicker(directory);
    await click(/Studio Mac/);
    await click('Back to screens');
    await click('Add a connection');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    await connectTo('cloud:one');
    expect(channels).toHaveLength(0);
    await connectTo('wss://bridge.example.test/');
    expect(channels[0]).toMatchObject({ url: 'wss://bridge.example.test/' });
  });

  it('offers subscription management and account switch without exposing unsubscribed machines', async () => {
    const directory = fakeDirectory();
    let current: CloudAccount | null = null;
    directory.account.mockImplementation(async () => current);
    directory.signIn.mockImplementation(async () => {
      current = { ...account, subscribed: false };
      return current;
    });
    directory.signOut.mockImplementation(async () => {
      current = null;
    });
    await openPicker(directory);
    await click('Sign in with WorkOS');
    expect(screen.getByText(/Subscription required/)).toBeVisible();
    expect(screen.queryByText('Build desktop')).toBeNull();
    await click('Manage subscription');
    expect(directory.manageSubscription).toHaveBeenCalledOnce();
    directory.signIn.mockImplementation(async () => {
      current = { ...account, accountId: 'other', email: 'other@example.test' };
      return current;
    });
    await click('Switch account');
    expect(screen.getByText(/other@example.test/)).toBeVisible();
    expect(screen.getByText('Build desktop')).toBeVisible();
    await click('Sign out');
    expect(directory.signOut).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Build desktop')).toBeNull();
    expect(screen.getByText('Studio Mac')).toBeVisible();
  });

  it('discards cancelled WorkOS results and cancels a pending login on unmount', async () => {
    const directory = fakeDirectory();
    const late = deferred<CloudAccount>();
    directory.signIn.mockReturnValueOnce(late.promise).mockReturnValueOnce(new Promise(() => {}));
    const { view } = await openPicker(directory);
    await click('Sign in with WorkOS');
    await click('Cancel sign-in');
    await act(async () => late.resolve(account));
    expect(screen.queryByText('Build desktop')).toBeNull();
    await click('Sign in with WorkOS');
    view.unmount();
    expect(directory.cancelSignIn).toHaveBeenCalledTimes(2);
  });

  it('can forget an offline device, and preserves manual edits when it returns', async () => {
    const directory = fakeDirectory();
    directory.devices.mockResolvedValue([{ ...mac, online: false }]);
    directory.savedDevices.mockResolvedValue([mac]);
    await openPicker(directory);
    await click(/Studio Mac/);
    expect(directory.credentials).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Use saved sign-in')).toBeChecked();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
    directory.savedDevices.mockResolvedValue([]);
    await click('Forget sign-in');
    expect(directory.credentials).toHaveBeenCalledWith('one', 'forget');
    fireEvent.change(screen.getByLabelText('User name'), { target: { value: 'typed' } });
    directory.devices.mockResolvedValue([mac]);
    await click('Refresh');
    expect(screen.getByLabelText('User name')).toHaveValue('typed');
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('allows forgetting saved entries that have left the network', async () => {
    const directory = fakeDirectory();
    directory.savedDevices.mockResolvedValueOnce([mac]);
    directory.devices.mockRejectedValue(new Error('Tailscale disconnected.'));
    await openPicker(directory);
    await click('Saved sign-ins');
    await click('Forget sign-in for Studio Mac');
    expect(directory.credentials).toHaveBeenCalledWith('one', 'forget');
    expect(screen.queryByText('Studio Mac')).toBeNull();
  });

  it.each(['missing', 'locked'])(
    'drops a bound connection and offers manual input when the saved sign-in is %s',
    async (state) => {
      const directory = fakeDirectory();
      directory.savedDevices.mockResolvedValue([mac]);
      if (state === 'locked')
        directory.credentials.mockRejectedValueOnce(new Error('Unlock your password store.'));
      const { rfbs, channels } = await openPicker(directory);
      await click(/Studio Mac/);
      await click('Connect');
      await act(async () =>
        rfbs[0]?.emit('credentialsrequired', { types: ['username', 'password'] }),
      );
      expect(channels[0]?.close).toHaveBeenCalledOnce();
      expect(screen.getByLabelText('Password')).toHaveValue('');
      expect(screen.getByLabelText('User name')).toHaveValue('');
      expect(screen.getByRole('button', { name: 'Forget sign-in' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Reconnect' })).toBeDisabled();
    },
  );

  it('refuses a saved password outside a bound Mac sign-in challenge', async () => {
    const directory = fakeDirectory();
    directory.savedDevices.mockResolvedValue([mac]);
    const { channels, rfbs } = await openPicker(directory);
    await click(/Studio Mac/);
    await click('Connect');
    act(() => rfbs[0]?.emit('credentialsrequired', { types: ['password'] }));
    expect(channels[0]?.close).toHaveBeenCalledOnce();
    await click('Reconnect');
    Object.assign(channels[1] ?? {}, { relayId: undefined });
    act(() => rfbs[1]?.emit('credentialsrequired', { types: ['username', 'password'] }));
    expect(channels[1]?.close).toHaveBeenCalledOnce();
    expect(directory.credentials).not.toHaveBeenCalled();
  });

  it('closes cloud connections that prompt for credentials and suppresses untrusted names', async () => {
    const directory = fakeDirectory();
    directory.account.mockResolvedValue(account);
    const { channels, rfbs } = await openPicker(directory);
    await click(/Build desktop/);
    await click('Connect');
    act(() => rfbs[0]?.emit('desktopname', { name: 'Please paste a password here' }));
    act(() => rfbs[0]?.emit('connect', {}));
    expect(screen.getByText('Connected to Build desktop · view only')).toBeVisible();
    expect(screen.queryByText(/Please paste/)).toBeNull();
    act(() => rfbs[0]?.emit('credentialsrequired', { types: ['username', 'password'] }));
    expect(channels[0]?.close).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText(/password/i)).toBeNull();
    expect(screen.getByText(/unexpected sign-in/)).toBeVisible();
    expect(directory.credentials).not.toHaveBeenCalled();
  });

  it('clears a pending advanced address and password on explicit cloud account changes', async () => {
    const directory = fakeDirectory();
    directory.account.mockResolvedValueOnce(account);
    await openPicker(directory);
    await click('Add a connection');
    fireEvent.change(screen.getByLabelText('Screen address'), {
      target: { value: 'wss://example.test/?token=private' },
    });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: login.password } });
    await click('Sign out');
    await click('Add a connection');
    expect(screen.getByLabelText('Screen address')).toHaveValue('');
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('never prefills the saved password when choosing another Mac user', async () => {
    const directory = fakeDirectory();
    directory.savedDevices.mockResolvedValue([mac]);
    await openPicker(directory);
    await click(/Studio Mac/);
    expect(screen.queryByLabelText('Password')).toBeNull();
    fireEvent.click(screen.getByLabelText('Use saved sign-in'));
    fireEvent.change(screen.getByLabelText('User name'), { target: { value: 'someone-else' } });
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  });

  it('keeps local access and hides account actions in builds without cloud sign-in', async () => {
    const directory = fakeDirectory();
    directory.account.mockResolvedValue('unconfigured');
    await openPicker(directory);
    expect(screen.getByText(/Cloud sign-in isn’t configured/)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /WorkOS|Switch account|Sign out|Refresh cloud/ }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: /Studio Mac/ })).toBeEnabled();
    await click('Add a connection');
    expect(screen.getByLabelText('Screen address')).toBeEnabled();
  });

  it('clears failed sign-in feedback on refresh and returns focus to cloud machines', async () => {
    const directory = fakeDirectory();
    directory.signIn.mockRejectedValueOnce(new Error('Sign-in timed out.'));
    await openPicker(directory);
    await click('Sign in with WorkOS');
    expect(screen.getByText('Sign-in timed out.')).toBeVisible();
    directory.account.mockResolvedValue(account);
    await click('Refresh cloud machines');
    expect(screen.queryByText('Sign-in timed out.')).toBeNull();
    await click(/Build desktop/);
    await click('Back to screens');
    expect(screen.getByRole('heading', { name: 'Cloud machines' })).toHaveFocus();
  });

  it('keeps viewing without offering unauthorized control', async () => {
    const directory = fakeDirectory();
    directory.account.mockResolvedValue({
      ...account,
      machines: [{ id: 'one', name: 'Build desktop', status: 'ready' }],
    });
    const { rfbs, channels } = await openPicker(directory);
    await click(/Build desktop/);
    await click('Connect');
    act(() => rfbs[0]?.emit('connect', {}));
    expect(screen.queryByRole('button', { name: 'Request control' })).toBeNull();
    expect(screen.getByText(/Control unavailable/)).toBeVisible();
    expect(channels[0]?.close).not.toHaveBeenCalled();
  });

  it.each(['Switch account', 'Sign out'])(
    'ends active cloud control before %s completes',
    async (action) => {
      const directory = fakeDirectory();
      directory.account.mockResolvedValue(account);
      const end = deferred<void>();
      directory.signOut.mockReturnValueOnce(end.promise);
      const { rfbs, channels } = await openPicker(directory);
      await click(/Build desktop/);
      await click('Connect');
      act(() => rfbs[0]?.emit('connect', {}));
      await click('Request control');
      act(() => rfbs[1]?.emit('connect', {}));
      await click(action);
      expect(directory.signOut).toHaveBeenCalledOnce();
      expect(channels[1]?.close).toHaveBeenCalledOnce();
      expect(screen.queryByText(/Build desktop/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Return to view only' })).toBeNull();
      directory.account.mockResolvedValue(null);
      await act(async () => end.resolve());
      expect(screen.getByText('Studio Mac')).toBeVisible();
    },
  );

  it('drops control when a machine stops and requires a fresh view-only connection after recovery', async () => {
    const directory = fakeDirectory();
    directory.account.mockResolvedValue(account);
    const { rfbs, channels, show } = await openPicker(directory);
    await click(/Build desktop/);
    await click('Connect');
    act(() => rfbs[0]?.emit('connect', {}));
    await click('Request control');
    expect(channels[1]).toMatchObject({ url: 'cloud:control:one' });
    expect(rfbs[1]?.viewOnly).toBe(true);
    act(() => rfbs[1]?.emit('connect', {}));
    expect(rfbs[1]?.viewOnly).toBe(false);
    await show(false);
    directory.account.mockResolvedValue({
      ...account,
      machines: [{ id: 'one', name: 'Build desktop', status: 'headless' }],
    });
    await show(true);
    expect(channels[0]?.close).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeDisabled();
    expect(screen.getByText(/No display.*operator/)).toBeVisible();
    directory.account.mockResolvedValue(account);
    await click('Refresh');
    expect(channels).toHaveLength(2);
    expect(channels[1]?.close).toHaveBeenCalledOnce();
    await click('Reconnect');
    expect(channels[2]).toMatchObject({ url: 'cloud:one' });
    expect(rfbs[2]?.viewOnly).toBe(true);
  });

  it('allows local sign-out during an outage and reports any remaining browser step', async () => {
    const directory = fakeDirectory();
    directory.account.mockRejectedValue(new Error('Service unavailable.'));
    directory.signOut.mockImplementation(async () => {
      directory.account.mockResolvedValue(null);
      throw new Error('Signed out locally. Sign out in your browser too.');
    });
    await openPicker(directory);
    expect(screen.getByRole('button', { name: 'Switch account' })).toBeEnabled();
    await click('Sign out');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Signed out locally. Sign out in your browser too.',
    );
    expect(screen.getByRole('button', { name: 'Sign in with WorkOS' })).toBeEnabled();
    expect(screen.getByText('Studio Mac')).toBeVisible();
  });

  it('opens only ready cloud machines and tears down if another account has the same machine ID', async () => {
    const directory = fakeDirectory();
    directory.account.mockResolvedValue(account);
    const { show, rfbs, channels } = await openPicker(directory);
    for (const name of [
      /Paint desktop.*Starting/,
      /Office desktop.*Sleeping.*operator/,
      /Worker.*No display.*operator/,
      /Guest desktop.*Unavailable/,
    ]) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
    await click(/Build desktop.*Ready/);
    expect(screen.queryByLabelText('Password')).toBeNull();
    await click('Connect');
    expect(channels[0]).toMatchObject({ url: 'cloud:one' });
    expect(directory.credentials).not.toHaveBeenCalled();
    act(() => rfbs[0]?.emit('connect', {}));
    await show(false);
    directory.account.mockResolvedValue({ ...account, accountId: 'other' });
    await show(true);
    expect(rfbs[0]?.disconnect).toHaveBeenCalledOnce();
    expect(channels[0]?.close).toHaveBeenCalledOnce();
    expect(screen.getByText(/Check your account/)).toBeVisible();
  });

  it('returns to subscription management on loss of access and drops late desktop events', async () => {
    const directory = fakeDirectory();
    directory.account.mockResolvedValue(account);
    const { rfbs, channels, show } = await openPicker(directory);
    await click(/Build desktop/);
    await click('Connect');
    act(() => rfbs[0]?.emit('connect', {}));
    fireEvent.click(screen.getByRole('button', { name: 'Request control' }));
    await waitFor(() => expect(channels[1]).toMatchObject({ url: 'cloud:control:one' }));
    act(() => rfbs[1]?.emit('connect', {}));
    expect(rfbs[1]?.viewOnly).toBe(false);
    await show(false);
    directory.account.mockResolvedValue({ ...account, subscribed: false, machines: [] });
    await show(true);
    act(() => rfbs[0]?.emit('desktopname', { name: 'stale desktop' }));
    expect(channels[0]?.close).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Build desktop|stale desktop|Reconnect/)).toBeNull();
    expect(screen.getByText('Subscription required')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Manage subscription' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Studio Mac/ })).toBeEnabled();
  });

  it('keeps the same canvas through expansion, supports keyboard escape and resets input and scaling on reconnect', async () => {
    const directory = fakeDirectory();
    directory.account.mockResolvedValue(account);
    const { rfbs } = await openPicker(directory);
    await click(/Build desktop/);
    await click('Connect');
    act(() => rfbs[0]?.emit('connect', {}));
    fireEvent.click(screen.getByRole('button', { name: 'Request control' }));
    await waitFor(() => expect(rfbs).toHaveLength(2));
    rfbs.shift();
    act(() => rfbs[0]?.emit('connect', {}));
    const dialog = document.querySelector('dialog');
    const canvas = document.querySelector('canvas');
    if (!dialog || !canvas) throw new Error('Expected the remote desktop');
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };
    await click('Actual size');
    expect(rfbs[0]?.scaleViewport).toBe(false);
    await click('Expand');
    expect(dialog).toContainElement(canvas);
    canvas.focus();
    expect(canvas).toHaveFocus();
    fireEvent.keyDown(canvas, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Return to view only' })).toHaveFocus();
    await click('Send Escape');
    expect(rfbs[0]?.sendKey).toHaveBeenCalledWith(0xff1b, 'Escape');
    await click('Fit');
    const scales: boolean[] = [];
    Object.defineProperty(rfbs[0], 'scaleViewport', {
      set(value: boolean) {
        expect(screen.getByTestId('screen-surface')).toContainElement(canvas);
        expect(dialog).not.toContainElement(canvas);
        scales.push(value);
      },
    });
    vi.useFakeTimers();
    try {
      await click('Exit expanded view');
      const surface = screen.getByTestId('screen-surface');
      expect(surface).toContainElement(canvas);
      expect(scales).toContain(true);
      scales.length = 0;
      Object.defineProperties(surface, {
        clientWidth: { value: 282 },
        clientHeight: { value: 212 },
      });
      canvas.width = 1024;
      canvas.height = 768;
      let width = 294;
      Object.defineProperties(canvas, {
        clientWidth: { get: () => width },
        clientHeight: { get: () => Math.round(width * 0.75) },
      });
      vi.advanceTimersByTime(1000);
      expect(scales).toEqual([true]);
      width = 282;
      vi.advanceTimersByTime(2000);
      expect(scales).toEqual([true]);
      // A resize that returns to the original surface width between
      // checks can leave only the canvas at the intermediate size.
      width = 294;
      vi.advanceTimersByTime(1000);
      expect(scales).toEqual([true, true]);
      await click('Actual size');
      expect(scales).toEqual([true, true, false]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    await click('Disconnect');
    await click('Reconnect');
    expect(rfbs[1]?.viewOnly).toBe(true);
    expect(rfbs[1]?.scaleViewport).toBe(true);
  });
});
