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
import { isLive, ROW_CAPTION, type RowState, rowName } from './row-state';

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
const CAPTION_CLASS: Readonly<Record<RowState, string>> = {
  checking: 'coven-agent-live',
  stopping: 'coven-agent-live',
  responding: 'coven-agent-live',
  asks: 'coven-agent-asks',
  reply: 'coven-agent-done',
  unfinished: 'coven-agent-done',
  error: 'coven-agent-done coven-agent-done--error',
};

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
  const marked = state !== undefined && !isLive(state);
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
        <span
          className="coven-agent-face"
          data-live={isLive(state) || undefined}
          data-mark={marked ? state : undefined}
        >
          <FamiliarAvatar
            name={item.name}
            emblemUrl={item.emblemUrl}
            avatarUrl={item.avatarUrl}
            size={36}
          />
          {marked ? <span className="coven-agent-mark" aria-hidden="true" /> : null}
        </span>
        <span className="coven-agent-copy">
          <span className="fr-conv-top">
            <span className="fr-conv-title">{item.name}</span>
            {state ? (
              <span className={`fr-conv-time ${CAPTION_CLASS[state]}`}>{ROW_CAPTION[state]}</span>
            ) : (
              <FamiliarTime updatedAt={thread?.updatedAt} now={now} />
            )}
          </span>
          {draft ? (
            <span className="fr-conv-preview">
              <span className="coven-agent-draft">Draft:</span>
              <span id={previewId} className="fr-conv-preview-text">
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
