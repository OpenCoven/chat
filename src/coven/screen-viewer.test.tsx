import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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
  constructor(
    public target: HTMLElement,
    public channel: unknown,
    public options: unknown,
  ) {
    super();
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
  it('prefers the host explanation, then the server reason, then a plain close', () => {
    expect(endedText(1006, '', 'The screen server answered 403.')).toBe(
      'The screen server answered 403.',
    );
    expect(endedText(1001, 'going away', '')).toBe('going away');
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
    expect(screen.getByText('Connected to sandbox:1')).toBeInTheDocument();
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

  it('shows the host explanation for a refused connection and a security failure verbatim', async () => {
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
    act(() => second.emit('securityfailure', { status: 1, reason: 'Authentication failed' }));
    expect(screen.getByText('Authentication failed')).toBeInTheDocument();
    act(() => second.emit('disconnect', { clean: false }));
    expect(screen.getByText('Authentication failed')).toBeInTheDocument();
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
    fireEvent.change(screen.getByLabelText('Mac user name'), { target: { value: 'val' } });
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
