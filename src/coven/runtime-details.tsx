import { invoke } from '@tauri-apps/api/core';
import { useState } from 'react';
import { canUseTauriCommands } from '../lib/desktop-host';
import { CopyButton } from './copy-button';

type Details = {
  path: string | null;
  support: {
    chat: string;
    os: string;
    arch: string;
    cli: string | null;
    source: 'managed' | 'external' | 'npm' | 'none';
    state: 'qualified' | 'unverified' | 'missing';
    recommended: string;
    wardAudit: string;
    daemonCheck: 'clear' | 'blocked';
    matchesLaunchPath: boolean | null;
  };
};

export function RuntimeDetails() {
  const [details, setDetails] = useState<Details | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!canUseTauriCommands()) return null;
  async function check() {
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
    <div aria-live="polite">
      <button
        type="button"
        className="fr-btn fr-btn--secondary coven-settings-button"
        disabled={busy}
        onClick={() => void check()}
      >
        {busy ? 'Checking Coven…' : 'Check Coven version'}
      </button>
      {failed ? <p>Chat could not check Coven. Try again.</p> : null}
      {info ? (
        <>
          <p>
            {info.state === 'qualified'
              ? `Chat selected ${info.cli} (${info.source}).`
              : info.state === 'missing'
                ? 'No Coven installation found.'
                : `Chat could not verify ${info.cli ?? 'this installation'}. Recommended version: ${info.recommended}.`}
          </p>
          {details.path ? (
            <p style={{ overflowWrap: 'anywhere' }}>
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
          <p>
            Copy version details without local paths.{' '}
            <CopyButton label="Copy Coven version details" text={JSON.stringify(info)} />
          </p>
        </>
      ) : null}
    </div>
  );
}
