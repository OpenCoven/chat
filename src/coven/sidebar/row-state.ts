/** How a familiar's last run ended while its chat was out of sight. */
export type RunEnd = 'reply' | 'error' | 'unfinished';

/** The one thing a row says about its familiar, or nothing. */
export type RowState = 'checking' | 'stopping' | 'responding' | 'asks' | RunEnd;

/** The caption beside the name. */
export const ROW_CAPTION: Readonly<Record<RowState, string>> = {
  checking: 'Checking…',
  stopping: 'Stopping…',
  responding: 'Responding…',
  asks: 'Asks permission',
  reply: 'New reply',
  unfinished: 'Work unfinished',
  error: 'Run failed',
};

/** The same, as part of the row's accessible name. */
const ROW_SPOKEN: Readonly<Record<RowState, string>> = {
  checking: 'checking saved chat',
  stopping: 'stopping',
  responding: 'responding',
  asks: 'asks for permission',
  reply: 'new reply',
  unfinished: 'work unfinished',
  error: 'run failed',
};

/** The run going on now comes first, then a question, then how the last run ended. */
export function rowState({
  live,
  checking,
  cancelling,
  asks,
  done,
}: Readonly<{
  live: boolean;
  checking: boolean;
  cancelling: boolean;
  asks: boolean;
  done: RunEnd | undefined;
}>): RowState | undefined {
  if (live) return checking ? 'checking' : cancelling ? 'stopping' : 'responding';
  return asks ? 'asks' : done;
}

/** Whether the familiar has the run that is going on now. */
export function isLive(state: RowState | undefined): boolean {
  return state === 'checking' || state === 'stopping' || state === 'responding';
}

/**
 * The row's accessible name. It carries what the row shows beside the
 * familiar's name, so a screen reader moving down the list hears which
 * familiar is busy and where a message waits unsent (#808).
 */
export function rowName(name: string, state: RowState | undefined, drafted: boolean): string {
  const states = [state && ROW_SPOKEN[state], drafted && 'unsent draft'].filter(Boolean);
  return states.length ? `${name} (${states.join(', ')})` : name;
}

/** How many runs ended unseen, as the closed list's control says it: " (2 finished runs)". */
export function finishedRuns(count: number): string {
  return count ? ` (${count} finished ${count === 1 ? 'run' : 'runs'})` : '';
}
