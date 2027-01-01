import { useId, useSyncExternalStore } from 'react';
import { Disclosure, FamButton } from '../design/familiars-ui';
import { defaultUpdateStore, type UpdateState, type UpdateStore } from '../lib/updater';
import { CopyButton } from './copy-button';

export function useUpdateState(store: UpdateStore = defaultUpdateStore): UpdateState {
  return useSyncExternalStore(store.subscribe, store.state, store.state);
}

/** Whether there is a version to offer. A check that finds none redraws nothing. */
export function useUpdateOffered(store: UpdateStore = defaultUpdateStore): boolean {
  const offered = () => store.state().kind === 'available';
  return useSyncExternalStore(store.subscribe, offered, offered);
}

type Copy = Readonly<{ label: string; hint: string; action: string }>;

function copyFor(state: UpdateState, runActive: boolean): Copy {
  switch (state.kind) {
    case 'idle':
      return {
        label: 'Look for a new version',
        action: 'Check for updates',
        hint: 'Chat checks for a new version when it opens.',
      };
    case 'checking':
      return {
        label: 'Checking for updates…',
        action: 'Checking…',
        hint: 'Asking for the newest release.',
      };
    case 'current':
      return {
        label: 'Up to date',
        action: 'Check again',
        hint: `You have the newest version, ${state.version}.`,
      };
    case 'available':
      return {
        label: `Version ${state.version} is available`,
        action: 'Restart to update',
        hint: runActive
          ? 'Finish or stop the current reply first. Restarting would end it.'
          : `You have ${state.currentVersion}. Chat downloads ${state.version}, checks its signature, and restarts.`,
      };
    case 'installing':
      return {
        label: 'Installing the update',
        action: 'Updating…',
        hint: `Downloading and checking version ${state.version}. Chat restarts when it's done.`,
      };
    case 'failed':
      return {
        label: state.retry === 'install' ? 'The update failed' : "Couldn't check for updates",
        hint: state.message,
        action: state.retry === 'install' ? 'Check again' : 'Try again',
      };
  }
}

/**
 * About › Updates. Nothing installs on its own: a check only reports, and
 * **Restart to update** waits until no reply is running (#356).
 */
export function UpdatesPanel({
  runActive,
  store = defaultUpdateStore,
}: Readonly<{ runActive: boolean; store?: UpdateStore }>) {
  const hintId = useId();
  const state = useUpdateState(store);
  const copy = copyFor(state, runActive);
  const busy = state.kind === 'checking' || state.kind === 'installing';
  return (
    <div className="coven-settings-row" aria-live="polite">
      <div className="fr-row-copy">
        <p className="coven-settings-row-label">{copy.label}</p>
        <div id={hintId} className="coven-settings-row-hint">
          <p>{copy.hint}</p>
          {state.kind === 'failed' && state.retry === 'install' ? (
            <p>Check again, then choose Restart to update if the update is still available.</p>
          ) : null}
        </div>
      </div>
      <div className="coven-updates-actions">
        {state.kind === 'failed' ? (
          <CopyButton text={state.detail} label="Copy update details" />
        ) : null}
        {state.kind === 'available' ? (
          <FamButton
            variant="primary"
            aria-describedby={hintId}
            disabled={runActive}
            onClick={() => void store.install()}
          >
            {copy.action}
          </FamButton>
        ) : (
          <FamButton
            busy={busy}
            aria-describedby={hintId}
            disabled={busy}
            onClick={() => void store.check()}
          >
            {copy.action}
          </FamButton>
        )}
      </div>
      {state.kind === 'available' && state.notes ? (
        <Disclosure className="coven-updates-notes" label="What's new">
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: long notes need a keyboard scroll target in WebKit. */}
          <section className="coven-updates-scroll" aria-label="Release notes" tabIndex={0}>
            <p>{state.notes}</p>
          </section>
        </Disclosure>
      ) : null}
    </div>
  );
}
