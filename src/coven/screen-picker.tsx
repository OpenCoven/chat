import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { SearchField } from '../design/controls';
import { Disclosure, FamButton, FamIconButton, RowButton } from '../design/familiars-ui';
import { Icon } from '../design/minimal-icons';
import { Chip } from '../design/surfaces';
import type { CloudMachine, ScreenDevice, ScreenDirectory } from '../lib/screen-directory';

export type Destination =
  | { kind: 'device'; device: ScreenDevice }
  | { kind: 'cloud'; machine: CloudMachine; accountId: string };

export function describe(failure: unknown) {
  return failure instanceof Error ? failure.message : String(failure);
}

// Refreshes are independent. A slow cloud lookup must never block the local
// list. A tab switch refreshes on return, and an open screen keeps checking
// its identity even behind another tab.
function useInventory<T>(
  read: () => Promise<T>,
  visible: boolean,
  monitor: boolean,
  fallback?: string,
) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const sequence = useRef(0);
  const refresh = useCallback(
    async (foreground = true) => {
      const request = ++sequence.current;
      if (foreground) setRefreshing(true);
      try {
        const result = await read();
        if (request !== sequence.current) return;
        setValue(result);
        setError('');
      } catch (failure) {
        if (request !== sequence.current) return;
        // An empty error otherwise looks like a read that never finished.
        const message = describe(failure);
        setError(fallback && (failure == null || !message.trim()) ? fallback : message);
        setValue(undefined);
      } finally {
        if (request === sequence.current) setRefreshing(false);
      }
    },
    [read, fallback],
  );
  useEffect(() => {
    if (visible || monitor) void refresh();
    const timer =
      visible || monitor ? window.setInterval(() => void refresh(false), 30_000) : undefined;
    return () => {
      sequence.current++;
      window.clearInterval(timer);
    };
  }, [visible, monitor, refresh]);
  return { value, error, refreshing, refresh, setValue };
}

type AccountAction = 'signIn' | 'signOut' | 'switch' | 'cancel' | 'manage';

export function useScreenPicker(directory: ScreenDirectory, visible: boolean) {
  const [selected, select] = useState<Destination | null>(null);
  const [notice, setNotice] = useState('');
  const [manualSession, resetManual] = useState(0);
  const returnFocus = useRef<Destination['kind'] | null>(null);
  const [action, setAction] = useState<AccountAction | null>(null);
  const [problem, setProblem] = useState('');
  const signingIn = action === 'signIn' || action === 'switch';
  const pending = useRef(false);
  const sequence = useRef(0);

  const readDevices = useCallback(() => directory.devices(), [directory]);
  const readAccount = useCallback(() => directory.account(), [directory]);
  const readSaved = useCallback(() => directory.savedDevices(), [directory]);
  const [changing, setChanging] = useState(false);
  const [storeError, setStoreError] = useState('');
  const browsing = directory.available && visible;
  const saved = useInventory(readSaved, browsing, false);
  async function updateLogin(
    id: string,
    save?: { username: string; password: string; relayId: string },
  ) {
    if (changing) return false;
    setChanging(true);
    setStoreError('');
    try {
      if (save) {
        await directory.credentials(
          id,
          'save',
          { username: save.username, password: save.password },
          save.relayId,
        );
      } else {
        await directory.credentials(id, 'forget');
      }
      await saved.refresh();
      return true;
    } catch (failure) {
      setStoreError(describe(failure));
      return false;
    } finally {
      setChanging(false);
    }
  }
  const devices = useInventory(
    readDevices,
    browsing,
    selected?.kind === 'device',
    'Couldn’t list devices. Choose Refresh devices to try again.',
  );
  const cloud = useInventory(
    readAccount,
    browsing && !action,
    selected?.kind === 'cloud',
    'Couldn’t check your account. Choose Refresh cloud machines to try again.',
  );

  useEffect(
    () => () => {
      sequence.current++;
      if (pending.current) void directory.cancelSignIn().catch(() => {});
    },
    [directory],
  );

  async function perform(next: AccountAction) {
    const request = ++sequence.current;
    const live = () => request === sequence.current;
    setProblem('');
    setAction(next);
    // Account controls only appear in the picker, alongside the optional
    // advanced form. Discard any manual draft before changing identities.
    if (next === 'signOut' || next === 'signIn' || next === 'switch') {
      returnFocus.current = 'cloud';
      resetManual((value) => value + 1);
    }
    try {
      if (next === 'cancel') {
        await directory.cancelSignIn();
      } else if (next === 'manage') {
        await directory.manageSubscription();
      } else {
        if (next === 'switch' || next === 'signOut') {
          cloud.setValue(null);
          await directory.signOut();
          if (!live()) return;
        }
        if (next === 'switch' || next === 'signIn') {
          pending.current = true;
          const account = await directory.signIn();
          if (live()) cloud.setValue(account);
        }
      }
    } catch (failure) {
      if (live()) setProblem(describe(failure));
    } finally {
      if (live()) {
        pending.current = false;
        setAction(null);
      }
    }
  }

  // The native host binds these opaque IDs to the tailnet or account. Never
  // keep using the original snapshot after a refresh removes its authority.
  const device =
    selected?.kind === 'device'
      ? devices.value?.find((d) => d.id === selected.device.id && d.compatible)
      : undefined;
  const account = cloud.value === 'unconfigured' ? null : cloud.value;
  const machine =
    selected?.kind === 'cloud' && account?.accountId === selected.accountId && account.subscribed
      ? account.machines.find((m) => m.id === selected.machine.id)
      : undefined;
  const destination: Destination | null = device
    ? { kind: 'device', device }
    : machine && account
      ? { kind: 'cloud', machine, accountId: account.accountId }
      : null;
  useEffect(() => {
    if (selected && !device && !machine) {
      select(null);
      setNotice(
        selected.kind === 'device'
          ? 'Disconnected. Check your Tailscale connection and choose a device again.'
          : 'Disconnected. Check your account and choose a cloud machine again.',
      );
    }
  }, [selected, device, machine]);

  function choose(next: Destination | null) {
    returnFocus.current = !next && selected ? selected.kind : null;
    setNotice('');
    select(next);
  }

  return {
    devices,
    cloud,
    account,
    refreshCloud() {
      setProblem('');
      void cloud.refresh();
    },
    action,
    perform,
    problem,
    signingIn,
    destination,
    choose,
    notice,
    manualSession,
    returnFocus,
    saved,
    changing,
    storeError,
    updateLogin,
  };
}

type Picker = ReturnType<typeof useScreenPicker>;

function osName(os: string) {
  return (
    (
      {
        macos: 'macOS',
        darwin: 'macOS',
        windows: 'Windows',
        linux: 'Linux',
        ios: 'iOS',
        android: 'Android',
      } as Record<string, string>
    )[os.toLowerCase()] ?? os
  );
}

// Both lookups can fail with the same service message. Name the list
// in the announcement, and link its message to the matching refresh button.
function DirectoryAlert({ id, list, message }: { id: string; list: string; message: string }) {
  return (
    <p role="alert">
      <span className="coven-sr-only">{list}. </span>
      <span id={id}>{message}</span>
    </p>
  );
}

function Devices({ devices, choose, saved, updateLogin, changing }: Picker) {
  const [query, setQuery] = useState('');
  const errorId = useId();
  const search = useRef<HTMLInputElement>(null);
  const savedIds = new Set(saved.value?.map((record) => record.id));
  const rows = devices.value
    ?.filter((d) => `${d.name} ${osName(d.os)}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort(
      (a, b) =>
        Number(b.compatible) - Number(a.compatible) ||
        Number(b.online) - Number(a.online) ||
        a.name.localeCompare(b.name),
    );
  const count = rows?.length ?? 0;
  return (
    <section className="coven-screen-group" aria-label="My devices">
      <div className="coven-screen-bar">
        <h3 tabIndex={-1} data-group="device">
          My devices
        </h3>
        <FamIconButton
          size="sm"
          icon="arrow-clockwise"
          aria-describedby={devices.error ? errorId : undefined}
          label="Refresh devices"
          aria-disabled={devices.refreshing || undefined}
          aria-busy={devices.refreshing || undefined}
          onClick={() => {
            if (devices.refreshing) return;
            void devices.refresh();
            void saved.refresh();
          }}
        />
      </div>
      {devices.error ? (
        <DirectoryAlert id={errorId} list="My devices" message={devices.error} />
      ) : !devices.value ? (
        <p>Looking for devices on Tailscale…</p>
      ) : !devices.value.length ? (
        <p>No other devices found. Connect your computers to the same tailnet, then refresh.</p>
      ) : (
        <>
          <SearchField
            ref={search}
            aria-label="Search my devices"
            spellCheck={false}
            placeholder="Search by name or system"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            trailing={
              query && (
                <FamIconButton
                  icon="x"
                  size="xs"
                  label="Clear device search"
                  onClick={() => {
                    setQuery('');
                    search.current?.focus();
                  }}
                />
              )
            }
          />
          <output className="coven-sr-only" aria-label="Device search results">
            {count} {query.trim() ? 'matching ' : ''}
            {count === 1 ? 'device' : 'devices'}
          </output>
          <p>Online shows Tailscale status. Connect to check Screen Sharing.</p>
          {rows?.length ? (
            <ul className="fr-card coven-screen-list">
              {rows.map((device) => (
                <li key={device.id}>
                  <RowButton
                    className="coven-screen-item"
                    data-ready={device.compatible && device.online}
                    disabled={!device.compatible}
                    onClick={() => choose({ kind: 'device', device })}
                  >
                    <Icon name="monitor" size={17} />
                    <span>
                      <strong>{device.name}</strong>
                      <span>
                        {osName(device.os)} · {device.online ? 'Online' : 'Offline'} ·{' '}
                        {device.compatible ? 'Compatible' : 'Unsupported'}
                        {savedIds.has(device.id) ? ' · Saved sign-in' : null}
                      </span>
                    </span>
                    {device.compatible ? <Icon name="caret-right" size={14} /> : null}
                  </RowButton>
                </li>
              ))}
            </ul>
          ) : (
            <p>No matching devices. Try another name or system.</p>
          )}
        </>
      )}
      {saved.value?.length ? (
        <Disclosure label="Saved sign-ins">
          <ul className="coven-screen-list">
            {saved.value.map((record) => (
              <li key={record.id} className="coven-screen-bar">
                <strong>{record.name}</strong>
                <FamButton
                  size="sm"
                  aria-label={`Forget sign-in for ${record.name}`}
                  disabled={changing}
                  onClick={() => void updateLogin(record.id)}
                >
                  Forget
                </FamButton>
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </section>
  );
}

function CloudMachines({
  cloud,
  account,
  choose,
  action,
  perform,
  problem,
  signingIn,
  refreshCloud,
}: Picker) {
  const errorId = useId();
  const configured = cloud.value !== 'unconfigured';
  const machines = account?.machines
    .slice()
    .sort(
      (a, b) =>
        Number(b.status === 'ready') - Number(a.status === 'ready') || a.name.localeCompare(b.name),
    );
  const busy = !!action;
  return (
    <section className="coven-screen-group" aria-label="Cloud machines">
      <div className="coven-screen-bar">
        <h3 tabIndex={-1} data-group="cloud">
          Cloud machines
        </h3>
        {configured ? (
          <FamIconButton
            size="sm"
            icon="arrow-clockwise"
            aria-describedby={cloud.error && !problem && !signingIn ? errorId : undefined}
            label="Refresh cloud machines"
            disabled={busy}
            aria-disabled={cloud.refreshing || undefined}
            aria-busy={cloud.refreshing || undefined}
            onClick={() => {
              if (!cloud.refreshing) refreshCloud();
            }}
          />
        ) : null}
      </div>
      {!configured ? (
        <p>
          Cloud sign-in isn’t configured in this build. You can still choose My devices or Add a
          connection.
        </p>
      ) : signingIn ? (
        <>
          <output>
            Finish signing in with WorkOS in your browser. Return here to choose a desktop.
          </output>
          <FamButton size="sm" onClick={() => void perform('cancel')}>
            Cancel sign-in
          </FamButton>
        </>
      ) : (
        <>
          {problem ? (
            <p role="alert">{problem}</p>
          ) : cloud.error ? (
            <DirectoryAlert id={errorId} list="Cloud machines" message={cloud.error} />
          ) : null}
          {account ? (
            <>
              <div className="coven-screen-account" aria-live="polite" aria-atomic="true">
                <strong>{account.email}</strong>
                <Chip>{account.subscribed ? 'Subscribed' : 'Subscription required'}</Chip>
              </div>
              {account.subscribed ? (
                machines?.length ? (
                  <ul className="fr-card coven-screen-list">
                    {machines.map((machine) => (
                      <li key={machine.id}>
                        <RowButton
                          className="coven-screen-item"
                          data-ready={machine.status === 'ready'}
                          disabled={machine.status !== 'ready' || busy}
                          onClick={() =>
                            choose({ kind: 'cloud', machine, accountId: account.accountId })
                          }
                        >
                          <Icon name="monitor" size={17} />
                          <span>
                            <strong>{machine.name}</strong>
                            <span>
                              {machine.status === 'ready'
                                ? 'Ready · Opens in view only'
                                : machineStatus(machine)}
                            </span>
                          </span>
                          {machine.status === 'ready' ? (
                            <Icon name="caret-right" size={14} />
                          ) : null}
                        </RowButton>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>
                    No cloud machines are assigned to this account. Switch accounts or ask your
                    operator for a desktop.
                  </p>
                )
              ) : (
                <p>
                  Use the account with your subscription or manage it in your browser. Personal
                  devices need no subscription.
                </p>
              )}
              <FamButton
                size="sm"
                variant={account.subscribed ? 'secondary' : 'primary'}
                disabled={busy}
                onClick={() => void perform('manage')}
              >
                Manage subscription
              </FamButton>
            </>
          ) : action === 'signOut' || action === 'cancel' ? (
            <output>{action === 'signOut' ? 'Signing out…' : 'Cancelling sign-in…'}</output>
          ) : !cloud.error && cloud.value === undefined ? (
            <output>Checking your account…</output>
          ) : (
            <>
              {!cloud.error ? (
                <p>
                  Use the account with your subscription to find your desktop. No sign-in needed for
                  personal devices.
                </p>
              ) : null}
              <FamButton
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() => void perform('signIn')}
              >
                Sign in with WorkOS
              </FamButton>
            </>
          )}
          {account || cloud.error ? (
            <div className="coven-screen-bar coven-screen-account-actions">
              <FamButton
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void perform('switch')}
              >
                Switch account
              </FamButton>
              <FamButton
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void perform('signOut')}
              >
                Sign out
              </FamButton>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

export function machineStatus(machine: CloudMachine) {
  return {
    sleeping: 'Sleeping · Ask your operator to start it',
    starting: 'Starting · Refresh in a moment',
    ready: 'Ready',
    headless: 'No display · Ask your operator for a desktop',
    unavailable: 'Unavailable · Refresh or contact your operator',
  }[machine.status];
}

export function ScreenPicker(props: Picker) {
  return (
    <>
      {props.notice ? <p role="alert">{props.notice}</p> : null}
      <Devices {...props} />
      <CloudMachines {...props} />
    </>
  );
}
