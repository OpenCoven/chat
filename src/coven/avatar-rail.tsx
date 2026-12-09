import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Icon } from '../design/minimal-icons';
import { FamiliarAvatar } from './familiar-avatar';

export type AvatarRailProps = {
  /** In the open list's order. */
  familiars: readonly { id: string; name: string; avatarUrl?: string | undefined }[];
  selectedId: string | undefined;
  finished: Readonly<Record<string, 'reply' | 'error' | 'unfinished'>>;
  /** The familiar with a run in progress: its finish isn't "unseen". */
  runFamiliarId: string | undefined;
  /**
   * Unseen finishes for the toggle's name, counted over every familiar as the
   * window title counts them, not only those in this rail. Defaults to the
   * rail's own.
   */
  pending?: number | undefined;
  onSelect: (id: string) => void;
  onOpen: () => void;
  shortcut: string;
  hint: string;
  /** Avatars refuse a change of familiar while a chat change is underway, as the rows do. */
  disabled?: boolean | undefined;
  hidden?: boolean | undefined;
};

/**
 * The familiars list, folded to a column of avatars. The top button reopens
 * the full list; each avatar chooses its familiar as the list's row would.
 */
export function AvatarRail(props: AvatarRailProps) {
  const unseen = (id: string) => Boolean(props.finished[id]) && id !== props.runFamiliarId;
  const pending = props.pending ?? props.familiars.filter((item) => unseen(item.id)).length;
  function moveFocus(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const list = event.currentTarget.closest('ul');
    const buttons = [...(list?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const from = buttons.indexOf(event.currentTarget);
    let next: number;
    if (event.key === 'ArrowDown') next = Math.min(from + 1, buttons.length - 1);
    else if (event.key === 'ArrowUp') next = Math.max(from - 1, 0);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    else return;
    event.preventDefault();
    buttons[next]?.focus();
  }
  return (
    <nav className="coven-avatar-rail" aria-label="Familiars" hidden={props.hidden}>
      <button
        type="button"
        className="coven-avatar-rail-toggle"
        aria-label={
          pending
            ? `Show familiars (${pending} finished ${pending === 1 ? 'run' : 'runs'})`
            : 'Show familiars'
        }
        aria-controls="coven-familiars-sidebar"
        aria-expanded={false}
        aria-keyshortcuts={props.shortcut}
        title={props.hint}
        data-opens="sidebar"
        onClick={props.onOpen}
      >
        <Icon name="sidebar-simple" size={18} />
      </button>
      <ul className="coven-avatar-rail-list">
        {props.familiars.map((item) => {
          const done = unseen(item.id);
          return (
            <li key={item.id}>
              <button
                type="button"
                className="coven-avatar-rail-item"
                aria-label={done ? `${item.name}, 1 finished run` : item.name}
                title={item.name}
                aria-current={item.id === props.selectedId || undefined}
                disabled={props.disabled}
                onKeyDown={moveFocus}
                onClick={() => props.onSelect(item.id)}
              >
                <FamiliarAvatar name={item.name} avatarUrl={item.avatarUrl} size={32} />
                {done ? <span className="coven-avatar-rail-dot" aria-hidden="true" /> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
