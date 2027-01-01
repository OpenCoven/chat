import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { Field, TextInput } from '../design/controls';
import { FamButton, FamIconButton, RowButton, ThinkingIndicator } from '../design/familiars-ui';
import { Icon } from '../design/minimal-icons';
import type { MissionScope, Missions, ReadableFolder } from '../lib/missions';

/**
 * Choosing what a mission may read (#967). Coven serves a mission exactly the
 * files and folders it names, so nothing is added here without a press, and
 * the host sends the list unchanged or refuses it.
 */

/** The most items Coven takes in one mission. */
export const SCOPE_LIMIT = 32;

/** A path that wraps after a slash before it breaks inside a name. */
export function PathText({ path }: { path: string }) {
  const parts = path.split('/');
  return (
    <bdi>
      {parts.map((part, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a path's parts keep their order.
        <Fragment key={at}>
          {at < parts.length - 1 ? `${part}/` : part}
          <wbr />
        </Fragment>
      ))}
    </bdi>
  );
}

/** What one item covers, in words. */
export function ScopeText({ scope }: { scope: MissionScope }) {
  return (
    <>
      <code>
        <PathText path={scope.path} />
      </code>
      {scope.recursive ? ' and everything in it' : null}
    </>
  );
}

function message(reason: unknown): string {
  const detail = reason instanceof Error ? reason.message : String(reason ?? '');
  return detail.trim() || 'Could not list this folder.';
}

type Props = {
  familiarId: string;
  name: string;
  /** The project the paths are in. The caller keys this by it and empties `scopes`. */
  project: string;
  scopes: MissionScope[];
  onChange: (scopes: MissionScope[]) => void;
  missions: Pick<Missions, 'readable'>;
};

export function MissionScopes({ familiarId, name, project, scopes, onChange, missions }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [location, setLocation] = useState({ folder: '' });
  const { folder } = location;
  const [listing, setListing] = useState<ReadableFolder>();
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const browser = useRef<HTMLDivElement>(null);

  // A listing for another project or folder is dropped when it arrives late.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setListing(undefined);
    setError('');
    void missions
      .readable(familiarId, project, location.folder)
      .then((value) => {
        if (alive) setListing(value);
      })
      .catch((reason: unknown) => {
        if (alive) setError(message(reason));
      });
    return () => {
      alive = false;
    };
  }, [open, familiarId, project, location, missions]);

  const has = (path: string) => scopes.some((scope) => scope.path === path);
  const duplicate = has(typed.trim());
  const full = scopes.length >= SCOPE_LIMIT;
  function add(path: string, recursive: boolean) {
    if (!path || full || has(path)) return;
    onChange([...scopes, { path, recursive }]);
    // The button just pressed goes away; keep focus in the list of files.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) browser.current?.focus();
    });
  }
  function remove(path: string) {
    const index = scopes.findIndex((scope) => scope.path === path);
    onChange(scopes.filter((scope) => scope.path !== path));
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const next =
        document.getElementById(`${id}-remove-${index}`) ??
        document.getElementById(`${id}-remove-${index - 1}`);
      (next ?? document.getElementById(`${id}-choose`))?.focus();
    });
  }
  function go(next: string) {
    setLocation({ folder: next });
    browser.current?.focus();
  }
  function addTyped(recursive: boolean) {
    const path = typed.trim();
    if (!path || full || duplicate) return;
    add(path, recursive);
    setTyped('');
    document.getElementById(`${id}-typed`)?.focus();
  }
  const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '';

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset draws its legend into the rule above it.
    <div className="coven-scopes" role="group" aria-labelledby={`${id}-label`}>
      <span id={`${id}-label`} className="fr-field-label">
        What {name} may read
      </span>
      {scopes.length ? (
        <ul className="coven-scopes-chosen" aria-label="Files and folders to read">
          {scopes.map((scope, index) => (
            <li key={scope.path}>
              <Icon name={scope.recursive ? 'folder-open' : 'file-text'} size={14} />
              <span className="coven-scopes-path">
                <ScopeText scope={scope} />
              </span>
              <FamIconButton
                icon="x"
                size="xs"
                id={`${id}-remove-${index}`}
                label={`Remove ${scope.path}`}
                onClick={() => remove(scope.path)}
              />
            </li>
          ))}
        </ul>
      ) : (
        <small className="fr-field-hint">
          Nothing yet. {name} can read only what you add here.
        </small>
      )}
      <div>
        <FamButton
          id={`${id}-choose`}
          size="sm"
          aria-expanded={open}
          disabled={!project.trim()}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Done choosing' : 'Choose files and folders'}
        </FamButton>
      </div>
      {open ? (
        // biome-ignore lint/a11y/useSemanticElements: a labelled browser, not a form fieldset.
        <div
          ref={browser}
          className="coven-scopes-browser"
          role="group"
          aria-label={folder ? `Files in ${folder}` : 'Files in the project'}
          tabIndex={-1}
        >
          <div className="coven-scopes-where">
            {folder ? (
              <FamIconButton
                icon="caret-left"
                size="xs"
                label={parent ? `Back to ${parent}` : 'Back to the project folder'}
                onClick={() => go(parent)}
              />
            ) : null}
            <span className="coven-scopes-path">
              {folder ? <bdi>{folder}</bdi> : 'Project folder'}
            </span>
          </div>
          {error ? (
            <div className="coven-scopes-where">
              <output className="fr-field-hint">{error}</output>
              <FamButton size="sm" onClick={() => go(folder)}>
                Retry listing
              </FamButton>
            </div>
          ) : !listing ? (
            <ThinkingIndicator label="Listing files…" />
          ) : listing.entries.length === 0 ? (
            <p className="fr-field-hint">Nothing here can be added.</p>
          ) : (
            <ul className="coven-scopes-entries">
              {listing.entries.map((entry) => (
                <li key={entry.path}>
                  <Icon name={entry.folder ? 'folder-open' : 'file-text'} size={14} />
                  {entry.folder ? (
                    <RowButton
                      className="coven-scopes-open"
                      aria-label={`Open ${entry.path}`}
                      onClick={() => go(entry.path)}
                    >
                      <bdi>{entry.name}</bdi>
                      <Icon name="caret-right" size={12} />
                    </RowButton>
                  ) : (
                    <span className="coven-scopes-path">
                      <bdi>{entry.name}</bdi>
                    </span>
                  )}
                  {entry.selectable ? (
                    has(entry.path) ? (
                      <span className="fr-field-hint">Added</span>
                    ) : (
                      <FamButton
                        size="sm"
                        variant="ghost"
                        aria-label={`Add ${entry.path}`}
                        disabled={full}
                        onClick={() => add(entry.path, entry.folder)}
                      >
                        Add
                      </FamButton>
                    )
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {listing?.more ? (
            <p className="fr-field-hint">
              This folder has more than Chat can list. Type the path of anything missing.
            </p>
          ) : null}
          {error || listing?.more ? (
            <div className="coven-scopes-typed">
              <Field label="Path inside the project">
                <TextInput
                  mono
                  id={`${id}-typed`}
                  value={typed}
                  placeholder="docs/guide.md"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setTyped(event.target.value)}
                  onKeyDown={(event) => {
                    // Enter here must not submit the mission form.
                    if (event.key === 'Enter') event.preventDefault();
                  }}
                />
              </Field>
              {duplicate ? (
                <output className="fr-field-hint">This path is already selected.</output>
              ) : null}
              <div className="coven-missions-actions">
                <FamButton
                  size="sm"
                  disabled={!typed.trim() || full || duplicate}
                  onClick={() => addTyped(false)}
                >
                  Add file
                </FamButton>
                <FamButton
                  size="sm"
                  disabled={!typed.trim() || full || duplicate}
                  onClick={() => addTyped(true)}
                >
                  Add folder
                </FamButton>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {full ? (
        <small className="fr-field-hint">
          That’s the most Coven takes, {SCOPE_LIMIT} items. A folder counts as one.
        </small>
      ) : open ? (
        <small className="fr-field-hint">
          Top-level folders can’t be added whole: open one to choose inside it. Chat leaves out
          links, .git and .env files.
        </small>
      ) : null}
    </div>
  );
}
