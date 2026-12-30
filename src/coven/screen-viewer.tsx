import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Disclosure, FamButton, FamIconButton } from '../design/familiars-ui';
import { type ScreenDirectory, screenDirectory } from '../lib/screen-directory';
import type { ScreenChannel, ScreenRelay } from '../lib/screen-relay';
import type RFB from '../vendor/novnc/core/rfb.js';
import type {
  RfbCredentialsRequiredEvent,
  RfbDesktopNameEvent,
  RfbDisconnectEvent,
  RfbSecurityFailureEvent,
} from '../vendor/novnc/core/rfb.js';
import { useScreenCredentials } from './screen-credentials';
import { ScreenDisplay } from './screen-display';
import {
  describe,
  machineStatus,
  ScreenAccountActions,
  ScreenPicker,
  useScreenPicker,
} from './screen-picker';
import './screen-viewer.css';

export type RfbClass = typeof RFB;
/** Loads the VNC client class; tests substitute a fake. */
export type LoadRfb = () => Promise<RfbClass>;

const loadRfbClass: LoadRfb = async () => {
  // noVNC's default failure logger includes text supplied by the remote server.
  const log = await import('../vendor/novnc/core/util/logging.js');
  log.initLogging('none');
  return (await import('../vendor/novnc/core/rfb.js')).default;
};

type Phase =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'connecting' }>
  | Readonly<{ kind: 'connected'; name: string }>
  | Readonly<{ kind: 'ended'; reason: string }>;

export type ScreenViewerProps = Readonly<{
  relay?: ScreenRelay | undefined;
  familiarName?: string | undefined;
  onClose: () => void;
  loadRfb?: LoadRfb;
  directory?: ScreenDirectory;
  visible?: boolean;
}>;

/** What the reader is told when a connection ends. */
export function endedText(code: number, reason: string, hostError: string): string {
  if (hostError) return hostError;
  if (reason) return 'The screen connection ended.';
  if (code === 1000) return 'Disconnected.';
  return 'The screen connection ended.';
}

/** A `vnc://` address: a Mac on the tailnet, which signs in with a user name too. */
export function isDirectAddress(address: string): boolean {
  return /^\s*vnc:\/\//i.test(address);
}

// Apple Remote Desktop uses two 64-byte fields with NUL terminators.
// Match the native keyring and Coven Remote before noVNC truncates either.
function macFieldError(username: string, password: string) {
  for (const [field, value] of [
    ['user name', username],
    ['password', password],
  ] as const) {
    if (value.includes('\0')) return `Remove the null character from the Mac ${field}.`;
    if (new TextEncoder().encode(value).length > 63)
      return `The Mac ${field} exceeds the 63 bytes Screen Sharing accepts. Accented letters can take more than one byte.`;
  }
  return '';
}

type Credentials = { username?: string; password?: string };

/**
 * The credentials noVNC asked for, when every one is already filled in, or
 * null when the reader still has to supply some.
 */
export function answerFor(
  types: readonly string[],
  username: string,
  password: string,
): Credentials | null {
  const answer: Credentials = {};
  for (const type of types) {
    if (type === 'username' && username) answer.username = username;
    else if (type === 'password' && password) answer.password = password;
    else return null;
  }
  return answer;
}

export function ScreenViewer(props: ScreenViewerProps) {
  const { directory = screenDirectory, visible = true } = props;
  const picker = useScreenPicker(directory, visible);
  const destination = picker.destination;
  const key =
    destination?.kind === 'device'
      ? `peer:${destination.device.id}`
      : destination?.kind === 'cloud'
        ? `cloud:${destination.machine.id}`
        : `manual:${picker.manualSession}`;
  // Replacing a destination unmounts its entire connection, including pending
  // sign-ins, the manual address, credential fields and stale event handlers.
  return <ScreenSession key={key} {...props} picker={picker} />;
}

/**
 * A VNC screen inside the chat window. The connection itself belongs to the
 * desktop host; this component decides what the reader sees about it and
 * keeps manual credentials in memory. Only opted-in device credentials may
 * be saved to the native password store after a successful connection.
 *
 * The client class is loaded before the channel opens, and the client is
 * built in the same tick as the channel, so no byte the server sends can
 * arrive before the client is listening.
 */
function ScreenSession({
  relay,
  familiarName,
  onClose,
  loadRfb = loadRfbClass,
  visible = true,
  directory = screenDirectory,
  picker,
}: ScreenViewerProps & { picker: ReturnType<typeof useScreenPicker> }) {
  const destination = picker.destination;
  const device = destination?.kind === 'device' ? destination.device : undefined;
  const machine = destination?.kind === 'cloud' ? destination.machine : undefined;
  const title = device?.name ?? machine?.name;
  const saved = !!device && !!picker.saved.value?.some((record) => record.id === device.id);
  const credentials = useScreenCredentials(saved);
  const { username, password, setUsername, setPassword } = credentials;
  const [advanced, setAdvanced] = useState(!directory.available);
  const id = useId();
  const [address, setAddress] = useState('');
  const releaseInput = useRef(() => {});
  const layout = useRef({ expanded: false, fit: true });
  const [requestingControl, setRequestingControl] = useState(false);
  const [viewOnly, setViewOnly] = useState(true);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  // The credential types the server is waiting for, while the reader is asked.
  const [asked, setAsked] = useState<readonly string[] | null>(null);
  const [awaitingConsent, setAwaitingConsent] = useState(false);
  const direct = !!device || isDirectAddress(address);
  const [target] = useState(() => document.createElement('div'));
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  const returnFocus = picker.returnFocus;
  const fieldError = direct && !credentials.useSaved ? macFieldError(username, password) : '';
  const invalidChallenge = !!fieldError || (direct && (!username.trim() || !password));
  const canConnect =
    !fieldError &&
    relay?.available &&
    !(device && picker.changing) &&
    (device
      ? device.online && (credentials.useSaved || (!!username.trim() && !!password))
      : machine
        ? machine.status === 'ready'
        : !!address.trim());
  const rfbRef = useRef<RFB | null>(null);
  const channelRef = useRef<ScreenChannel | null>(null);
  const generation = useRef(0);

  // noVNC retains each credentials object by reference. Drop the fields
  // after authentication even when the viewer remains open for hours.
  const answers = useRef<Credentials[]>([]);
  const clearAnswers = useCallback(() => {
    for (const item of answers.current.splice(0)) {
      item.username = '';
      item.password = '';
    }
  }, []);
  const teardown = useCallback(() => {
    clearAnswers();
    generation.current += 1;
    releaseInput.current();
    rfbRef.current?.disconnect();
    rfbRef.current = null;
    channelRef.current?.close();
    channelRef.current = null;
    setAsked(null);
    setAwaitingConsent(false);
    setViewOnly(true);
  }, [clearAnswers]);

  useLayoutEffect(() => teardown, [teardown]);
  const { chooseManual } = credentials;
  useLayoutEffect(() => {
    // A manually entered name or address can move to a different peer.
    if (phase.kind === 'ended' && direct && !destination) chooseManual(true);
  }, [phase.kind, direct, destination, chooseManual]);
  useLayoutEffect(() => {
    if (returnFocus.current) {
      panel.current?.querySelector<HTMLElement>(`[data-group="${returnFocus.current}"]`)?.focus();
      returnFocus.current = null;
    } else if (title) heading.current?.focus();
  }, [title, returnFocus]);
  useLayoutEffect(() => {
    if (!visible || document.activeElement !== document.body) return;
    if (asked)
      panel.current?.querySelector<HTMLInputElement>('.coven-screen-password input')?.focus();
    else if (phase.kind === 'connected')
      panel.current
        ?.querySelector<HTMLElement>(
          '.coven-screen-toggle input:enabled, [data-screen-permission], .coven-screen-tools button:enabled',
        )
        ?.focus();
    else if (phase.kind === 'ended') {
      const retry =
        panel.current?.querySelector<HTMLElement>('button[type="submit"]:enabled') ??
        panel.current?.querySelector<HTMLElement>(
          '.coven-screen-input:enabled, .coven-screen-status',
        );
      retry?.focus();
    }
  }, [phase.kind, asked, visible]);

  const unavailable = (!!device && !device.online) || (!!machine && machine.status !== 'ready');
  useLayoutEffect(() => {
    if (!unavailable || (phase.kind !== 'connecting' && phase.kind !== 'connected')) return;
    teardown();
    setPhase({
      kind: 'ended',
      reason: 'Disconnected. Refresh when the machine is ready, then reconnect.',
    });
  }, [unavailable, phase.kind, teardown]);

  // The host bounds socket setup. Also bound the rest of the noVNC handshake,
  // including a server that stalls after asking for credentials. Pause for input.
  useEffect(() => {
    if (phase.kind !== 'connecting' || asked || awaitingConsent) return;
    const attempt = generation.current;
    const timer = window.setTimeout(() => {
      if (generation.current !== attempt) return;
      teardown();
      setPhase({ kind: 'ended', reason: 'The screen server did not finish connecting in time.' });
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [phase.kind, asked, awaitingConsent, teardown]);

  async function connect(event?: FormEvent, control = false) {
    event?.preventDefault();
    const changing = !event && machine && phase.kind === 'connected';
    if (
      !canConnect ||
      !relay ||
      phase.kind === 'connecting' ||
      (phase.kind === 'connected' && !changing)
    )
      return;
    if (!changing) layout.current = { expanded: false, fit: true };
    setRequestingControl(control);
    if (!destination && /^\s*(?:peer|cloud):/i.test(address)) {
      setPhase({
        kind: 'ended',
        reason: 'Choose a machine from the list, or enter a VNC or WebSocket address.',
      });
      return;
    }
    teardown();
    const attempt = generation.current;
    const live = () => attempt === generation.current;
    setPhase({ kind: 'connecting' });
    let Rfb: RfbClass;
    try {
      Rfb = await loadRfb();
    } catch {
      if (live())
        setPhase({
          kind: 'ended',
          reason: 'Could not load the screen viewer. Reopen Screen and try again.',
        });
      return;
    }
    if (!live()) return;
    let channel: ScreenChannel;
    let rfb: RFB;
    try {
      channel = relay.open(
        device
          ? `peer:${device.id}`
          : machine
            ? `cloud:${control ? 'control:' : ''}${machine.id}`
            : address,
      );
    } catch (failure) {
      setPhase({ kind: 'ended', reason: describe(failure) });
      return;
    }
    try {
      const credentials: Credentials = {
        ...(direct && username ? { username } : {}),
        ...(password ? { password } : {}),
      };
      answers.current.push(credentials);
      rfb = new Rfb(target, channel, {
        shared: true,
        ...(credentials.username || credentials.password ? { credentials } : {}),
      });
    } catch {
      clearAnswers();
      channel.close();
      setPhase({
        kind: 'ended',
        reason: 'Could not start the screen viewer. Reconnect to try again.',
      });
      return;
    }
    channelRef.current = channel;
    rfbRef.current = rfb;
    rfb.viewOnly = true;
    rfb.scaleViewport = true;
    rfb.background = 'transparent';
    function reject(reason: string) {
      if (!live()) return;
      teardown();
      setPhase({ kind: 'ended', reason });
    }
    function send(answer: Credentials) {
      try {
        answers.current.push(answer);
        rfb.sendCredentials(answer);
      } catch {
        reject('Could not send the sign-in. Reconnect to try again.');
      }
    }
    let connected = false;
    let loadingSecret = false;
    async function answerSaved(id: string, relayId: string) {
      if (loadingSecret) return;
      loadingSecret = true;
      // The native host may wait for a person to approve the saved sign-in.
      setAwaitingConsent(true);
      try {
        const value = await directory.credentials(id, 'load', undefined, relayId);
        if (!live() || connected || channel.relayId !== relayId) return;
        if (!value) {
          credentials.chooseManual(true);
          reject('The saved sign-in is missing. Enter the Mac user name and password.');
          void picker.saved.refresh();
          return;
        }
        send({ ...value });
      } catch (failure) {
        if (!live()) return;
        credentials.chooseManual(true);
        reject(describe(failure));
      } finally {
        if (live()) setAwaitingConsent(false);
      }
    }
    // noVNC names the desktop while it reads ServerInit, before it reports the
    // connection, so the name is kept here until `connect` can show it. It
    // belongs to this attempt alone: the next connect starts without one. A
    // manual server with no name falls back to the familiar. A selected
    // machine always keeps its trusted name from the directory.
    let desktopName = '';
    const shownName = () => desktopName || (title ?? familiarName ?? 'screen');
    rfb.addEventListener(
      'connect',
      () => {
        if (!live() || connected) return;
        connected = true;
        setViewOnly(!control);
        clearAnswers();
        setPhase({ kind: 'connected', name: shownName() });
        if (device && credentials.remember && !credentials.useSaved && channel.relayId) {
          credentials.setRemember(false);
          void picker
            .updateLogin(device.id, { username, password, relayId: channel.relayId })
            .then((ok) => {
              if (ok && live()) credentials.chooseManual(false);
            });
        }
      },
      { once: true },
    );
    rfb.addEventListener('desktopname', (event) => {
      if (!live()) return;
      const label = (event as RfbDesktopNameEvent).detail.name;
      if (
        destination ||
        label.length > 128 ||
        /[\p{Cc}\p{Bidi_Control}]/u.test(label) ||
        label.includes('://')
      )
        return;
      desktopName = label;
      const name = shownName();
      setPhase((current) => (current.kind === 'connected' ? { ...current, name } : current));
    });
    rfb.addEventListener('credentialsrequired', (event) => {
      const { types } = (event as RfbCredentialsRequiredEvent).detail;
      if (!live()) return;
      if (machine) {
        reject(
          'This cloud machine requested an unexpected sign-in. Refresh your cloud machines and try again.',
        );
        return;
      }
      if (connected) {
        reject('The screen server requested another sign-in. Reconnect to try again.');
        return;
      }
      if (device) {
        if (types.length !== 2 || !types.includes('username') || !types.includes('password')) {
          reject('This Mac did not request Screen Sharing sign-in. Check its sharing settings.');
          return;
        }
        if (credentials.useSaved) {
          if (!channel.relayId)
            reject('Chat could not verify this connection. Reconnect to try again.');
          else void answerSaved(device.id, channel.relayId);
          return;
        }
      }
      const answer = answerFor(types, direct ? username : '', password);
      if (answer) {
        send(answer);
        return;
      }
      setAsked(types);
    });
    rfb.addEventListener('securityfailure', (event) => {
      if (!live()) return;
      if (direct) {
        // Keep the keyring record until explicitly forgotten. Do not keep
        // retrying a rejected saved password or echo arbitrary server text.
        if (credentials.useSaved) credentials.chooseManual(true);
        else setPassword('');
        const { status } = (event as RfbSecurityFailureEvent).detail;
        reject(
          status === 2
            ? 'Too many attempts. Wait before signing in again. Check Screen Sharing access on the Mac.'
            : 'The Mac refused the sign-in. Use its local account name and login password. On that Mac, check System Settings → General → Sharing → Screen Sharing → Allow access for.',
        );
        return;
      }
      reject(
        machine
          ? 'The cloud machine refused the connection. Refresh your cloud machines and try again.'
          : 'The screen server refused the sign-in. Check your credentials and try again.',
      );
    });
    rfb.addEventListener('disconnect', (event) => {
      const { clean } = (event as RfbDisconnectEvent).detail;
      if (!live()) return;
      rfbRef.current = null;
      teardown();
      setPhase((current) =>
        current.kind === 'ended'
          ? current
          : {
              kind: 'ended',
              reason: clean ? 'Disconnected.' : channel.lastError || 'The screen connection ended.',
            },
      );
    });
  }

  function submitCredentials(event: FormEvent) {
    event.preventDefault();
    if (invalidChallenge) return;
    const answer: Credentials = asked?.includes('username') ? { username, password } : { password };
    try {
      answers.current.push(answer);
      rfbRef.current?.sendCredentials(answer);
      setAsked(null);
    } catch {
      teardown();
      setPhase({ kind: 'ended', reason: 'Could not send the sign-in. Reconnect to try again.' });
    }
  }

  function disconnect() {
    teardown();
    setPhase({ kind: 'ended', reason: 'Disconnected.' });
  }

  const busy = phase.kind === 'connecting' || phase.kind === 'connected';
  const status =
    phase.kind === 'idle'
      ? relay?.available
        ? 'Not connected.'
        : 'Screen viewing needs the desktop app.'
      : phase.kind === 'connecting'
        ? awaitingConsent
          ? 'Approve the saved sign-in on this computer.'
          : machine
            ? requestingControl
              ? 'Requesting control…'
              : 'Checking access and connecting to the desktop…'
            : 'Connecting…'
        : phase.kind === 'connected'
          ? `Connected to ${phase.name}${viewOnly ? ' · view only' : ' · control on'}`
          : phase.reason;

  const fields = (
    <form className="coven-screen-form" onSubmit={connect} hidden={busy}>
      {!destination ? (
        <>
          <p>Use a Mac’s Tailscale address or a WebSocket bridge.</p>
          <label htmlFor={`${id}-address`} className="coven-screen-label">
            Screen address
          </label>
          <input
            id={`${id}-address`}
            className="coven-screen-input"
            // Plain text, not type="url": WebKit's own check answers a bare host
            // with a generic "Enter a URL" and never submits, so the host's
            // explanation that only ws:// and wss:// work could not show.
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="vnc://mac.your-tailnet.ts.net or wss://…"
            value={address}
            disabled={busy || !relay?.available}
            onChange={(event) => {
              setPhase({ kind: 'idle' });
              setUsername('');
              setPassword('');
              setAddress(event.target.value);
            }}
          />
        </>
      ) : null}
      {saved ? (
        <label className="coven-screen-toggle">
          <input
            type="checkbox"
            disabled={busy || picker.changing}
            checked={credentials.useSaved}
            onChange={(event) => credentials.chooseManual(!event.target.checked)}
          />
          Use saved sign-in
        </label>
      ) : null}
      {!machine && !credentials.useSaved ? (
        <>
          {direct ? (
            <>
              <p>Use the account name and login password for the destination Mac.</p>
              <label htmlFor={`${id}-username`} className="coven-screen-label">
                User name
              </label>
              <input
                id={`${id}-username`}
                className="coven-screen-input"
                type="text"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="Mac account"
                value={username}
                disabled={busy || !relay?.available || (!!device && picker.changing)}
                onChange={(event) => setUsername(event.target.value)}
              />
            </>
          ) : null}
          <label htmlFor={`${id}-password`} className="coven-screen-label">
            Password
          </label>
          <input
            id={`${id}-password`}
            className="coven-screen-input coven-screen-input--password"
            type="password"
            autoComplete="off"
            placeholder={device ? 'Mac password' : 'if required'}
            value={password}
            disabled={busy || !relay?.available || (!!device && picker.changing)}
            onChange={(event) => setPassword(event.target.value)}
          />
        </>
      ) : null}
      {fieldError && !busy ? <p role="alert">{fieldError}</p> : null}
      {device && !credentials.useSaved ? (
        <label className="coven-screen-toggle">
          <input
            type="checkbox"
            checked={credentials.remember}
            disabled={busy || picker.changing}
            onChange={(event) => credentials.setRemember(event.target.checked)}
          />
          {saved ? 'Update saved sign-in' : 'Save sign-in on this computer'}
        </label>
      ) : null}
      {!busy ? (
        <FamButton
          size="sm"
          variant="primary"
          fullWidth={!!destination}
          type="submit"
          disabled={!canConnect}
        >
          {destination && phase.kind === 'ended' ? 'Reconnect' : 'Connect'}
        </FamButton>
      ) : null}
    </form>
  );

  return (
    <section
      ref={panel}
      className="coven-screen"
      aria-label="Screen viewer"
      data-phase={phase.kind}
    >
      <div className="coven-screen-bar">
        {destination && !busy ? (
          <FamIconButton
            icon="caret-left"
            size="sm"
            label="Back to screens"
            onClick={() => picker.choose(null)}
          />
        ) : null}
        <h3 ref={heading} tabIndex={-1}>
          {title ?? (busy ? 'Manual connection' : 'Remote screen')}
        </h3>
        {machine && !busy ? (
          <FamIconButton
            icon="arrow-clockwise"
            size="sm"
            label="Refresh"
            disabled={picker.cloud.refreshing}
            onClick={picker.refreshCloud}
          />
        ) : null}
        <FamIconButton
          icon="x"
          label="Close screen"
          size="sm"
          onClick={() => {
            teardown();
            onClose();
          }}
        />
      </div>
      {device && !busy ? (
        <p>
          {device.online
            ? 'Turn on Screen Sharing on this Mac, then use your Mac account.'
            : 'Offline. Connect this Mac to Tailscale to view its screen.'}
        </p>
      ) : null}
      {machine && !busy ? (
        <>
          <div className="coven-screen-account">
            <strong>{picker.account?.email}</strong>
            {machine.status !== 'ready' || phase.kind !== 'ended' ? (
              <span>{machineStatus(machine)}</span>
            ) : null}
          </div>
          {machine.status === 'ready' && phase.kind === 'ended' ? (
            <p>Reconnect checks access again and starts in view only.</p>
          ) : null}
          {machine.status === 'ready' && phase.kind === 'idle' ? (
            <p>
              {machine.canControl
                ? 'Start in view only. Request control when you need the keyboard or pointer.'
                : 'This desktop is available for viewing only.'}
            </p>
          ) : null}
        </>
      ) : null}
      {device && !busy ? (
        <div className="coven-screen-bar">
          <FamButton
            size="sm"
            variant="ghost"
            leadingIcon="arrow-clockwise"
            disabled={picker.devices.refreshing}
            onClick={() => {
              void picker.devices.refresh();
              void picker.saved.refresh();
            }}
          >
            Refresh
          </FamButton>
          {saved || picker.saved.error ? (
            <FamButton
              size="sm"
              disabled={picker.changing}
              onClick={() =>
                void picker.updateLogin(device.id).then((ok) => {
                  if (ok) credentials.chooseManual(false);
                })
              }
            >
              Forget sign-in
            </FamButton>
          ) : null}
        </div>
      ) : null}
      {!machine && (picker.storeError || picker.saved.error) ? (
        <p role="alert">{picker.storeError || picker.saved.error}</p>
      ) : null}
      {!destination && directory.available && !busy ? <ScreenPicker {...picker} /> : null}
      {phase.kind !== 'idle' || !relay?.available || (!destination && advanced) ? (
        <output className="coven-screen-status" aria-live="polite" tabIndex={-1}>
          {status}
        </output>
      ) : null}
      {!destination && directory.available && !busy ? (
        <Disclosure label="Add a connection" open={advanced} onOpenChange={setAdvanced}>
          {fields}
        </Disclosure>
      ) : (
        fields
      )}
      {phase.kind === 'connecting' ? (
        <FamButton size="sm" onClick={disconnect}>
          Disconnect
        </FamButton>
      ) : null}
      {asked ? (
        <form className="coven-screen-password" onSubmit={submitCredentials}>
          {asked.includes('username') ? (
            <>
              <p id={`${id}-prompt-text`} className="coven-screen-prompt">
                {direct
                  ? 'The Mac asks for a user name and password.'
                  : 'The screen server asks for a user name and password.'}
              </p>
              <input
                className="coven-screen-input"
                type="text"
                aria-label={direct ? 'Mac user name' : 'User name for the screen'}
                aria-describedby={`${id}-prompt-text`}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
              <input
                className="coven-screen-input"
                type="password"
                aria-label={direct ? 'Mac password' : 'Password for the screen'}
                autoComplete="off"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </>
          ) : (
            <>
              <label htmlFor={`${id}-prompt`}>The screen server asks for a password.</label>
              <input
                id={`${id}-prompt`}
                className="coven-screen-input"
                type="password"
                autoComplete="off"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </>
          )}
          {fieldError ? <p role="alert">{fieldError}</p> : null}
          <FamButton size="sm" variant="primary" type="submit" disabled={invalidChallenge}>
            {asked.includes('username') ? 'Sign in' : 'Send password'}
          </FamButton>
        </form>
      ) : null}
      {phase.kind === 'connected' ? (
        <ScreenDisplay
          target={target}
          client={rfbRef}
          name={phase.name}
          viewOnly={viewOnly}
          releaseInput={releaseInput}
          layout={layout}
          cloud={!!machine}
          canControl={machine?.canControl === true}
          setViewOnly={
            machine
              ? (view) => {
                  void connect(undefined, !view);
                }
              : setViewOnly
          }
          disconnect={disconnect}
          visible={visible}
        />
      ) : null}
      {machine && phase.kind === 'connected' ? (
        <ScreenAccountActions
          busy={!!picker.action}
          perform={(action) => {
            teardown();
            void picker.perform(action);
          }}
        />
      ) : null}
    </section>
  );
}
