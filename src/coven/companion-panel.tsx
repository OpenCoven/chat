import { useCallback, useEffect, useRef, useState } from 'react';
import { TextInput } from '../design/controls';
import { Dialog, DialogBody, DialogFooter, DialogHeader } from '../design/dialog';
import { Disclosure, FamButton } from '../design/familiars-ui';
import { Notice, StatusPill } from '../design/inspector';
import {
  type Companion,
  type CompanionNetwork,
  type CompanionStatus,
  defaultCompanion,
} from '../lib/companion';
import { CopyButton } from './copy-button';
import './companion-panel.css';

export function CompanionPanel({ client = defaultCompanion }: { client?: Companion }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <>
      <FamButton ref={opener} onClick={() => setOpen(true)}>
        iPhone companion
      </FamButton>
      {open && (
        <CompanionDialog
          client={client}
          close={() => {
            setOpen(false);
            opener.current?.focus();
          }}
        />
      )}
    </>
  );
}

function CompanionDialog({ client, close }: { client: Companion; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const reading = useRef(false);
  const operation = useRef(0);
  const mutating = useRef(false);
  const [status, setStatus] = useState<CompanionStatus>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [qr, setQr] = useState('');
  const [confirmForget, setConfirmForget] = useState(false);
  const forget = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  // The question takes the actions' place, so focus goes to its safe answer,
  // there again if forgetting fails, and back once it's answered.
  useEffect(() => {
    if (busy || (!confirmForget && !asked.current)) return;
    asked.current = confirmForget;
    (confirmForget ? keep : forget).current?.focus();
  }, [busy, confirmForget]);
  // Poll only when the previous read has settled. A mutation or effect cleanup
  // invalidates the read, including the initial check during Strict Mode replay.
  const refresh = useCallback(
    async (foreground: boolean) => {
      if (mutating.current || (!foreground && reading.current)) return;
      const expected = ++operation.current;
      reading.current = true;
      if (foreground) setBusy(true);
      try {
        const value = await client.status();
        if (expected === operation.current) {
          // Check again goes away with its warning; keep focus in the dialog.
          if (document.activeElement === again.current) closeButton.current?.focus();
          setStatus(value);
          setReadError('');
        }
      } catch (reason) {
        if (expected === operation.current)
          setReadError(message(reason) || 'The status check failed.');
      } finally {
        if (expected === operation.current) {
          reading.current = false;
          if (foreground) setBusy(false);
        }
      }
    },
    [client],
  );
  useEffect(() => {
    dialog.current?.showModal?.();
    void refresh(true);
    const timer = setInterval(() => void refresh(false), 5000);
    return () => {
      operation.current += 1;
      reading.current = false;
      mutating.current = false;
      clearInterval(timer);
    };
  }, [refresh]);
  // Keep Turn off available for a previously enabled companion. Never present
  // a stale pairing code or offer to turn the listener on from a failed read.
  const currentStatus = readError ? undefined : status;
  // During automatic startup, enabled can mean a request still waiting for a listener.
  const link = currentStatus?.enabled ? currentStatus.pairingLink : undefined;
  const warning = [...new Set([error, currentStatus?.error])].filter(Boolean).join(' ');
  const tailscale = currentStatus?.network === 'tailscale';
  useEffect(() => {
    let current = true;
    setQr('');
    if (link)
      void import('qrcode')
        .then(({ default: QRCode }) =>
          QRCode.toString(link, { type: 'svg', width: 280, margin: 4, errorCorrectionLevel: 'M' }),
        )
        .then((value) => {
          if (current) setQr(`data:image/svg+xml,${encodeURIComponent(value)}`);
        })
        .catch(() => {
          if (current) setError('The QR code could not be drawn. Copy the pairing link instead.');
        });
    return () => {
      current = false;
    };
  }, [link]);
  async function change(
    action:
      | 'enable'
      | 'disable'
      | 'forget'
      | { network: CompanionNetwork }
      | { restoreOnLaunch: boolean },
  ) {
    const expected = ++operation.current;
    reading.current = false;
    mutating.current = true;
    setBusy(true);
    setError('');
    try {
      const value =
        typeof action === 'string'
          ? await client[action]()
          : 'network' in action
            ? await client.setNetwork(action.network)
            : await client.enable(action.restoreOnLaunch);
      if (expected === operation.current) {
        setStatus(value);
        setReadError('');
        // Native actions can return an error alongside a fresh listener status.
        // Once a network is saved, the monitor can recover its listener on its own.
        const networkSaved =
          typeof action === 'object' && 'network' in action && action.network === value.network;
        if (value.error && !networkSaved) setError(value.error);
        setConfirmForget(false);
      }
    } catch (reason) {
      if (expected === operation.current) setError(message(reason));
    } finally {
      if (expected === operation.current) {
        mutating.current = false;
        setBusy(false);
      }
    }
  }
  function dismiss() {
    // Settings is inert until the nested dialog leaves the top layer.
    dialog.current?.close?.();
    close();
  }
  return (
    <Dialog
      ref={dialog}
      className="coven-companion-dialog"
      aria-labelledby="companion-title"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <DialogHeader
        title="iPhone companion"
        titleId="companion-title"
        description="Chat with your familiars from your iPhone. Keep this Mac awake with Chat running, on the same local network or tailnet."
        closeLabel="Close companion"
        closeRef={closeButton}
        onClose={dismiss}
      />
      <DialogBody>
        {(currentStatus?.tailscaleAvailable || tailscale) && (
          <fieldset className="coven-companion-network" disabled={busy}>
            <legend>Connect over</legend>
            <label>
              <input
                type="radio"
                name="companion-network"
                checked={tailscale === false}
                onChange={() => void change({ network: 'lan' })}
              />
              Local network
            </label>
            <label>
              <input
                type="radio"
                name="companion-network"
                checked={tailscale}
                onChange={() => void change({ network: 'tailscale' })}
              />
              Tailscale
            </label>
            <p className="coven-companion-note">
              {tailscale
                ? 'Works anywhere your iPhone is signed in to the same tailnet. Phones paired on the local network need a new code.'
                : 'Choose Tailscale to reach this Mac away from home. Your iPhone needs the Tailscale app on the same tailnet.'}
            </p>
          </fieldset>
        )}
        {currentStatus?.enabled && (
          <label>
            <input
              type="checkbox"
              disabled={busy || !link}
              checked={currentStatus.restoreOnLaunch ?? false}
              onChange={(event) => void change({ restoreOnLaunch: event.target.checked })}
            />
            Start the companion when Chat opens
          </label>
        )}
        <output>
          <StatusPill tone={!busy && link ? 'active' : 'neutral'}>
            {busy
              ? 'Checking companion…'
              : !currentStatus
                ? 'Companion unavailable'
                : link
                  ? 'Companion is on'
                  : currentStatus.enabled
                    ? 'Waiting for companion'
                    : 'Companion is off'}
          </StatusPill>
          {!busy && currentStatus?.restoreOnLaunch && !currentStatus.enabled && (
            <span className="coven-companion-note"> Automatic startup is still enabled.</span>
          )}
        </output>
        {readError && (
          <Notice
            tone="danger"
            title="Chat couldn't check the companion"
            alert
            action={
              <FamButton
                ref={again}
                aria-disabled={busy || undefined}
                aria-busy={busy || undefined}
                onClick={() => {
                  if (!busy) void refresh(true);
                }}
              >
                Check again
              </FamButton>
            }
          >
            {readError}
          </Notice>
        )}
        {warning && (
          <Notice tone="danger" title="The companion needs attention" alert>
            {warning}
          </Notice>
        )}
        {link && (
          <div className="coven-companion-pairing">
            {/* The code keeps its own white ground in both schemes, or phones can't read it. */}
            <div className="coven-companion-code">
              {qr && <img src={qr} width={280} height={280} alt="Scan with Chat on your iPhone" />}
            </div>
            <div className="coven-companion-steps">
              <p>
                In Chat on iPhone, choose <strong>Pair with your Mac</strong> and scan this code, or
                paste the link.
              </p>
              <div className="fr-field">
                <label className="fr-field-label" htmlFor="companion-link">
                  Private pairing link
                </label>
                <div className="coven-companion-link">
                  <TextInput id="companion-link" mono value={link} readOnly spellCheck={false} />
                  <CopyButton text={link} label="Copy pairing link" />
                </div>
              </div>
              <p className="coven-companion-note">
                This link lets your phone read conversations and start full-access runs on this
                computer. Share it only with your own phone.
              </p>
              <Disclosure label="My iPhone can’t connect">
                <p>
                  {tailscale
                    ? 'Connect both devices to the same tailnet and check that Tailscale is active.'
                    : 'Connect both devices to the same Wi-Fi. If macOS asks, allow incoming connections for Coven Chat. On the iPhone, check Chat’s Local Network access in Settings.'}
                </p>
                <p>
                  After switching networks, forget the old pairing on your iPhone and scan the new
                  code. Save your drafts first.
                </p>
              </Disclosure>
            </div>
          </div>
        )}
      </DialogBody>
      {confirmForget ? (
        <DialogFooter
          divided
          className="coven-companion-confirm"
          note={
            <span id="companion-forget">
              Forget all paired phones? They will need a new pairing code to connect again.
            </span>
          }
        >
          <FamButton
            ref={keep}
            variant="ghost"
            aria-describedby="companion-forget"
            disabled={busy}
            onClick={() => setConfirmForget(false)}
          >
            Cancel
          </FamButton>
          <FamButton variant="danger" disabled={busy} onClick={() => void change('forget')}>
            Forget all phones
          </FamButton>
        </DialogFooter>
      ) : status ? (
        <DialogFooter divided>
          <FamButton
            ref={forget}
            variant="ghost"
            disabled={busy}
            onClick={() => setConfirmForget(true)}
          >
            Forget paired phones
          </FamButton>
          <FamButton
            variant={status.enabled ? 'secondary' : 'primary'}
            disabled={busy || (!status.enabled && !!readError)}
            onClick={() => void change(status.enabled ? 'disable' : 'enable')}
          >
            {status.enabled ? 'Turn off' : 'Turn on companion'}
          </FamButton>
        </DialogFooter>
      ) : null}
    </Dialog>
  );
}

function message(reason: unknown): string {
  return (
    reason instanceof Error
      ? reason.message
      : typeof reason === 'string'
        ? reason
        : 'Companion could not be updated.'
  ).slice(0, 2048);
}
