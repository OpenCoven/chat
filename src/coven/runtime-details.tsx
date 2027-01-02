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

// Match audit_preflight::support_state. A compatible CLI can still find a database problem.
function databaseAdvice(state: string) {
  switch (state) {
    case 'busy':
      return 'Coven was writing to the database. Wait a few seconds, then check again. If this continues, let active work finish first. Support code WARD_BUSY.';
    case 'journal_present':
      return 'Keep the recovery journal with the database. Let active work finish, then check again. If this continues, contact support with code WARD_JOURNAL.';
    case 'snapshot_limit':
      return 'The active database is too large to check. Keep all files together. Finish active work, close other Coven apps and check again. Support code WARD_SNAPSHOT_LIMIT.';
    case 'unverified':
      return 'Chat could not verify the database. Keep your data in place. Check folder access and free space, then try again. Support code WARD_UNVERIFIED.';
    case 'unknown':
      return 'Coven did not recognize the audit database. Keep your data in place and check for updates to Chat and Coven. If this continues, contact support with code WARD_SCHEMA_UNKNOWN.';
    case 'damaged':
      return 'The database appears damaged. Keep the files together and contact support before attempting a repair. Support code WARD_DAMAGED.';
    case 'inconsistent':
      return 'Some records refer to missing audit history. Keep all database files in place and contact support with code WARD_REFERENCES.';
    default:
      return null;
  }
}

// Reveal a new warning under the check unless the reader left while it ran.
// Capture the position after removing any earlier results from the panel.
function useWarningReveal(busy: boolean) {
  const row = useRef<HTMLDivElement>(null);
  const warning = useRef<HTMLParagraphElement>(null);
  const start = useRef<{ focus: Element | null; top: number } | null>(null);
  useLayoutEffect(() => {
    const panel = row.current?.closest('.coven-settings-scroll');
    if (busy) {
      start.current = panel ? { focus: document.activeElement, top: panel.scrollTop } : null;
      return;
    }
    const origin = start.current;
    if (origin && (origin.focus !== document.activeElement || origin.top !== panel?.scrollTop))
      return;
    warning.current?.scrollIntoView?.({ block: 'nearest' });
  }, [busy]);
  return { row, warning };
}

/**
 * Which Coven Chat found, on request. With a label it's a row in Settings;
 * without one it's just the button, for setup, which has said why already.
 */
export function RuntimeDetails({ label, hint }: Readonly<{ label?: string; hint?: string }>) {
  const [details, setDetails] = useState<Details | null>(null);
  const [busy, setBusy] = useState(false);
  const { row, warning } = useWarningReveal(busy);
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
      if (!validDetails(result)) throw new Error();
      setDetails(result);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const info = details?.support;
  const advice = info?.state === 'qualified' ? databaseAdvice(info.wardAudit) : null;
  return (
    <div ref={row} className={label ? 'coven-settings-row' : 'coven-runtime'} aria-live="polite">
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
          <p ref={warning} className="coven-runtime-failed">
            Chat could not check Coven. Try again.
          </p>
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
          {advice ? (
            <p ref={warning} className="coven-runtime-failed">
              {advice}
            </p>
          ) : null}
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
