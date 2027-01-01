import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Disclosure, FamButton } from '../design/familiars-ui';
import { InspectorEmpty, InspectorNotice } from '../design/inspector';
import { Skeleton } from '../design/surfaces';
import { type CovenHandoff, DamagedHandoffs } from '../lib/coven-runtime';
import { handoffStatusText, handoffTurn } from './handoff';
import type { HandoffFamiliar } from './handoff-dialog';
import { formatAbsoluteTime, formatRelativeTime } from './relative-time';
import './handoff-panel.css';

export type HandoffPanelProps = Readonly<{
  familiarId: string;
  familiars: readonly HandoffFamiliar[];
  listHandoffs: (familiarId: string, token?: string) => Promise<CovenHandoff[]>;
  /** Changes when a handoff starts and whenever a run ends, so each state is read. */
  refreshKey: unknown;
  onOpenChat: (familiarId: string) => void;
  /** Appends the result to this familiar's draft as a quote. Returns why it couldn't. */
  onAddResult: (result: string) => string | undefined;
}>;

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; handoffs: CovenHandoff[]; reset: boolean }
  | { kind: 'error'; message: string; token: string | undefined };

/**
 * The inspector's Handoffs tab (#782): what this familiar handed to others and
 * what others handed to it, each with the state Chat recorded for its turn.
 */
export function HandoffPanel({
  familiarId,
  familiars,
  listHandoffs,
  refreshKey,
  onOpenChat,
  onAddResult,
}: HandoffPanelProps) {
  const listId = useId();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [notice, setNotice] = useState<{ run: string; text: string; failed: boolean } | null>(null);
  useEffect(() => {
    if (!notice || notice.failed) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const name = (id: string) => {
    const familiar = familiars.find((item) => item.id === id);
    return familiar ? familiar.name : id;
  };

  const cancelRead = useRef(() => {});
  const read = useCallback(
    (token?: string) => {
      cancelRead.current();
      let current = true;
      setLoad((previous) => (previous.kind === 'ready' ? previous : { kind: 'loading' }));
      listHandoffs(familiarId, token).then(
        (handoffs) => {
          if (current) setLoad({ kind: 'ready', handoffs, reset: Boolean(token) });
        },
        (failure: unknown) => {
          if (current)
            setLoad({
              kind: 'error',
              token: failure instanceof DamagedHandoffs ? failure.token : undefined,
              message: failure instanceof Error ? failure.message : String(failure),
            });
        },
      );
      cancelRead.current = () => {
        current = false;
      };
      return cancelRead.current;
    },
    [familiarId, listHandoffs],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: a handoff starting or a run ending is the signal to read again.
  useEffect(() => read(), [read, refreshKey]);

  if (load.kind === 'loading')
    return (
      <div className="fr-stack">
        <p className="coven-panel-note">Reading handoffs…</p>
        <Skeleton lines={3} />
      </div>
    );
  if (load.kind === 'error')
    return (
      <div className="fr-stack">
        <InspectorNotice
          tone="danger"
          role="alert"
          title="Handoffs couldn’t be read"
          action={
            <FamButton size="sm" onClick={() => read()}>
              Try again
            </FamButton>
          }
          {...(load.token
            ? {
                details: (
                  <Disclosure label="Reset handoff list…">
                    <p>
                      Chat will back up the old list and start an empty one for all familiars. Your
                      chats and drafts stay as they are.
                    </p>
                    <FamButton size="sm" onClick={() => read(load.token)}>
                      Back up and reset
                    </FamButton>
                  </Disclosure>
                ),
              }
            : {})}
        >
          {load.token
            ? load.message
            : `Chat couldn't read its handoffs, so this list may be missing some. ${load.message}`}
        </InspectorNotice>
      </div>
    );
  if (!load.handoffs.length)
    return (
      <InspectorEmpty title={load.reset ? 'Start again' : 'No handoffs yet'}>
        {load.reset ? (
          <output>Chat backed up the old list. You can hand off again.</output>
        ) : (
          'Use Hand off… beside Add context to pass work from this chat to another familiar.'
        )}
      </InspectorEmpty>
    );

  return (
    <div className="fr-stack coven-handoffs">
      <ul className="coven-handoff-list" aria-label="Handoffs">
        {load.handoffs.map((handoff, index) => {
          const replyId = `${listId}-reply-${index}`;
          const sent = handoff.fromFamiliarId === familiarId;
          const other = sent ? handoff.toFamiliarId : handoff.fromFamiliarId;
          const receiver = name(handoff.toFamiliarId);
          const { brief, result } = handoffTurn(handoff);
          const started = new Date(handoff.startedMs).toISOString();
          return (
            <li key={handoff.runId} className="coven-handoff-item fr-card">
              <div className="coven-handoff-item-head">
                <span className="coven-handoff-item-title">
                  {sent ? `To ${receiver}` : `From ${name(handoff.fromFamiliarId)}`}
                </span>
                <time dateTime={started} title={formatAbsoluteTime(started)}>
                  {formatRelativeTime(started)}
                </time>
              </div>
              <p className="coven-handoff-item-status" data-status={handoff.status}>
                {handoffStatusText(handoff.status, receiver)}
              </p>
              {brief ? (
                <Disclosure className="coven-handoff-item-text" label="Brief">
                  <TurnText label={`Brief from ${name(handoff.fromFamiliarId)}`} text={brief} />
                </Disclosure>
              ) : null}
              {result ? (
                <Disclosure
                  className="coven-handoff-item-text"
                  label={
                    handoff.status === 'finished'
                      ? `${receiver}’s reply`
                      : `${receiver}’s partial reply`
                  }
                  defaultOpen={sent}
                >
                  <TurnText
                    label={`${handoff.status === 'finished' ? 'Reply' : 'Partial reply'} from ${receiver}`}
                    text={result}
                  />
                </Disclosure>
              ) : null}
              {handoff.missing ? (
                <p className="coven-handoff-item-hint">
                  The saved text for this handoff is unavailable.
                </p>
              ) : null}
              {handoff.tooLarge ? (
                <p className="coven-handoff-item-hint">
                  This turn is too long to show here with the other replies. Open {receiver}’s chat
                  to read it.
                </p>
              ) : null}
              {handoff.unreadable ? (
                <p className="coven-handoff-item-hint">
                  Chat couldn't read this turn. Open {receiver}’s chat to read it there.
                </p>
              ) : null}
              <div className="coven-handoff-item-actions">
                {sent && result && handoff.status === 'finished' ? (
                  <FamButton
                    size="sm"
                    aria-describedby={replyId}
                    onClick={() => {
                      const failure = onAddResult(result);
                      setNotice({
                        run: handoff.runId,
                        text: failure ?? 'Added to your message.',
                        failed: failure !== undefined,
                      });
                    }}
                  >
                    Add result to message
                    <span hidden id={replyId}>
                      Reply from {receiver} · {formatAbsoluteTime(started)}
                    </span>
                  </FamButton>
                ) : null}
                <FamButton
                  size="sm"
                  variant={sent && result && handoff.status === 'finished' ? 'ghost' : 'secondary'}
                  onClick={() => onOpenChat(other)}
                >
                  {`Open ${name(other)}’s chat`}
                </FamButton>
              </div>
              <output className="coven-handoff-notice">
                {notice?.run === handoff.runId ? notice.text : ''}
              </output>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// WebKit skips scrolling text in the tab order. Only add a stop when the
// disclosure is open and there is more to read than the panel can show.
function TurnText({ label, text }: { label: string; text: string }) {
  const box = useRef<HTMLElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node || !text) return;
    const measure = () =>
      setScrolls(node.clientHeight > 0 && node.scrollHeight > node.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text]);
  return (
    <section
      ref={box}
      className="coven-handoff-text"
      aria-label={scrolls ? label : undefined}
      tabIndex={scrolls ? 0 : undefined}
    >
      {text}
    </section>
  );
}
