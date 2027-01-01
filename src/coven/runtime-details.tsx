import { invoke } from '@tauri-apps/api/core';
import { useLayoutEffect, useRef, useState } from 'react';
import { FamButton } from '../design/familiars-ui';
import { canUseTauriCommands } from '../lib/desktop-host';
import { CopyButton } from './copy-button';
import './runtime-details.css';

type Details = {
  path: string | null;
  support: {
    chat: string;
    os: string;
    arch: string;
    cli: string | null;
    source: 'managed' | 'external' | 'npm' | 'none';
    state: 'qualified' | 'slow' | 'unverified' | 'missing';
    recommended: string;
    wardAudit: string;
    daemonCheck: 'clear' | 'blocked';
    matchesLaunchPath: boolean | null;
  };
};

/**
 * Which Coven Chat found, on request. With a label it's a row in Settings;
 * without one it's just the button, for setup, which has said why already.
 */
export function RuntimeDetails({ label, hint }: Readonly<{ label?: string; hint?: string }>) {
  const [details, setDetails] = useState<Details | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const start = useRef<{ focus: Element | null; top: number } | null>(null);
  useLayoutEffect(() => {
    const panel = button.current?.closest('.coven-settings-scroll');
    if (!panel) return;
    if (busy) {
      start.current = { focus: document.activeElement, top: panel.scrollTop };
      return;
    }
    // Reveal daemon advice below the selected version only if the reader stayed here.
    const origin = start.current;
    start.current = null;
    if (
      details?.support.daemonCheck === 'blocked' &&
      origin?.focus === document.activeElement &&
      origin.top === panel.scrollTop
    ) {
      result.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [busy, details]);
  if (!canUseTauriCommands()) return null;
  async function check() {
    // Leave the button focusable for retry while rejecting repeated activations.
    if (busy) return;
    setBusy(true);
    setFailed(false);
    setDetails(null);
    try {
      const result = await invoke<Details>('setup_check', { diagnosticsOnly: true });
      if (!result?.support?.state) throw new Error();
      setDetails(result);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const info = details?.support;
  return (
    <div className={label ? 'coven-settings-row' : 'coven-runtime'} aria-live="polite">
      {label ? (
        <div className="fr-row-copy">
          <p className="coven-settings-row-label">{label}</p>
          {hint ? <p className="coven-settings-row-hint">{hint}</p> : null}
        </div>
      ) : null}
      <FamButton
        ref={button}
        busy={busy}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        onClick={() => void check()}
      >
        {busy ? 'Checking Coven…' : 'Check Coven version'}
      </FamButton>
      {failed ? (
        <div className="coven-runtime-found">
          <p className="coven-runtime-failed">Chat could not check Coven. Try again.</p>
        </div>
      ) : null}
      {info ? (
        <div className="coven-runtime-found" ref={result}>
          <p>
            {info.state === 'qualified'
              ? `Chat selected ${info.cli} (${info.source}).`
              : info.state === 'missing'
                ? 'No Coven installation found.'
                : info.state === 'slow'
                  ? "Coven didn't answer in time. Wait a moment, then try again."
                  : `Chat could not verify ${info.cli ?? 'this installation'}. Recommended version: ${info.recommended}.`}
          </p>
          {details.path ? (
            <p>
              <code>{details.path}</code>
            </p>
          ) : null}
          {info.daemonCheck === 'blocked' ? (
            <p>Check the running Coven daemon before continuing.</p>
          ) : null}
          {info.matchesLaunchPath === false ? (
            <p>
              Chat found a different copy on its launch PATH. Your terminal may use another version.
            </p>
          ) : null}
          <p className="coven-runtime-copy">
            Copy version details without local paths.{' '}
            <CopyButton label="Copy Coven version details" text={JSON.stringify(info)} />
          </p>
        </div>
      ) : null}
    </div>
  );
}
