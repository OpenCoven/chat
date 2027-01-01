import { invoke } from '@tauri-apps/api/core';
import { useState } from 'react';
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
  if (!canUseTauriCommands()) return null;
  async function check() {
    setBusy(true);
    setFailed(false);
    setDetails(null);
    try {
      const result = await invoke<Details>('setup_check', { diagnosticsOnly: true });
      if (!validDetails(result)) throw new Error();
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
      <FamButton busy={busy} disabled={busy} onClick={() => void check()}>
        {busy ? 'Checking Coven…' : 'Check Coven version'}
      </FamButton>
      {failed ? (
        <div className="coven-runtime-found">
          <p className="coven-runtime-failed">Chat could not check Coven. Try again.</p>
        </div>
      ) : null}
      {info ? (
        <div className="coven-runtime-found">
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
            <p className="coven-runtime-failed">
              Chat could not verify the running Coven daemon. Leave active sessions running. Check
              the daemon’s status and try again.
            </p>
          ) : null}
          {info.matchesLaunchPath === false ? (
            <p>
              Chat found a different copy on its launch PATH. Your terminal may use another version.
            </p>
          ) : null}
          <p className="coven-runtime-copy">
            Copy version details without local paths.{' '}
            <CopyButton
              label="Copy Coven version details"
              text={JSON.stringify(info, reportFields)}
            />
          </p>
        </div>
      ) : null}
    </div>
  );
}

// Copy only the documented scalar fields, even if diagnostics grow local context.
const reportFields: (keyof Details['support'])[] = [
  'state',
  'cli',
  'source',
  'wardAudit',
  'matchesLaunchPath',
  'daemonCheck',
  'chat',
  'os',
  'arch',
  'recommended',
];

// Native diagnostics are JSON at runtime. A partial reply may omit supplemental
// metadata, but selection details must be coherent before rendering or sharing.
function validDetails(result: Details) {
  if (!result?.support || (result.path !== null && typeof result.path !== 'string')) return false;
  const { state, cli, source, recommended, daemonCheck, matchesLaunchPath } = result.support;
  if (!['managed', 'external', 'npm', 'none'].includes(source)) return false;
  if ((state === 'missing') !== (source === 'none')) return false;
  if (cli !== null && (typeof cli !== 'string' || !/^coven [v.0-9]{1,64}$/.test(cli))) return false;
  if (daemonCheck !== undefined && daemonCheck !== 'clear' && daemonCheck !== 'blocked')
    return false;
  if (
    matchesLaunchPath !== undefined &&
    matchesLaunchPath !== null &&
    typeof matchesLaunchPath !== 'boolean'
  )
    return false;
  const { chat, os, arch, wardAudit } = result.support;
  for (const tag of [chat, os, arch, wardAudit, recommended]) {
    if (tag !== undefined && (typeof tag !== 'string' || !/^[a-zA-Z0-9_.+-]+$/.test(tag)))
      return false;
  }
  switch (state) {
    case 'missing':
      return cli === null && result.path === null;
    case 'slow':
      return cli === null;
    case 'qualified':
      return cli !== null;
    case 'unverified':
      return typeof recommended === 'string' && recommended.length > 0;
    default:
      return false;
  }
}
