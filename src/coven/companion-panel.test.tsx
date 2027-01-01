import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Companion, CompanionStatus } from '../lib/companion';
import { CompanionPanel } from './companion-panel';

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
});
const link = `coven-chat://pair?endpoint=https%3A%2F%2F192.168.1.2%3A8443&token=${'a'.repeat(64)}&fingerprint=${'b'.repeat(64)}`;
function client(): Companion {
  return {
    status: vi.fn().mockResolvedValue({ enabled: false }),
    enable: vi.fn().mockResolvedValue({ enabled: true, pairingLink: link }),
    disable: vi.fn().mockResolvedValue({ enabled: false }),
    forget: vi.fn().mockResolvedValue({ enabled: false }),
    setNetwork: vi.fn().mockResolvedValue({ enabled: false }),
  };
}
describe('iPhone companion controls', () => {
  it('loads only on opening, enables, exposes pairing and removes it on close', async () => {
    const api = client();
    render(<CompanionPanel client={api} />);
    expect(api.status).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on companion' }));
    expect(await screen.findByLabelText('Private pairing link')).toHaveValue(link);
    expect(await screen.findByAltText('Scan with Chat on your iPhone')).toBeVisible();
    const help = screen.getByRole('button', { name: 'My iPhone can’t connect' });
    expect(help).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(help);
    expect(help).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/Local Network access/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Close companion' }));
    expect(screen.queryByLabelText('Private pairing link')).not.toBeInTheDocument();
    expect(api.disable).not.toHaveBeenCalled();
  });
  it('requires explicit forget confirmation and removes pairing after disable', async () => {
    const api = client();
    api.status = vi.fn().mockResolvedValue({ enabled: true, pairingLink: link });
    render(<CompanionPanel client={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Forget paired phones' }));
    expect(api.forget).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await screen.findByRole('button', { name: 'Turn on companion' });
    expect(screen.queryByLabelText('Private pairing link')).not.toBeInTheDocument();
    expect(api.disable).toHaveBeenCalledOnce();
  });
  it('puts the forget question in the actions’ place, with focus on Cancel and then back', async () => {
    const api = client();
    api.status = vi.fn().mockResolvedValue({ enabled: true, pairingLink: link });
    api.forget = vi
      .fn()
      .mockRejectedValueOnce(new Error('The pairing file is read-only.'))
      .mockResolvedValue({ enabled: false });
    render(<CompanionPanel client={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Forget paired phones' }));
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    expect(cancel).toHaveAccessibleDescription(/^Forget all paired phones\?/);
    expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
    fireEvent.click(cancel);
    expect(screen.getByRole('button', { name: 'Forget paired phones' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Forget paired phones' }));
    fireEvent.click(screen.getByRole('button', { name: 'Forget all phones' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('read-only');
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Forget all phones' }));
    expect(await screen.findByRole('button', { name: 'Turn on companion' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Forget paired phones' })).toHaveFocus();
  });
  it('shows failures without claiming the listener is enabled', async () => {
    const api = client();
    api.enable = vi.fn().mockRejectedValue(new Error('No local network is available.'));
    render(<CompanionPanel client={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on companion' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No local network'));
    expect(screen.queryByLabelText('Private pairing link')).not.toBeInTheDocument();
  });
  it('only remembers startup on explicit request', async () => {
    const api = client();
    vi.mocked(api.status).mockResolvedValue({ enabled: true, pairingLink: link });
    vi.mocked(api.enable).mockResolvedValue({
      enabled: true,
      pairingLink: link,
      restoreOnLaunch: true,
    });
    render(<CompanionPanel client={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    const control = await screen.findByRole('checkbox', {
      name: 'Start the companion when Chat opens',
    });
    expect(control).not.toBeChecked();
    fireEvent.click(control);
    expect(api.enable).toHaveBeenCalledWith(true);
    await waitFor(() => expect(control).toBeChecked());
  });
  it('hides the network choice until this Mac has a Tailscale address', async () => {
    const api = client();
    render(<CompanionPanel client={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    await screen.findByRole('button', { name: 'Turn on companion' });
    expect(screen.queryByRole('radio', { name: 'Tailscale' })).not.toBeInTheDocument();
  });
  it('switches the pairing code to Tailscale', async () => {
    const tsLink = link.replace('192.168.1.2', '100.101.102.103');
    const api = client();
    api.status = vi.fn().mockResolvedValue({
      enabled: true,
      pairingLink: link,
      network: 'lan',
      tailscaleAvailable: true,
    });
    api.setNetwork = vi.fn().mockResolvedValue({
      enabled: true,
      pairingLink: tsLink,
      network: 'tailscale',
      tailscaleAvailable: true,
    });
    render(<CompanionPanel client={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    const local = await screen.findByRole('radio', { name: 'Local network' });
    expect(local).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Tailscale' }));
    expect(api.setNetwork).toHaveBeenCalledWith('tailscale');
    await waitFor(() => expect(screen.getByLabelText('Private pairing link')).toHaveValue(tsLink));
    expect(screen.getByRole('radio', { name: 'Tailscale' })).toBeChecked();
    expect(screen.getByText(/Works anywhere/)).toBeVisible();
  });
});
it('does not restore a stale pairing link from polling after Turn off', async () => {
  vi.useFakeTimers();
  try {
    let finish: (value: { enabled: boolean; pairingLink: string }) => void = () => {};
    const api = client();
    api.status = vi
      .fn()
      .mockResolvedValueOnce({ enabled: true, pairingLink: link })
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    render(<CompanionPanel client={api} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(api.status).toHaveBeenCalledTimes(2);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    });
    await act(async () => {
      finish({ enabled: true, pairingLink: link });
    });
    expect(screen.queryByLabelText('Private pairing link')).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

function pendingStatus() {
  let resolve!: (value: CompanionStatus) => void;
  const promise = new Promise<CompanionStatus>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('ignores the first development status read after a newer check and a completed action', async () => {
  const api = client();
  const first = pendingStatus();
  vi.mocked(api.status).mockReturnValueOnce(first.promise);
  render(
    <StrictMode>
      <CompanionPanel client={api} />
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Turn on companion' }));
  expect(await screen.findByRole('button', { name: 'Turn off' })).toBeEnabled();
  await act(async () => first.resolve({ enabled: false }));
  expect(screen.getByRole('button', { name: 'Turn off' })).toBeEnabled();
});

it('waits for a slow check before polling again and stops on close', async () => {
  vi.useFakeTimers();
  try {
    const api = client();
    const pending = pendingStatus();
    vi.mocked(api.status)
      .mockResolvedValueOnce({ enabled: false })
      .mockReturnValueOnce(pending.promise);
    render(<CompanionPanel client={api} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(api.status).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve({ enabled: true, pairingLink: link }));
    expect(screen.getByText('Companion is on')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close companion' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(api.status).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('clears a recovered status warning without losing a failed action', async () => {
  vi.useFakeTimers();
  try {
    const api = client();
    vi.mocked(api.status)
      .mockResolvedValueOnce({ enabled: false })
      .mockRejectedValueOnce(new Error('Check failed'));
    vi.mocked(api.enable).mockRejectedValue(new Error('Enable failed'));
    render(<CompanionPanel client={api} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Turn on companion' }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByText('Check failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn on companion' })).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.queryByText('Check failed')).not.toBeInTheDocument();
    expect(screen.getByText('Enable failed')).toBeInTheDocument();
    expect(screen.getByText('Companion is off')).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('stops advertising stale pairing details while preserving the option to turn off', async () => {
  vi.useFakeTimers();
  try {
    const api = client();
    vi.mocked(api.status)
      .mockResolvedValueOnce({ enabled: true, pairingLink: link, tailscaleAvailable: true })
      .mockRejectedValueOnce(new Error('Check failed'));
    render(<CompanionPanel client={api} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    });
    expect(screen.getByLabelText('Private pairing link')).toHaveValue(link);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.queryByText('Companion is on')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Private pairing link')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn off' })).toBeEnabled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    });
    expect(screen.getByText('Companion is off')).toBeInTheDocument();
    expect(api.enable).not.toHaveBeenCalled();
    expect(api.disable).not.toHaveBeenCalled();
    expect(api.setNetwork).not.toHaveBeenCalled();
    expect(api.forget).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('waits for the restored listener before showing a running companion', async () => {
  vi.useFakeTimers();
  try {
    const api = client();
    vi.mocked(api.status)
      .mockResolvedValueOnce({
        enabled: true,
        network: 'tailscale',
        restoreOnLaunch: true,
        error: 'Network unavailable',
      })
      .mockResolvedValue({
        enabled: true,
        network: 'tailscale',
        restoreOnLaunch: true,
        pairingLink: link,
      });
    render(<CompanionPanel client={api} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Network unavailable');
    expect(screen.queryByText('Companion is on')).toBeNull();
    expect(screen.getByText('Waiting for companion')).toBeVisible();
    expect(screen.queryByLabelText('Private pairing link')).toBeNull();
    expect(screen.getByRole('button', { name: 'Turn off' })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: /Start the companion/ })).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByText('Companion is on')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Private pairing link')).toHaveValue(link);
    expect(api.enable).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it.each(['forget', 'disable', 'startup'] as const)(
  'keeps a %s error returned with the new status until a successful retry',
  async (action) => {
    vi.useFakeTimers();
    try {
      const api = client();
      const running = { enabled: true, pairingLink: link, restoreOnLaunch: true };
      const observed = action === 'startup' ? running : { enabled: false, restoreOnLaunch: true };
      const failure = { ...observed, error: 'Settings could not be saved.' };
      vi.mocked(api.status).mockResolvedValueOnce(running).mockResolvedValue(observed);
      const update = vi.mocked(action === 'startup' ? api.enable : api[action]);
      update
        .mockResolvedValueOnce(failure)
        .mockResolvedValue({ ...observed, restoreOnLaunch: false });
      render(<CompanionPanel client={api} />);
      async function click(name: string) {
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name }));
        });
      }
      async function attempt() {
        if (action === 'forget') {
          await click('Forget paired phones');
          await click('Forget all phones');
        } else if (action === 'disable') {
          await click('Turn off');
        } else {
          await act(async () => {
            fireEvent.click(screen.getByRole('checkbox', { name: /Start the companion/ }));
          });
        }
      }
      await click('iPhone companion');
      await attempt();
      expect(screen.getByRole('alert')).toHaveTextContent(failure.error);
      expect(
        screen.getByText(observed.enabled ? 'Companion is on' : 'Companion is off'),
      ).toBeVisible();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(api.status).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(failure.error)).not.toBeNull();
      expect(update).toHaveBeenCalledOnce();
      if (action === 'disable') await click('Turn on companion');
      await attempt();
      expect(update).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  },
);

it('clears a temporary network warning after the saved network becomes ready', async () => {
  vi.useFakeTimers();
  try {
    const api = client();
    vi.mocked(api.status)
      .mockResolvedValueOnce({
        enabled: true,
        network: 'lan',
        tailscaleAvailable: true,
        pairingLink: link,
      })
      .mockResolvedValue({ enabled: true, network: 'tailscale', pairingLink: link });
    vi.mocked(api.setNetwork).mockResolvedValue({
      enabled: false,
      network: 'tailscale',
      error: 'Network unavailable',
    });
    render(<CompanionPanel client={api} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Tailscale' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Network unavailable');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByText('Companion is on')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.setNetwork).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps a saved startup preference visible after the listener stops', async () => {
  const api = client();
  vi.mocked(api.status).mockResolvedValue({
    enabled: false,
    restoreOnLaunch: true,
    network: 'tailscale',
  });
  render(<CompanionPanel client={api} />);
  fireEvent.click(screen.getByRole('button', { name: 'iPhone companion' }));
  await screen.findByText('Companion is off');
  expect(screen.getByText('Automatic startup is still enabled.')).toBeVisible();
  expect(screen.queryByText(/this new code/)).toBeNull();
  expect(screen.queryByLabelText('Private pairing link')).toBeNull();
  expect(api.enable).not.toHaveBeenCalled();
  expect(api.disable).not.toHaveBeenCalled();
});
