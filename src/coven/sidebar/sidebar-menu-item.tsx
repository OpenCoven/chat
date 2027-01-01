import {
  type CSSProperties,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { RowButton } from '../../design/familiars-ui';
import { FamiliarAvatar } from '../familiar-avatar';
import { formatAbsoluteTime, formatRelativeTime } from '../relative-time';
import type { SidebarChat, SidebarFamiliar } from './roster';
import { isLive, type RowState, rowName } from './row-state';
import { markOf, SidebarBadge, SidebarMark } from './sidebar-badge';

// Draft previews change on every edit. Dates change with the clock or the head.
const FamiliarTime = memo(function FamiliarTime({
  updatedAt,
  now,
}: {
  updatedAt: string | undefined;
  now: number;
}) {
  const when = formatRelativeTime(updatedAt, now);
  return when ? (
    <time className="fr-conv-time" dateTime={updatedAt} title={formatAbsoluteTime(updatedAt)}>
      {when}
    </time>
  ) : null;
});

/** What a row can do. Held in a ref, so a new handler never redraws a row. */
export type RowActions = {
  chooseFamiliar: (id: string) => void;
  moveRowFocus: (event: ReactKeyboardEvent, from: number) => void;
};

// A draft or stream update should only redraw rows whose own data changed.
export const SidebarMenuItem = memo(function SidebarMenuItem({
  item,
  thread,
  index,
  state,
  draft,
  rowIdPrefix,
  selected,
  disabled,
  now,
  actions,
}: {
  item: SidebarFamiliar;
  thread: SidebarChat | undefined;
  index: number;
  state: RowState | undefined;
  draft: string;
  rowIdPrefix: string;
  selected: boolean;
  disabled: boolean | undefined;
  now: number;
  actions: RefObject<RowActions>;
}) {
  const mark = markOf(state);
  const previewId = `${rowIdPrefix}-${index}-preview`;
  return (
    <li>
      <RowButton
        className="fr-conv coven-agent-row"
        style={{ '--coven-row': Math.min(index, 12) } as CSSProperties}
        aria-label={rowName(item.name, state, Boolean(draft))}
        // The draft itself, or else the last message, as the row shows it.
        aria-describedby={previewId}
        // Folded, the name is out of sight, so the tooltip leads with it.
        title={item.description ? `${item.name}\n${item.description}` : item.name}
        aria-current={selected || undefined}
        disabled={disabled}
        onKeyDown={(event) => actions.current.moveRowFocus(event, index)}
        onClick={() => actions.current.chooseFamiliar(item.id)}
      >
        <span className="coven-agent-face" data-live={isLive(state) || undefined} data-mark={mark}>
          <FamiliarAvatar
            name={item.name}
            emblemUrl={item.emblemUrl}
            avatarUrl={item.avatarUrl}
            size={36}
          />
          {mark ? <SidebarMark /> : null}
        </span>
        <span className="coven-agent-copy">
          <span className="fr-conv-top">
            {/* Read in its own direction, so a long name is cut at its end and not its start. */}
            <span className="fr-conv-title" dir="auto">
              {item.name}
            </span>
            {state ? (
              <SidebarBadge state={state} />
            ) : (
              <FamiliarTime updatedAt={thread?.updatedAt} now={now} />
            )}
          </span>
          {draft ? (
            <span className="fr-conv-preview">
              <span className="coven-agent-draft">Draft:</span>
              <span id={previewId} className="fr-conv-preview-text" dir="auto">
                {draft}
              </span>
            </span>
          ) : (
            <span id={previewId} className="fr-conv-preview">
              {thread?.preview ||
                (thread
                  ? 'Continue your conversation'
                  : isLive(state)
                    ? 'Starting your conversation'
                    : 'Start a conversation')}
            </span>
          )}
        </span>
      </RowButton>
    </li>
  );
});
