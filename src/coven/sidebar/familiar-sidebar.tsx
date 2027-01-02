import { type RefObject, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CovenApproval } from '../../lib/coven-runtime';
import { plainKey, useStepShortcut } from '../rail-shortcuts';
import { buildRoster, matchesFamiliar, type SidebarChat, type SidebarFamiliar } from './roster';
import { type RunEnd, rowState } from './row-state';
import { SidebarContent } from './sidebar-content';
import { emptyReason, SidebarEmpty } from './sidebar-empty';
import { SidebarHeader } from './sidebar-header';
import type { RowActions } from './sidebar-menu-item';
import { SidebarSearch } from './sidebar-search';
import type { useReveal } from './use-reveal';
import { stepFrom, useRowFocus } from './use-row-focus';

export type FamiliarSidebarProps = Readonly<{
  ref: RefObject<HTMLElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
  /** In a compact window the list is a drawer; elsewhere it folds to its avatars. */
  drawer: boolean;
  /** The drawer is out, or the list is pinned open. */
  open: boolean;
  reveal: ReturnType<typeof useReveal>;
  familiars: readonly SidebarFamiliar[];
  chats: readonly SidebarChat[];
  /** The chosen familiar's id. */
  current: string;
  /** Lists archived familiars instead of active ones. */
  archived: boolean;
  connected: boolean;
  loading: boolean;
  /** The familiar with the run going on now, or empty. */
  runFamiliarId: string;
  checking: boolean;
  cancelling: boolean;
  approvals: readonly CovenApproval[] | undefined;
  finished: Readonly<Record<string, RunEnd>> | undefined;
  drafts: Readonly<Record<string, string>> | undefined;
  /** Runs that ended while their chat was out of sight. */
  pendingRuns: number;
  updateOffered: boolean;
  /** Nobody can be chosen while a chat is being archived, restored or deleted. */
  locked: boolean | undefined;
  canRefresh: boolean;
  refreshBlocked: boolean;
  now: number;
  onOpenChange: (open: boolean) => void;
  onChoose: (id: string) => void;
  /** The reader is done with a list laid over the chat, and has chosen nobody. */
  onLeave: () => void;
  onOpenSettings: (section: 'about' | 'general', opener: HTMLElement) => void;
  onRefresh: () => void;
}>;

/**
 * The list of familiars: a column of avatars that reveals its names, or stays
 * open when pinned, and a drawer in a compact window. It owns its search and
 * the movement within the list; the window owns whether it is open.
 */
export function FamiliarSidebar(props: FamiliarSidebarProps) {
  const { drawer, open, reveal, familiars, chats, current, archived, locked, onChoose } = props;
  const [query, setQuery] = useState('');
  const { heads, listed } = useMemo(
    () => buildRoster(familiars, chats, archived),
    [familiars, chats, archived],
  );
  const matches = useMemo(
    () => listed.filter((item) => matchesFamiliar(item, query)),
    [listed, query],
  );
  const searching = Boolean(query.trim());
  const first = matches[0];
  const listRef = useRef<HTMLUListElement>(null);
  const { focusFirst, moveRowFocus } = useRowFocus(listRef);

  /** Picking a familiar from the list answers the search that found it. */
  function chooseFamiliar(id: string) {
    setQuery('');
    onChoose(id);
  }
  // Cmd/Ctrl+[ and ] walk the list as it is shown: same filter, same order.
  useStepShortcut((direction) => {
    if (locked || !matches.length) return;
    const at = matches.findIndex((item) => item.id === current);
    const target = matches[stepFrom(at, direction, matches.length)];
    if (target) onChoose(target.id);
  });
  // Event handlers use the latest committed selection and drawer state
  // without changing the props of every row on each keystroke.
  const rowActions = useRef<RowActions>({ chooseFamiliar, moveRowFocus });
  useLayoutEffect(() => {
    rowActions.current = { chooseFamiliar, moveRowFocus };
  });

  // Familiars who arrive take the place of the button that asked for them.
  const messageHadFocus = useRef(false);
  const someone = matches.length > 0;
  useLayoutEffect(() => {
    if (someone && messageHadFocus.current) focusFirst();
    messageHadFocus.current = false;
  });

  const rows = matches.map((item) => ({
    item,
    chat: heads.get(item.id),
    state: rowState({
      live: item.id === props.runFamiliarId,
      checking: props.checking,
      cancelling: props.cancelling,
      asks: Boolean(props.approvals?.some((approval) => approval.familiarId === item.id)),
      done: props.finished?.[item.id],
    }),
    draft: props.drafts?.[item.id]?.trim() ?? '',
  }));

  return (
    <aside
      ref={props.ref}
      id="coven-familiars-sidebar"
      className="fr-sidebar"
      aria-label="Familiars sidebar"
      aria-hidden={(drawer && !open) || undefined}
      inert={drawer && !open}
      data-peek={reveal.revealed || undefined}
      data-filtered={searching || undefined}
      {...reveal.handlers}
      onKeyDown={(event) => {
        // Keyboard focus keeps the folded list out over the chat, so Escape from
        // inside it goes back there. Unclaimed, the key would stop a run instead.
        if (event.key !== 'Escape' || !plainKey(event.nativeEvent) || drawer || open) return;
        event.preventDefault();
        props.onLeave();
      }}
    >
      <div className="fr-sidebar-inner">
        <SidebarHeader
          drawer={drawer}
          open={open}
          pendingRuns={props.pendingRuns}
          updateOffered={props.updateOffered}
          onOpenChange={props.onOpenChange}
          onOpenSettings={props.onOpenSettings}
        />
        <SidebarSearch
          ref={props.searchRef}
          query={query}
          count={matches.length}
          onQueryChange={setQuery}
          onEnterList={focusFirst}
          onChooseFirst={first && !locked ? () => chooseFamiliar(first.id) : undefined}
        />
        <SidebarContent
          rows={rows}
          current={current}
          settled={!searching}
          drawerOpen={drawer && open}
          disabled={locked}
          now={props.now}
          listRef={listRef}
          actions={rowActions}
          empty={
            <SidebarEmpty
              reason={emptyReason({
                connected: props.connected,
                loading: props.loading,
                searching,
                archived,
              })}
              searching={searching}
              canRefresh={props.canRefresh}
              refreshBlocked={props.refreshBlocked}
              onClearSearch={() => {
                setQuery('');
                // The button goes with the message, so the reader goes on in the field.
                props.searchRef.current?.focus();
              }}
              onRefresh={props.onRefresh}
              tookFocus={messageHadFocus}
            />
          }
        />
      </div>
    </aside>
  );
}
