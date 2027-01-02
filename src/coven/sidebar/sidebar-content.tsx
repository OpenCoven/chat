import { type ReactNode, type RefObject, useId, useRef } from 'react';
import type { SidebarChat, SidebarFamiliar } from './roster';
import type { RowState } from './row-state';
import { useCurrentInView, useFreshStart, useScrollEdges } from './scroll-edges';
import { type RowActions, SidebarMenuItem } from './sidebar-menu-item';

/** One familiar as the list shows it. */
export type SidebarRow = Readonly<{
  item: SidebarFamiliar;
  chat: SidebarChat | undefined;
  state: RowState | undefined;
  draft: string;
}>;

/** The part that scrolls: the familiars, or why there are none. */
export function SidebarContent({
  rows,
  current,
  settled,
  drawerOpen,
  disabled,
  now,
  listRef,
  actions,
  empty,
}: Readonly<{
  rows: readonly SidebarRow[];
  /** The chosen familiar's id. */
  current: string;
  /** Keep the chosen row in view. Off while a search is typed: the list is its matches' then. */
  settled: boolean;
  /** In a compact window, the list is out. */
  drawerOpen: boolean;
  disabled: boolean | undefined;
  now: number;
  listRef: RefObject<HTMLUListElement | null>;
  actions: RefObject<RowActions>;
  empty: ReactNode;
}>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollEdges(scrollRef, rows.length);
  useCurrentInView(scrollRef, rows.length && settled ? current : '');
  useFreshStart(scrollRef, drawerOpen);
  const rowIdPrefix = useId();
  return (
    <div className="fr-conv-scroll" ref={scrollRef}>
      {rows.length ? (
        // WebKit drops the list role from a list drawn without bullets.
        // biome-ignore lint/a11y/useSemanticElements: it is a ul already; the role is for WebKit.
        // biome-ignore lint/a11y/noRedundantRoles: only redundant outside WebKit.
        <ul role="list" className="fr-conv-list" aria-label="Familiars" ref={listRef}>
          {rows.map(({ item, chat, state, draft }, index) => (
            <SidebarMenuItem
              key={item.id}
              item={item}
              index={index}
              thread={chat}
              state={state}
              draft={draft}
              rowIdPrefix={rowIdPrefix}
              selected={item.id === current}
              disabled={disabled}
              // Only a row that shows its age is redrawn as the clock moves.
              now={!state && chat?.updatedAt ? now : 0}
              actions={actions}
            />
          ))}
        </ul>
      ) : (
        empty
      )}
    </div>
  );
}
