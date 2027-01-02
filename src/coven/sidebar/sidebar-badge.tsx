import { isLive, ROW_CAPTION, type RowState } from './row-state';

const CAPTION_CLASS: Readonly<Record<RowState, string>> = {
  checking: 'coven-agent-live',
  stopping: 'coven-agent-live',
  responding: 'coven-agent-live',
  asks: 'coven-agent-asks',
  reply: 'coven-agent-done',
  unfinished: 'coven-agent-done',
  error: 'coven-agent-done coven-agent-done--error',
};

/** What the familiar is doing, or what waits for the reader, in place of the row's age. */
export function SidebarBadge({ state }: Readonly<{ state: RowState }>) {
  return <span className={`fr-conv-time ${CAPTION_CLASS[state]}`}>{ROW_CAPTION[state]}</span>;
}

/** The state a dot on the avatar stands for. A run going on now has a ring instead. */
export function markOf(state: RowState | undefined): RowState | undefined {
  return isLive(state) ? undefined : state;
}

/** The dot that says the same on the avatar, which is all the folded list shows. */
export function SidebarMark() {
  return <span className="coven-agent-mark" aria-hidden="true" />;
}
